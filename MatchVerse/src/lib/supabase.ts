import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { AppState, Platform } from 'react-native';

const supabaseUrl = (process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').trim();
const supabasePublishableKey = (process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '').trim();

export const isSupabaseConfigured = Boolean(
  supabaseUrl && supabasePublishableKey && (/^https:\/\//i.test(supabaseUrl) || (__DEV__ && /^http:\/\//i.test(supabaseUrl))),
);

// Expo SecureStore limits each item to ~2048 bytes on Android/iOS.
// Supabase session JSON regularly exceeds 2048 bytes, so we chunk values across keys.
const CHUNK_COUNT_SUFFIX = '__chunks';

function sanitizeKey(key: string): string {
  // SecureStore only allows [A-Za-z0-9._-].
  return key.replace(/[^A-Za-z0-9._-]/g, '_');
}

const secureStoreAdapter = {
  async getItem(rawKey: string): Promise<string | null> {
    const base = sanitizeKey(rawKey);
    const generation = await SecureStore.getItemAsync(base + '__v');
    const key = generation === 'a' || generation === 'b' ? base + '__v' + generation : base;
    const count = await SecureStore.getItemAsync(key + CHUNK_COUNT_SUFFIX);
    if (count) {
      const n = Number(count);
      if (!Number.isInteger(n) || n < 1 || n > 128) throw Error('Invalid secure storage metadata');
      const parts = [];
      for (let i = 0; i < n; i++) {
        const part = await SecureStore.getItemAsync(key + '__' + i);
        if (part === null) return null;
        parts.push(part);
      }
      return parts.join('');
    }
    return SecureStore.getItemAsync(key);
  },
  async setItem(rawKey: string, value: string): Promise<void> {
    const key = sanitizeKey(rawKey);
    // Use a generation-specific key so an interrupted refresh keeps the previous session readable.
    const prefix = key + '__v';
    const previous = await SecureStore.getItemAsync(prefix);
    const next = previous === 'a' ? 'b' : 'a';
    const id = prefix + next;
    const parts = value.match(/[\s\S]{1,1500}/g) ?? [''];
    if (parts.length > 128) throw Error('Session too large');
    for (let i = 0; i < parts.length; i++) await SecureStore.setItemAsync(id + '__' + i, parts[i]);
    await SecureStore.setItemAsync(id + CHUNK_COUNT_SUFFIX, String(parts.length));
    await SecureStore.setItemAsync(prefix, next);
    await removeParts(previous ? prefix + previous : key).catch(() => {});
    await AsyncStorage.removeItem(rawKey).catch(() => {});
  },
  async removeItem(rawKey: string): Promise<void> {
    const key = sanitizeKey(rawKey);
    await removeParts(key);
    await SecureStore.deleteItemAsync(key + '__v');
    await Promise.all([
      removeParts(key + '__va'),
      removeParts(key + '__vb'),
      AsyncStorage.removeItem(rawKey),
    ]);
  },
};

async function removeParts(key: string) {
  const count = Number(await SecureStore.getItemAsync(key + CHUNK_COUNT_SUFFIX));
  await SecureStore.deleteItemAsync(key);
  await SecureStore.deleteItemAsync(key + CHUNK_COUNT_SUFFIX);
  for (let i = 0; i < Math.min(count, 128); i++) await SecureStore.deleteItemAsync(key + '__' + i);
}
const webStorageAdapter = {
  async getItem(key: string): Promise<string | null> {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    return window.localStorage.getItem(key);
  },
  async setItem(key: string, value: string): Promise<void> {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(key, value);
  },
  async removeItem(key: string): Promise<void> {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.removeItem(key);
  },
};

let cachedClient: SupabaseClient | null = null;
let appStateSubscriptionAttached = false;

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured) {
    throw new Error(
      'Supabase is not configured. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.',
    );
  }
  if (!cachedClient) {
    cachedClient = createClient(supabaseUrl, supabasePublishableKey, {
      global: {
        fetch: async (input, init) => {
          const controller = new AbortController();
          const upstream = init?.signal ?? (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
          const abort = () => controller.abort();
          if (upstream?.aborted) abort();
          else upstream?.addEventListener('abort', abort, { once: true });
          const timer = setTimeout(abort, 20000);
          try {
            return await fetch(input, { ...init, signal: controller.signal });
          } finally {
            clearTimeout(timer);
            upstream?.removeEventListener('abort', abort);
          }
        },
      },
      auth: {
        storage: Platform.OS === 'web' ? webStorageAdapter : secureStoreAdapter,
        autoRefreshToken: true,
        persistSession: true,
        flowType: 'pkce',
        detectSessionInUrl: false,
      },
    });
  }
  if (Platform.OS !== 'web' && !appStateSubscriptionAttached) {
    appStateSubscriptionAttached = true;
    AppState.addEventListener('change', (state) => {
      if (!cachedClient) return;
      if (state === 'active') {
        cachedClient.auth.startAutoRefresh();
      } else {
        cachedClient.auth.stopAutoRefresh();
      }
    });
  }
  return cachedClient;
}

export async function getAccessToken(forceRefresh = false): Promise<string | null> {
  if (!isSupabaseConfigured) return null;
  try {
    const client = getSupabaseClient();
    const { data } = await client.auth.getSession();
    const session = data.session;
    if (!session) return null;
    const expiresSoon =
      typeof session.expires_at === 'number' && session.expires_at * 1000 - Date.now() < 60_000;
    if (forceRefresh || expiresSoon) {
      const refreshed = await client.auth.refreshSession();
      if (refreshed.data.session?.access_token) return refreshed.data.session.access_token;
    }
    return session.access_token ?? null;
  } catch {
    return null;
  }
}
