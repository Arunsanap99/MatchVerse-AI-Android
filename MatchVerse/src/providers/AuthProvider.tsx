import { clearApiClientCache } from '@/lib/api/client';
import { authMessage } from '@/lib/authMessages';
import { clearJobsDataCache } from '@/lib/jobsData';
import { detachPush } from '@/lib/notifications';
import type { Session, User } from '@supabase/supabase-js';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';

export interface UserProfile {
  id: string;
  email: string | null;
  full_name: string | null;
  phone: string | null;
  headline: string | null;
  location: string | null;
  avatar_url: string | null;
  role: 'candidate' | 'admin';
  created_at?: string;
  updated_at?: string;
}

interface AuthResult {
  error: string | null;
  needsEmailConfirmation?: boolean;
}

interface SignUpInput {
  email: string;
  password: string;
  fullName: string;
  phone?: string;
}

interface AuthContextValue {
  session: Session | null;
  user: User | null;
  profile: UserProfile | null;
  loading: boolean;
  isConfigured: boolean;
  isAuthenticated: boolean;
  profileSchemaReady: boolean;
  signIn: (email: string, password: string) => Promise<AuthResult>;
  signUp: (input: SignUpInput) => Promise<AuthResult>;
  signOut: () => Promise<AuthResult>;
  signOutOtherDevices: () => Promise<AuthResult>;
  sendPasswordReset: (email: string) => Promise<AuthResult>;
  verifyRecoveryOtp: (email: string, token: string) => Promise<AuthResult>;
  updatePassword: (newPassword: string) => Promise<AuthResult>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function isMissingProfilesTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    /relation .*profiles.* does not exist/i.test(error.message ?? '') ||
    /could not find the table.*profiles/i.test(error.message ?? '')
  );
}

