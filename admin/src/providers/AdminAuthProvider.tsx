import type { Session } from '@supabase/supabase-js';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

import { AdminDenied, adminApi, type AdminUser } from '../lib/api';
import { getSupabaseClient, isSupabaseConfigured } from '../lib/supabase';

interface AdminAuthContextValue {
  session: Session | null;
  adminUser: AdminUser | null;
  loading: boolean;
  authError: string | null;
  isConfigured: boolean;
  signIn: (email: string, password: string) => Promise<string | null>;
  verifyCode: (email:string,code:string)=>Promise<string|null>;
  signOut: () => Promise<void>;
}

const AdminAuthContext = createContext<AdminAuthContextValue | null>(null);

export function AdminAuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [adminUser, setAdminUser] = useState<AdminUser | null>(null);
  const [loading, setLoading] = useState<boolean>(isSupabaseConfigured);
  const [authError, setAuthError] = useState<string | null>(null);

  const epoch = React.useRef(0);
  const verifyServerAdmin = useCallback(async (nextSession: Session | null) => {
    const current = ++epoch.current;
    if (!nextSession) {
      setAdminUser(null);
      return null;
    }
    try {
      const { user } = await adminApi.getMe(nextSession.access_token);
      if (current !== epoch.current) return null;
      if (user.id !== nextSession.user.id || user.role !== 'admin') {
        await getSupabaseClient().auth.signOut({ scope: 'local' });
        setSession(null);
        setAdminUser(null);
        const msg = 'Access denied. This account does not have admin privileges.';
        setAuthError(msg);
        return msg;
      }
      setAuthError(null);
      setAdminUser(user);
      return null;
    } catch (err) {
      if (current !== epoch.current) return null;
      setSession(null);
      setAdminUser(null);
      if (err instanceof AdminDenied)
        await getSupabaseClient()
          .auth.signOut({ scope: 'local' })
          .catch(() => {});
      const msg = err instanceof Error ? err.message : 'Server admin verification failed.';
      setAuthError(msg);
      return msg;
    }
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false);
      return;
    }

    const supabase = getSupabaseClient();
    let active = true;

    supabase.auth
      .getSession()
      .then(async ({ data }) => {
        if (!active) return;
        setSession(data.session ?? null);
        await verifyServerAdmin(data.session ?? null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession);
      if (!nextSession) {
        epoch.current++;
        setAdminUser(null);
      } else if (_event === 'TOKEN_REFRESHED' || _event === 'USER_UPDATED') {
        setAdminUser(null);
        const version = ++epoch.current;
        setTimeout(() => {
          if (active && version === epoch.current) void verifyServerAdmin(nextSession);
        }, 0);
      } else if (_event === 'SIGNED_IN') {
        setAdminUser((previous) => (previous?.id === nextSession.user.id ? previous : null));
      }
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [verifyServerAdmin]);

  const signIn = useCallback(
    async (email: string, password: string): Promise<string | null> => {
      if (!isSupabaseConfigured) {
        return 'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in admin/.env.';
      }
      setAuthError(null);
      const supabase = getSupabaseClient();
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });
      if (error || !data.session) {
        return error?.message ?? 'Sign in failed.';
      }
      setSession(data.session);
      return verifyServerAdmin(data.session);
    },
    [verifyServerAdmin],
  );

  const verifyCode=useCallback(async(email:string,code:string)=>{
 setAuthError(null);
 const {data,error}=await getSupabaseClient().auth.verifyOtp({type:'email',email:email.trim().toLowerCase(),token:code});
 if(error||!data.session)return 'Invalid or expired code. Request a new code and try again.';
 setSession(data.session);
 return verifyServerAdmin(data.session);
 },[verifyServerAdmin]);
  const signOut = useCallback(async () => {
    if (isSupabaseConfigured) {
      await getSupabaseClient().auth.signOut({scope:'local'});
    }
    setSession(null);
    setAdminUser(null);
    setAuthError(null);
  }, []);

  const value = useMemo<AdminAuthContextValue>(
    () => ({
      session,
      adminUser,
      loading,
      authError,
      isConfigured: isSupabaseConfigured,
      signIn,verifyCode,
      signOut,
    }),
    [session, adminUser, loading, authError, signIn, signOut],
  );

  return <AdminAuthContext.Provider value={value}>{children}</AdminAuthContext.Provider>;
}

export function useAdminAuth() {
  const ctx = useContext(AdminAuthContext);
  if (!ctx) throw new Error('useAdminAuth must be used inside AdminAuthProvider.');
  return ctx;
}
