import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { env } from '../config/env.js';

let publicClient: SupabaseClient | null = null;
let adminClient: SupabaseClient | null = null;

export function getSupabasePublicClient(): SupabaseClient {
  if (!env.hasSupabasePublic) {
    throw new Error('SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must be configured on the backend.');
  }
  if (!publicClient) {
    publicClient = createClient(env.SUPABASE_URL!, env.SUPABASE_PUBLISHABLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }
  return publicClient;
}

export function getSupabaseUserClient(accessToken: string): SupabaseClient {
  if (!env.hasSupabasePublic) {
    throw new Error('SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must be configured on the backend.');
  }
  return createClient(env.SUPABASE_URL!, env.SUPABASE_PUBLISHABLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  });
}

export function getSupabaseAdminClient(): SupabaseClient | null {
  if (!env.hasSupabaseAdmin) {
    return null;
  }
  if (!adminClient) {
    adminClient = createClient(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }
  return adminClient;
}