function buildFallbackProfile(user: User): UserProfile {
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  return {
    id: user.id,
    email: user.email ?? null,
    full_name: typeof meta.full_name === 'string' ? meta.full_name : null,
    phone: typeof meta.phone === 'string' ? meta.phone : null,
    headline: null,
    location: null,
    avatar_url: typeof meta.avatar_url === 'string' ? meta.avatar_url : null,
    role: 'candidate',
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(isSupabaseConfigured);
  const [profileSchemaReady, setProfileSchemaReady] = useState<boolean>(true);

  const profileRequest = React.useRef(0);
  const loadProfile = useCallback(async (user: User | null) => {
    const current = ++profileRequest.current;
    if (!user || !isSupabaseConfigured) {
      setProfile(null);
      return;
    }
    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase
        .from('profiles')
        .select('id, email, full_name, phone, headline, location, avatar_url, role, created_at, updated_at')
        .eq('id', user.id)
        .maybeSingle();
      if (current !== profileRequest.current) return;

      if (error) {
        if (isMissingProfilesTableError(error)) {
          setProfileSchemaReady(false);
        }
        setProfile(buildFallbackProfile(user));
        return;
      }

      setProfileSchemaReady(true);
      if (data) {
        setProfile(data as UserProfile);
      } else {
        setProfile(buildFallbackProfile(user));
      }
    } catch {
      if (current === profileRequest.current) setProfile(buildFallbackProfile(user));
    }
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) return;

    const supabase = getSupabaseClient();
    let active = true;

    let changed = false;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!active || changed) return;
        const nextSession = data.session ?? null;
        setSession(nextSession);
        // Unblock splash screen as soon as local SecureStore session restores; profile loads in parallel.
        setLoading(false);
        void loadProfile(nextSession?.user ?? null);
      })
      .catch(() => {
        if (!active || changed) return;
        setSession(null);
        setProfile(null);
        setLoading(false);
      });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      changed = true;
      setLoading(false);
      profileRequest.current++;
      setProfile((previous) => (previous?.id === nextSession?.user.id ? previous : null));
      setSession(nextSession);
      const version = profileRequest.current;
      setTimeout(() => {
        if (active && version === profileRequest.current) void loadProfile(nextSession?.user ?? null);
      }, 0);
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [loadProfile]);

  const requireClient = useCallback(():
    | { client: ReturnType<typeof getSupabaseClient> }
    | { error: string } => {
    if (!isSupabaseConfigured) {
      return {
        error:
          'Supabase is not configured. Add EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.',
      };
    }
    return { client: getSupabaseClient() };
  }, []);

  const signIn = useCallback(
    async (email: string, password: string): Promise<AuthResult> => {
      const check = requireClient();
      if ('error' in check) return { error: check.error };
      const { error } = await check.client.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });
      return {
        error: error ? authMessage(error) : null,
        needsEmailConfirmation: error?.code === 'email_not_confirmed',
      };
    },
    [requireClient],
  );

  const signUp = useCallback(
    async ({ email, password, fullName, phone }: SignUpInput): Promise<AuthResult> => {
      const check = requireClient();
      if ('error' in check) return { error: check.error };

      const normalizedEmail = email.trim().toLowerCase();
      const trimmedName = fullName.trim();
      const trimmedPhone = phone?.trim() || null;

      const { data, error } = await check.client.auth.signUp({
        email: normalizedEmail,
        password,
        options: {
          emailRedirectTo: 'matchverse://auth',
          data: {
            full_name: trimmedName,
            phone: trimmedPhone,
          },
        },
      });

      if (error) {
        return { error: authMessage(error) };
      }

      // Supabase returns 200 with empty identities for an already-registered email when confirmations are enabled
      // and does NOT send a signup OTP email. Return a privacy-safe message without confirming account existence
      // or falsely promising a verification code was sent.
      if (!data.session && Array.isArray(data.user?.identities) && data.user.identities.length === 0) {
        return {
          error:
            'We could not start a new verification for this email. If you already have an account, try signing in, using Forgot Password, or continuing with Google.',
          needsEmailConfirmation: false,
        };
      }

      // Profile row creation is handled server-side by the on_auth_user_created trigger.
      if (data.session?.user) {
        await loadProfile(data.session.user);
      }

      return {
        error: null,
        needsEmailConfirmation: !data.session,
      };
    },
    [loadProfile, requireClient],
  );

  const signOut = useCallback(async (): Promise<AuthResult> => {
    const check = requireClient();
    if ('error' in check) return { error: check.error };
    await detachPush().catch(() => {});
    const { error } = await check.client.auth.signOut({ scope: 'local' });
    if (!error) {
      clearApiClientCache();
      clearJobsDataCache();
      setSession(null);
      setProfile(null);
    }
    return { error: error ? authMessage(error) : null };
  }, [requireClient]);

  const signOutOtherDevices = useCallback(async (): Promise<AuthResult> => {
    const check = requireClient();
    if ('error' in check) return { error: check.error };
    const { error } = await check.client.auth.signOut({ scope: 'others' });
    return { error: error ? authMessage(error) : null };
  }, [requireClient]);

  const sendPasswordReset = useCallback(
    async (email: string): Promise<AuthResult> => {
      const check = requireClient();
      if ('error' in check) return { error: check.error };
      const { error } = await check.client.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
        redirectTo: 'matchverse://forgot-password',
      });
      return { error: error ? authMessage(error) : null };
    },
    [requireClient],
  );

  const verifyRecoveryOtp = useCallback(
    async (email: string, token: string): Promise<AuthResult> => {
      const check = requireClient();
      if ('error' in check) return { error: check.error };
      const { error } = await check.client.auth.verifyOtp({
        email: email.trim().toLowerCase(),
        token: token.trim(),
        type: 'recovery',
      });
      return { error: error ? authMessage(error) : null };
    },
    [requireClient],
  );

  const updatePassword = useCallback(
    async (newPassword: string): Promise<AuthResult> => {
      const check = requireClient();
      if ('error' in check) return { error: check.error };
      const { error } = await check.client.auth.updateUser({ password: newPassword });
      return { error: error ? authMessage(error) : null };
    },
    [requireClient],
  );

  const refreshProfile = useCallback(async () => {
    await loadProfile(session?.user ?? null);
  }, [loadProfile, session?.user]);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user: session?.user ?? null,
      profile,
      loading,
      isConfigured: isSupabaseConfigured,
      isAuthenticated: Boolean(session?.user),
      profileSchemaReady,
      signIn,
      signUp,
      signOut,
      signOutOtherDevices,
      sendPasswordReset,
      verifyRecoveryOtp,
      updatePassword,
      refreshProfile,
    }),
    [
      session,
      profile,
      loading,
      profileSchemaReady,
      signIn,
      signUp,
      signOut,
      signOutOtherDevices,
      sendPasswordReset,
      verifyRecoveryOtp,
      updatePassword,
      refreshProfile,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>.');
  }
  return ctx;
}
