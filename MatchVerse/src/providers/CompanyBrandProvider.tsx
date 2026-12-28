import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { API_BASE_URL } from '@/lib/api/client';

export interface CompanyBrandRecord {
  id: string | null;
  name: string;
  domain: string | null;
  logoUrl: string | null;
  logoSource: string | null;
  website: string | null;
  careersUrl: string | null;
  verified: boolean;
  updatedAt: string;
}

export interface BrandRequestInput {
  key: string;
  companyId?: string | null;
  companyName?: string | null;
  applyUrl?: string | null;
}

const STORAGE_KEY = 'mv-company-brands-v2';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 350;
const BATCH_DEBOUNCE_MS = 80;
const MAX_BATCH_SIZE = 50;

const LETTER_PALETTES = [
  { bg: '#EEF2FF', fg: '#3730A3', border: '#C7D2FE' },
  { bg: '#ECFDF5', fg: '#0F766E', border: '#A7F3D0' },
  { bg: '#EFF6FF', fg: '#1D4ED8', border: '#BFDBFE' },
  { bg: '#FFF1F2', fg: '#BE123C', border: '#FECDD3' },
  { bg: '#F8FAFC', fg: '#0F172A', border: '#CBD5E1' },
  { bg: '#FEF3C7', fg: '#92400E', border: '#FDE68A' },
];

export function letterTileStyle(name: string): { bg: string; fg: string; border: string; letter: string } {
  const trimmed = (name || '').trim();
  const firstAlnum = trimmed.match(/[\p{L}\p{N}]/u)?.[0]?.toLocaleUpperCase() || '?';
  let hash = 0;
  for (let i = 0; i < trimmed.length; i++) {
    hash = (hash * 31 + trimmed.charCodeAt(i)) >>> 0;
  }
  const palette = LETTER_PALETTES[hash % LETTER_PALETTES.length];
  return { ...palette, letter: firstAlnum };
}

const BLOCKED_AGGREGATOR_LOGO_RE =
  /(^|\.)(devsunite\.com|arbeitnow\.|himalayas\.app|jobicy\.com|remotive\.com|remoteok\.com|weworkremotely\.com|workingnomads\.com|jobspresso\.co|nodesk\.co|hiredoor\.in)$/i;

export function isSafeRasterLogoUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('https://')) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    if (BLOCKED_AGGREGATOR_LOGO_RE.test(host)) return false;
    if (/(^|\.)(google\.com|gstatic\.com|clearbit\.com|logo\.dev)$/.test(host) && /favicon|logo|s2/i.test(u.href)) return false;
    const path = u.pathname.toLowerCase();
    if (path.endsWith('.svg') || path.endsWith('.svgz')) return false;
    return true;
  } catch {
    return false;
  }
}

interface StoredEntry {
  brand: CompanyBrandRecord;
  expiresAt: number;
}

interface BrandContextValue {
  version: number;
  getBrand: (key: string) => CompanyBrandRecord | null;
  enqueueBrand: (req: BrandRequestInput) => void;
  isLogoFailed: (url: string) => boolean;
  markLogoFailed: (url: string) => void;
}

const defaultValue: BrandContextValue = {
  version: 0,
  getBrand: () => null,
  enqueueBrand: () => {},
  isLogoFailed: () => false,
  markLogoFailed: () => {},
};

const CompanyBrandContext = createContext<BrandContextValue>(defaultValue);

export function makeBrandKey(companyId?: string | null, companyName?: string | null, applyUrl?: string | null): string {
  if (companyId) return `id:${companyId}`;
  const cleanName = (companyName || '').trim().toLowerCase();
  if (cleanName) return `name:${cleanName}`;
  if (applyUrl) return `url:${applyUrl.slice(0, 80)}`;
  return 'unknown';
}

