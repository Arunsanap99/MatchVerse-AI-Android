import type { NextFunction, Request, Response } from 'express';

import { env } from '../config/env.js';
import { getSupabasePublicClient, getSupabaseUserClient } from '../lib/supabase.js';

export type UserRole = 'candidate' | 'admin';

export interface AuthenticatedUser {
  id: string;
  email: string | null;
  role: UserRole;
  fullName: string | null;
}

export type TokenVerifier = (token: string) => Promise<AuthenticatedUser | null>;

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      accessToken?: string;
    }
  }
}

export const defaultTokenVerifier: TokenVerifier = async (token: string) => {
  if (!env.hasSupabasePublic) {
    throw new Error('Backend Supabase auth is not configured.');
  }
  const publicClient = getSupabasePublicClient();
  const { data, error } = await publicClient.auth.getUser(token);
  if (error || !data.user) {
    return null;
  }

  // Fetch authoritative role under the user's own JWT (respects RLS profiles_select_own).
  const userClient = getSupabaseUserClient(token);
  const { data: profile } = await userClient
    .from('profiles')
    .select('role, full_name, email')
    .eq('id', data.user.id)
    .maybeSingle();

  const role: UserRole = data.user.email_confirmed_at && profile?.role === 'admin' ? 'admin' : 'candidate';

  return {
    id: data.user.id,
    email: data.user.email ?? null,
    role,
    fullName: profile?.full_name ?? null,
  };
};

export function createAuthMiddleware(verifier: TokenVerifier = defaultTokenVerifier) {
  return async function authenticate(req: Request, res: Response, next: NextFunction) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing Bearer access token.' });
      return;
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      res.status(401).json({ error: 'Empty Bearer access token.' });
      return;
    }

    try {
      const user = await verifier(token);
      if (!user) {
        res.status(401).json({ error: 'Invalid or expired access token.' });
        return;
      }
      req.user = user;
      req.accessToken = token;
      next();
    } catch {
      res.status(503).json({error:'Authentication service unavailable.'});
    }
  };
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.user.role !== 'admin') {
    res.status(403).json({ error: 'Admin access required.' });
    return;
  }
  next();
}
