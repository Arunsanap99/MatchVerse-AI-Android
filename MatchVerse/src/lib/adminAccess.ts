import { getSupabaseClient } from './supabase';
export async function isVerifiedAdmin(id: string) {
  if (!id) return false;
  const sb = getSupabaseClient();
  const {
    data: { user },
    error,
  } = await sb.auth.getUser();
  if (error || !user?.email_confirmed_at || user.id !== id) return false;
  const role = await sb.from('profiles').select('role').eq('id', id).maybeSingle();
  return !role.error && role.data?.role === 'admin';
}
