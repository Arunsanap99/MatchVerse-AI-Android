import AsyncStorage from '@react-native-async-storage/async-storage';
import { usePathname } from 'expo-router';
import * as Updates from 'expo-updates';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import {
  OTA_RELOAD_ATTEMPT_KEY,
  OTA_STARTUP_DELAY_MS,
  shouldAutoApplyOnResume,
  shouldCheckForOta,
} from '@/lib/otaPolicy';
import { useAuth } from '@/providers/AuthProvider';

export type OtaStatus = 'idle' | 'checking' | 'downloading' | 'ready' | 'up-to-date' | 'error' | 'unavailable';

interface OtaContextValue {
  enabled: boolean;
  status: OtaStatus;
  isEmergencyLaunch: boolean;
  emergencyLaunchReason: string | null;
  isEmbeddedLaunch: boolean;
  channel: string | null;
  runtimeVersion: string | null;
  currentUpdateId: string | null;
  pendingUpdateId: string | null;
  lastCheckedAt: number | null;
  errorMessage: string | null;
  checkNow: (opts?: { force?: boolean }) => Promise<void>;
  applyUpdateNow: () => Promise<void>;
}

const OtaUpdateContext = createContext<OtaContextValue | null>(null);

function extractManifestId(manifest: unknown): string | null {
  if (!manifest || typeof manifest !== 'object') return null;
  const id = (manifest as { id?: unknown }).id;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

export function OtaUpdateProvider({ children }: { children: React.ReactNode }) {
  const { loading: authLoading } = useAuth();
  const pathname = usePathname();
  const runtimeEnabled = Platform.OS === 'android' && !__DEV__ && Boolean(Updates.isEnabled);

  const [status, setStatus] = useState<OtaStatus>(runtimeEnabled ? 'idle' : 'unavailable');
  const [pendingUpdateId, setPendingUpdateId] = useState<string | null>(null);
  const [dismissedPromptId, setDismissedPromptId] = useState<string | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const reloadingRef = useRef(false);
  const lastCheckAtRef = useRef<number | null>(null);
  const pendingUpdateIdRef = useRef<string | null>(null);
  const backgroundedAtRef = useRef<number | null>(null);
  const attemptedReloadIdRef = useRef<string | null>(null);
  const pathnameRef = useRef<string>(pathname);
  const appStateRef = useRef<string>(AppState.currentState ?? 'active');
  const startupScheduledRef = useRef(false);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const checkNow = useCallback(
    async (opts?: { force?: boolean }) => {
      const now = Date.now();
      const allowed = shouldCheckForOta({
        platform: Platform.OS,
        isDev: __DEV__,
        isEnabled: Boolean(Updates.isEnabled),
        isEmergencyLaunch: Boolean(Updates.isEmergencyLaunch),
        inFlight: inFlightRef.current || reloadingRef.current,
        lastCheckAt: lastCheckAtRef.current,
        now,
        force: opts?.force === true,
      });
      if (!allowed) return;

      inFlightRef.current = true;
      lastCheckAtRef.current = now;
      if (mountedRef.current) {
        setLastCheckedAt(now);
        setErrorMessage(null);
        if (!pendingUpdateIdRef.current) setStatus('checking');
      }

      try {
        const check = await Updates.checkForUpdateAsync();
        if (!mountedRef.current) return;

        if (!check.isAvailable) {
          if (!pendingUpdateIdRef.current) setStatus('up-to-date');
          return;
        }

        const candidateId = extractManifestId(check.manifest);
        if (candidateId && candidateId === pendingUpdateIdRef.current) {
          setStatus('ready');
          return;
        }

        setStatus('downloading');
        const fetched = await Updates.fetchUpdateAsync();
        if (!mountedRef.current) return;

        if (fetched.isNew) {
          const nextId = extractManifestId(fetched.manifest) ?? candidateId ?? 'pending';
          pendingUpdateIdRef.current = nextId;
          setPendingUpdateId(nextId);
          setStatus('ready');
        } else if (pendingUpdateIdRef.current) {
          setStatus('ready');
        } else {
          setStatus('up-to-date');
        }
      } catch {
        if (!mountedRef.current) return;
        // Preserve any already-downloaded update state and never disrupt the active user session.
        if (pendingUpdateIdRef.current) {
          setStatus('ready');
        } else {
          setStatus('error');
          setErrorMessage('Could not check for live updates right now. Will retry automatically.');
        }
      } finally {
        inFlightRef.current = false;
      }
    },
    [],
  );

  const applyUpdateNow = useCallback(async () => {
    if (!runtimeEnabled || reloadingRef.current) return;
    const targetId = pendingUpdateIdRef.current;
    if (!targetId) return;

    reloadingRef.current = true;
    try {
      attemptedReloadIdRef.current = targetId;
      await AsyncStorage.setItem(OTA_RELOAD_ATTEMPT_KEY, targetId).catch(() => {});
      await Updates.reloadAsync();
    } catch {
      reloadingRef.current = false;
      if (mountedRef.current) {
        setErrorMessage('Update will apply automatically the next time you restart MatchVerse.');
      }
    }
  }, [runtimeEnabled]);

  useEffect(() => {
    if (!runtimeEnabled || authLoading || startupScheduledRef.current) return;
    startupScheduledRef.current = true;

    const timer = setTimeout(() => {
      void AsyncStorage.getItem(OTA_RELOAD_ATTEMPT_KEY)
        .then((stored) => {
          if (mountedRef.current && stored) {
            attemptedReloadIdRef.current = stored;
          }
        })
        .catch(() => {})
        .finally(() => {
          if (mountedRef.current) void checkNow({ force: false });
        });
    }, OTA_STARTUP_DELAY_MS);

    return () => clearTimeout(timer);
  }, [authLoading, checkNow, runtimeEnabled]);

  useEffect(() => {
    if (!runtimeEnabled) return;

    const subscription = AppState.addEventListener('change', (nextState) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;

      if (nextState === 'background') {
        backgroundedAtRef.current = Date.now();
        return;
      }

      if (nextState === 'active' && (prevState === 'background' || prevState === 'inactive')) {
        const bgAt = backgroundedAtRef.current;
        backgroundedAtRef.current = null;

        const canAutoApply = shouldAutoApplyOnResume({
          backgroundedAt: bgAt,
          now: Date.now(),
          pathname: pathnameRef.current,
          updateReady: Boolean(pendingUpdateIdRef.current),
          pendingUpdateId: pendingUpdateIdRef.current,
          currentUpdateId: Updates.updateId,
          alreadyAttemptedId: attemptedReloadIdRef.current,
          isEmergencyLaunch: Boolean(Updates.isEmergencyLaunch),
        });

        if (canAutoApply) {
          void applyUpdateNow();
          return;
        }

        void checkNow({ force: false });
      }
    });

    return () => subscription.remove();
  }, [applyUpdateNow, checkNow, runtimeEnabled]);

  const value = useMemo<OtaContextValue>(
    () => ({
      enabled: runtimeEnabled,
      status,
      isEmergencyLaunch: Boolean(Updates.isEmergencyLaunch),
      emergencyLaunchReason: Updates.emergencyLaunchReason ?? null,
      isEmbeddedLaunch: Boolean(Updates.isEmbeddedLaunch),
      channel: Updates.channel ?? null,
      runtimeVersion: Updates.runtimeVersion ?? null,
      currentUpdateId: Updates.updateId ?? null,
      pendingUpdateId,
      lastCheckedAt,
      errorMessage,
      checkNow,
      applyUpdateNow,
    }),
    [applyUpdateNow, checkNow, errorMessage, lastCheckedAt, pendingUpdateId, runtimeEnabled, status],
  );

  const onCriticalRoute = /^\/(apply|payment|checkout|billing|upload-resume|auth|onboarding)/i.test(pathname || '');
  const showUpdateDialog =
    runtimeEnabled &&
    status === 'ready' &&
    Boolean(pendingUpdateId) &&
    dismissedPromptId !== pendingUpdateId &&
    !onCriticalRoute;

  return (
    <OtaUpdateContext.Provider value={value}>
      {children}
      <Modal
        visible={showUpdateDialog}
        transparent
        animationType="fade"
        onRequestClose={() => setDismissedPromptId(pendingUpdateId)}
      >
        <View style={modalStyles.backdrop}>
          <View style={modalStyles.card}>
            <Text style={modalStyles.title}>Update available</Text>
            <Text style={modalStyles.body}>
              A new MatchVerse update is ready to install. Restart now to apply the latest fixes and improvements — your login session and saved jobs stay intact.
            </Text>
            <View style={modalStyles.actions}>
              <Pressable
                accessibilityRole="button"
                style={[modalStyles.btn, modalStyles.btnSecondary]}
                onPress={() => setDismissedPromptId(pendingUpdateId)}
              >
                <Text style={modalStyles.btnSecondaryText}>Later</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={[modalStyles.btn, modalStyles.btnPrimary]}
                onPress={() => void applyUpdateNow()}
              >
                <Text style={modalStyles.btnPrimaryText}>Restart &amp; update</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </OtaUpdateContext.Provider>
  );
}

const modalStyles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
    gap: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    color: '#0F172A',
  },
  body: {
    fontSize: 14,
    lineHeight: 20,
    color: '#475569',
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
  },
  btn: {
    flex: 1,
    minHeight: 42,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  btnSecondary: {
    backgroundColor: '#F1F5F9',
  },
  btnSecondaryText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#334155',
  },
  btnPrimary: {
    backgroundColor: '#2563EB',
  },
  btnPrimaryText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#FFFFFF',
  },
});

export function useOtaUpdates(): OtaContextValue {
  const ctx = useContext(OtaUpdateContext);
  if (!ctx) {
    throw new Error('useOtaUpdates must be used inside <OtaUpdateProvider>.');
  }
  return ctx;
}
