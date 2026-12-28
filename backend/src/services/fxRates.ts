export interface FxRatesSnapshot {
  base: 'INR';
  /** Maps ISO-4217 currency code -> units of that currency per 1 INR (e.g. USD ≈ 0.01076). */
  rates: Record<string, number>;
  /** Human-readable provider source(s). */
  provider: string;
  /** Date reported by primary FX source (YYYY-MM-DD or UTC timestamp date). */
  date: string;
  /** ISO timestamp when the backend fetched these rates. */
  fetchedAt: string;
  /** ISO timestamp when the cache entry should refresh. */
  expiresAt: string;
  /** True if served from expired cache because upstream refresh failed. */
  stale: boolean;
}

const FX_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 7_000;

let cachedSnapshot: FxRatesSnapshot | null = null;
let inflightFetch: Promise<FxRatesSnapshot> | null = null;

function sanitizeRates(raw: unknown): Record<string, number> {
  const out: Record<string, number> = { INR: 1 };
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const code = k.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) continue;
    const num = Number(v);
    if (!Number.isFinite(num) || num <= 0 || num > 1_000_000) continue;
    out[code] = num;
  }
  return out;
}

async function fetchJsonWithTimeout(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      signal: ctrl.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'MatchVerse/1.0 (+https://github.com/Arunsanap99/MatchVerse-AI-Android)',
      },
    });
    if (!res.ok) throw new Error(`FX HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function loadFxRates(options?: {
  fetchFn?: typeof fetch;
  nowMs?: number;
  forceRefresh?: boolean;
}): Promise<FxRatesSnapshot> {
  const fetchFn = options?.fetchFn ?? globalThis.fetch;
  const nowMs = options?.nowMs ?? Date.now();
  const useSharedCache = !options?.fetchFn;

  if (useSharedCache && !options?.forceRefresh && cachedSnapshot && Date.parse(cachedSnapshot.expiresAt) > nowMs) {
    return cachedSnapshot;
  }
  if (useSharedCache && inflightFetch && !options?.forceRefresh) {
    return inflightFetch;
  }

  const run = async (): Promise<FxRatesSnapshot> => {
    const providers: string[] = [];
    let date = '';
    const mergedRates: Record<string, number> = { INR: 1 };

    // Secondary open feed covers 160+ currencies (PEN, PHP, AED, SAR, MYR, etc.).
    // Primary ECB/Frankfurter feed overrides major currencies with official daily reference rates.
    const [erResult, ecbResult] = await Promise.allSettled([
      fetchJsonWithTimeout('https://open.er-api.com/v6/latest/INR', fetchFn),
      fetchJsonWithTimeout('https://api.frankfurter.dev/v1/latest?base=INR', fetchFn),
    ]);

    if (erResult.status === 'fulfilled') {
      const data = erResult.value as { result?: string; rates?: unknown; time_last_update_utc?: string };
      if (data?.result === 'success' && data.rates) {
        Object.assign(mergedRates, sanitizeRates(data.rates));
        providers.push('ExchangeRate-API');
        const parsed = data.time_last_update_utc ? Date.parse(data.time_last_update_utc) : NaN;
        if (Number.isFinite(parsed)) {
          date = new Date(parsed).toISOString().slice(0, 10);
        }
      }
    }

    if (ecbResult.status === 'fulfilled') {
      const data = ecbResult.value as { base?: string; rates?: unknown; date?: string };
      if (data?.base === 'INR' && data.rates) {
        Object.assign(mergedRates, sanitizeRates(data.rates));
        providers.unshift('Frankfurter (ECB)');
        if (typeof data.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date)) {
          date = data.date;
        }
      }
    }

    if (Object.keys(mergedRates).length <= 1) {
      if (useSharedCache && cachedSnapshot) {
        return { ...cachedSnapshot, stale: true };
      }
      throw new Error('All exchange rate providers unavailable');
    }

    const fetchedAt = new Date(nowMs).toISOString();
    const snapshot: FxRatesSnapshot = {
      base: 'INR',
      rates: mergedRates,
      provider: providers.join(' + '),
      date: date || fetchedAt.slice(0, 10),
      fetchedAt,
      expiresAt: new Date(nowMs + FX_CACHE_TTL_MS).toISOString(),
      stale: false,
    };

    if (useSharedCache) {
      cachedSnapshot = snapshot;
    }
    return snapshot;
  };

  if (!useSharedCache) return run();

  inflightFetch = run().finally(() => {
    inflightFetch = null;
  });
  return inflightFetch;
}

export function clearFxRatesCache(): void {
  cachedSnapshot = null;
  inflightFetch = null;
}

/** Converts an amount from a foreign ISO currency into INR using a base=INR snapshot. */
export function convertToInr(amount: number, currency: string, rates: Record<string, number>): number | null {
  const code = currency.trim().toUpperCase();
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (code === 'INR') return amount;
  const perInr = rates[code];
  if (!Number.isFinite(perInr) || perInr <= 0) return null;
  return amount / perInr;
}