export function CompanyBrandProvider({ children }: { children: React.ReactNode }) {
  const [version, setVersion] = useState(0);
  const cacheRef = useRef<Map<string, StoredEntry>>(new Map());
  const failedUrlsRef = useRef<Set<string>>(new Set());
  const queuedRef = useRef<Map<string, BrandRequestInput>>(new Map());
  const inflightKeysRef = useRef<Set<string>>(new Set());
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const schedulePersist = useCallback(() => {
    if (persistTimerRef.current) return;
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null;
      const obj: Record<string, StoredEntry> = {};
      const now = Date.now();
      for (const [k, v] of cacheRef.current.entries()) {
        if (v.expiresAt > now) obj[k] = v;
      }
      void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(obj)).catch(() => {});
    }, 1500);
  }, []);

  const flushRef = useRef<() => Promise<void>>(async () => {});

  const flushBatch = useCallback(async () => {
    flushTimerRef.current = null;
    if (!API_BASE_URL || (!__DEV__ && !API_BASE_URL.startsWith('https://'))) {
      queuedRef.current.clear();
      return;
    }

    const batch = [...queuedRef.current.values()].slice(0, MAX_BATCH_SIZE);
    for (const item of batch) {
      queuedRef.current.delete(item.key);
      inflightKeysRef.current.add(item.key);
    }
    if (batch.length === 0) return;

    // Drain any remaining queued items in a follow-up tick.
    if (queuedRef.current.size > 0 && !flushTimerRef.current) {
      flushTimerRef.current = setTimeout(() => void flushRef.current(), BATCH_DEBOUNCE_MS);
    }

    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const res = await fetch(`${API_BASE_URL}/api/v1/recruitment/companies/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ items: batch }),
        signal: ctrl.signal,
      });
      if (!res.ok) return;
      const payload = (await res.json()) as { items?: Record<string, CompanyBrandRecord> };
      const resolved = payload?.items ?? {};
      const now = Date.now();
      let changed = false;

      for (const item of batch) {
        const record = resolved[item.key];
        if (!record) {
          continue;
        }
        const ttl = record.logoUrl ? CACHE_TTL_MS : MISS_TTL_MS;
        if (cacheRef.current.size >= MAX_CACHE_ENTRIES) {
          const oldest = cacheRef.current.keys().next().value;
          if (oldest) cacheRef.current.delete(oldest);
        }
        const prev = cacheRef.current.get(item.key)?.brand;
        cacheRef.current.set(item.key, { brand: record, expiresAt: now + ttl });
        if (!prev || prev.logoUrl !== record.logoUrl || prev.verified !== record.verified) {
          changed = true;
        }
      }

      if (changed) {
        schedulePersist();
        if (mountedRef.current) setVersion((v) => v + 1);
      }
    } catch {
      // Non-fatal: cards remain cleanly rendered with letter tile fallbacks.
    } finally {
      clearTimeout(timeout);
      for (const item of batch) {
        inflightKeysRef.current.delete(item.key);
      }
    }
  }, [schedulePersist]);

  useEffect(() => {
    flushRef.current = flushBatch;
  }, [flushBatch]);

  useEffect(() => {
    mountedRef.current = true;
    const boot = setTimeout(() => {
      void AsyncStorage.getItem(STORAGE_KEY)
        .then((raw) => {
          if (!mountedRef.current || !raw) return;
          const parsed = JSON.parse(raw) as Record<string, StoredEntry>;
          const now = Date.now();
          let loaded = 0;
          for (const [k, v] of Object.entries(parsed)) {
            if (v?.brand && v.expiresAt > now) {
              cacheRef.current.set(k, v);
              loaded++;
            }
          }
          if (loaded > 0 && mountedRef.current) setVersion((v) => v + 1);
        })
        .catch(() => {});
    }, 0);

    return () => {
      mountedRef.current = false;
      clearTimeout(boot);
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    };
  }, []);

  const getBrand = useCallback((key: string): CompanyBrandRecord | null => {
    const entry = cacheRef.current.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      cacheRef.current.delete(key);
      return null;
    }
    return entry.brand;
  }, []);

  const enqueueBrand = useCallback(
    (req: BrandRequestInput) => {
      if (!req.key || req.key === 'unknown') return;
      const cached = cacheRef.current.get(req.key);
      if (cached && cached.expiresAt > Date.now()) return;
      if (inflightKeysRef.current.has(req.key) || queuedRef.current.has(req.key)) return;
      queuedRef.current.set(req.key, req);
      if (!flushTimerRef.current) {
        flushTimerRef.current = setTimeout(() => void flushBatch(), BATCH_DEBOUNCE_MS);
      }
    },
    [flushBatch],
  );

  const isLogoFailed = useCallback((url: string) => failedUrlsRef.current.has(url), []);

  const markLogoFailed = useCallback((url: string) => {
    if (!url || failedUrlsRef.current.has(url)) return;
    failedUrlsRef.current.add(url);
    if (mountedRef.current) setVersion((v) => v + 1);
  }, []);

  const value = useMemo<BrandContextValue>(
    () => ({ version, getBrand, enqueueBrand, isLogoFailed, markLogoFailed }),
    [enqueueBrand, getBrand, isLogoFailed, markLogoFailed, version],
  );

  return <CompanyBrandContext.Provider value={value}>{children}</CompanyBrandContext.Provider>;
}

export function useCompanyBrand(
  companyId?: string | null,
  companyName?: string | null,
  applyUrl?: string | null,
  inlineLogoUrl?: string | null,
): { logoUrl: string | null; markFailed: (url: string) => void } {
  const ctx = useContext(CompanyBrandContext);
  const key = makeBrandKey(companyId, companyName, applyUrl);
  const cached = ctx.getBrand(key);
  const safeInline = inlineLogoUrl && isSafeRasterLogoUrl(inlineLogoUrl) && !ctx.isLogoFailed(inlineLogoUrl)
    ? inlineLogoUrl
    : null;
  const safeCached = cached?.logoUrl && isSafeRasterLogoUrl(cached.logoUrl) && !ctx.isLogoFailed(cached.logoUrl)
    ? cached.logoUrl
    : null;

  useEffect(() => {
    if (!safeInline && !cached && (companyId || companyName || applyUrl)) {
      ctx.enqueueBrand({ key, companyId, companyName, applyUrl });
    }
  }, [applyUrl, cached, companyId, companyName, ctx, key, safeInline]);

  return {
    logoUrl: safeInline ?? safeCached,
    markFailed: ctx.markLogoFailed,
  };
}
