import crypto from 'node:crypto';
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

const AUTH_CACHE_MAX = 500;
const AUTH_CACHE_TTL_MS = 10_000;
const authCache = new Map<string, { user: AuthenticatedUser; expiresAt: number }>();

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function readJwtExpMs(token: string): number | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

export function clearAuthCache(): void {
  authCache.clear();
}

export const defaultTokenVerifier: TokenVerifier = async (token: string) => {
  if (!env.hasSupabasePublic) {
    throw new Error('Backend Supabase auth is not configured.');
  }
  const now = Date.now();
  const key = hashToken(token);
  const cached = authCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.user;
  }
  if (cached) authCache.delete(key);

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
  const user: AuthenticatedUser = {
    id: data.user.id,
    email: data.user.email ?? null,
    role,
    fullName: profile?.full_name ?? null,
  };

  // Bound cache size & never cache past JWT exp or short TTL (10s).
  const jwtExpMs = readJwtExpMs(token);
  const ttlEnd = jwtExpMs ? Math.min(now + AUTH_CACHE_TTL_MS, jwtExpMs) : now + AUTH_CACHE_TTL_MS;
  if (ttlEnd > now) {
    if (authCache.size >= AUTH_CACHE_MAX) {
      const oldest = authCache.keys().next().value;
      if (oldest) authCache.delete(oldest);
    }
    authCache.set(key, { user, expiresAt: ttlEnd });
  }
  return user;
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
