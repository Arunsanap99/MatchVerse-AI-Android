import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { API_BASE_URL } from '@/lib/api/client';
import type { FxRatesData } from '@/lib/salaryFormat';

const FX_STORAGE_KEY = 'mv-fx-rates-v1';
const FX_REFRESH_AGE_MS = 6 * 60 * 60 * 1000;

const FxRatesContext = createContext<FxRatesData | null>(null);

export function FxRatesProvider({ children }: { children: React.ReactNode }) {
  const [rates, setRates] = useState<FxRatesData | null>(null);
  const lastFetchedMsRef = useRef<number>(0);
  const inflightRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async (force = false) => {
    if (!API_BASE_URL || (!__DEV__ && !API_BASE_URL.startsWith('https://'))) return;
    if (inflightRef.current) return;
    if (!force && lastFetchedMsRef.current > 0 && Date.now() - lastFetchedMsRef.current < FX_REFRESH_AGE_MS) {
      return;
    }

    inflightRef.current = true;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12_000);
    try {
      const res = await fetch(`${API_BASE_URL}/api/v1/recruitment/fx-rates`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: ctrl.signal,
      });
      if (!res.ok) return;
      const data = (await res.json()) as FxRatesData;
      if (data?.base !== 'INR' || !data.rates || typeof data.rates !== 'object') return;
      lastFetchedMsRef.current = Date.parse(data.fetchedAt) || Date.now();
      if (mountedRef.current) setRates(data);
      await AsyncStorage.setItem(FX_STORAGE_KEY, JSON.stringify(data)).catch(() => {});
    } catch {
      // Keep last cached timestamped rates on transient/offline failure.
    } finally {
      clearTimeout(timer);
      inflightRef.current = false;
    }
  }, []);

  useEffect(() => {
    let active = true;
    const bootTimer = setTimeout(() => {
      void AsyncStorage.getItem(FX_STORAGE_KEY)
        .then((raw) => {
          if (!active || !raw) return;
          const parsed = JSON.parse(raw) as FxRatesData;
          if (parsed?.base === 'INR' && parsed.rates && typeof parsed.rates === 'object') {
            lastFetchedMsRef.current = Date.parse(parsed.fetchedAt) || 0;
            setRates(parsed);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (active) void refresh(false);
        });
    }, 50);

    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh(false);
    });

    return () => {
      active = false;
      clearTimeout(bootTimer);
      sub.remove();
    };
  }, [refresh]);

  const value = useMemo(() => rates, [rates]);
  return <FxRatesContext.Provider value={value}>{children}</FxRatesContext.Provider>;
}

export function useFxRates(): FxRatesData | null {
  return useContext(FxRatesContext);
}
