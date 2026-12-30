import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, NativeModules, Platform, Pressable, View } from 'react-native';
import { nativeApplicationVersion, nativeBuildVersion } from 'expo-application';
import Constants from 'expo-constants';
import * as FS from 'expo-file-system/legacy';
import * as Notifications from 'expo-notifications';
import { router, useFocusEffect } from 'expo-router';
import { ChevronRight, Download, CheckCircle2 } from 'lucide-react-native';

import { COLORS, VERSION } from '@/constants/mockData';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import {
  availableRelease,
  formatBytes,
  isUpdateRequired,
  shouldClearUpdateState,
  type Release,
} from '@/lib/releases';
import { ui } from './Guide';
import { PrimaryButton, StatusPill } from './Primitives';
import { Text } from './Typography';

async function clearDeliveredUpdateNotifications(installedCode: number) {
  if (Platform.OS === 'web') return;
  try {
    const presented = await Notifications.getPresentedNotificationsAsync();
    for (const item of presented) {
      const data = item.request.content.data ?? {};
      const relCode = Number(data.releaseCode);
      if (data.kind === 'app_update' && (!relCode || shouldClearUpdateState(installedCode, relCode))) {
        await Notifications.dismissNotificationAsync(item.request.identifier).catch(() => {});
      }
    }
  } catch {
    // Non-fatal if notifications are unavailable or disabled
  }
}

const IS_PLAY_STORE =
  Constants.expoConfig?.extra?.distribution === 'play_store' ||
  process.env.EXPO_PUBLIC_DISTRIBUTION === 'play_store';

let releaseWatchSeq = 0;

export function useAvailableAppUpdate() {
  const [release, setRelease] = useState<Release | null>(null);
  const [status, setStatus] = useState(
    IS_PLAY_STORE ? 'Updates are managed by Google Play.' : 'Checking for updates...',
  );
  const [checking, setChecking] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [checkedOnce, setCheckedOnce] = useState(false);

  const check = useCallback(async (isActive: () => boolean = () => true) => {
    if (IS_PLAY_STORE) {
      if (isActive()) {
        setRelease(null);
        setHasError(false);
        setCheckedOnce(true);
        setStatus('Updates are managed by Google Play.');
      }
      return;
    }
    if (Platform.OS !== 'android' || !isSupabaseConfigured) {
      if (isActive()) {
        setCheckedOnce(true);
        setHasError(false);
        setStatus('Android APK updates are checked on device.');
      }
      return;
    }
    if (isActive()) {
      setChecking(true);
      setHasError(false);
    }
    try {
      const db = getSupabaseClient();
      let q = await db
        .from('mv_releases')
        .select('code,version,minimum,notes,url,sha256,size_bytes,runtime_version')
        .eq('enabled', true)
        .order('code', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (q.error && /size_bytes|runtime_version/i.test(q.error.message || '')) {
        q = await db
          .from('mv_releases')
          .select('code,version,minimum,notes,url,sha256')
          .eq('enabled', true)
          .order('code', { ascending: false })
          .limit(1)
          .maybeSingle();
      }
      if (!isActive()) return;
      if (q.error) {
        // Keep any previously known pending update visible when offline
        setHasError(true);
        setStatus('Unable to reach update service. Tap Retry when online.');
        return;
      }
      const data = q.data as Release | null;
      const installed = Number(nativeBuildVersion);
      if (!data || shouldClearUpdateState(installed, data.code)) {
        setRelease(null);
        setHasError(false);
        setStatus("You're up to date");
        if (installed > 0) void clearDeliveredUpdateNotifications(installed);
        return;
      }
      if (!availableRelease(data, installed)) {
        setRelease(null);
        setHasError(true);
        setStatus('Update metadata could not be verified. Please try again later.');
        return;
      }
      setRelease(data);
      setHasError(false);
      setStatus('');
    } catch {
      if (isActive()) {
        setHasError(true);
        setStatus('Offline or update check timed out. Tap Retry when connected.');
      }
    } finally {
      if (isActive()) {
        setChecking(false);
        setCheckedOnce(true);
      }
    }
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android' || !isSupabaseConfigured) return;
    let active = true;
    const isActive = () => active;
    const timer = setTimeout(() => {
      if (active) void check(isActive);
    }, 0);
    const appSub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void check(isActive);
    });
    const db = getSupabaseClient();
    // Use a unique channel name per hook instance so Settings + AppUpdateScreen mounted together
    // never collide and throw "cannot add postgres_changes callbacks after subscribe()".
    const channelName = `mv-releases-watch-${++releaseWatchSeq}`;
    let ch: ReturnType<typeof db.channel> | null = null;
    try {
      ch = db
        .channel(channelName)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mv_releases' }, () => {
          void check(isActive);
        })
        .subscribe();
    } catch {
      ch = null;
    }
    return () => {
      active = false;
      clearTimeout(timer);
      appSub.remove();
      if (ch) void db.removeChannel(ch).catch(() => {});
    };
  }, [check]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      void check(() => active);
      return () => {
        active = false;
      };
    }, [check]),
  );

  return { release, status, checking, hasError, checkedOnce, check, setStatus };
}

export function UpdateCard({ compact = false }: { compact?: boolean }) {
  const { release, status, checking, hasError, checkedOnce, check, setStatus } = useAvailableAppUpdate();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const downloadRef = useRef<FS.DownloadResumable | null>(null);

  const installedCode = Number(nativeBuildVersion) || 0;
  const installedVersion = nativeApplicationVersion || VERSION;

  if (Platform.OS !== 'android' && compact) return null;
  if (compact && !release) return null;

  if (compact && release) {
    const required = isUpdateRequired(release, installedCode);
    const sizeText = formatBytes(release.size_bytes);
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push('/app-update' as import('expo-router').Href)}
        style={[ui.box, { borderColor: required ? COLORS.redText : COLORS.blue, borderWidth: 1 }]}
      >
        <View style={[ui.row, { justifyContent: 'space-between', alignItems: 'center' }]}>
          <View style={[ui.row, { gap: 8, flex: 1 }]}>
            <Download size={18} color={required ? COLORS.redText : COLORS.blue} />
            <View style={{ flex: 1 }}>
              <Text style={ui.title}>
                {required ? 'Update required' : 'Update available'} · {release.version}
              </Text>
              <Text style={ui.muted} numberOfLines={1}>
                {sizeText ? `${sizeText} · ` : ''}Tap to review and install
              </Text>
            </View>
          </View>
          <ChevronRight size={18} color={COLORS.slateText} />
        </View>
      </Pressable>
    );
  }

  async function startUpdate(r: Release) {
    if (busy || !FS.cacheDirectory) return;
    setBusy(true);
    setFailed(false);
    setProgress(0);
    const path = `${FS.cacheDirectory}mv-${r.code}.apk`;
    try {
      setStatus('Downloading update...');
      const task = FS.createDownloadResumable(r.url, path, {}, (p) => {
        if (p.totalBytesExpectedToWrite > 0) {
          const pct = Math.min(100, Math.floor((100 * p.totalBytesWritten) / p.totalBytesExpectedToWrite));
          setProgress(pct);
          setStatus(`Downloading... ${pct}%`);
        }
      });
      downloadRef.current = task;
      const file = await task.downloadAsync();
      downloadRef.current = null;
      if (!file || file.status !== 200) throw Error('Download failed');

      setProgress(100);
      setStatus('Verifying checksum...');
      const installer = NativeModules.MatchTools?.confirmUpdate;
      if (typeof installer !== 'function') {
        throw Error('In-app installer is unavailable on this build. Please install the latest signed APK directly.');
      }
      const uri = await FS.getContentUriAsync(path);
      await installer(path, r.sha256, r.code, uri);
      // Do NOT clear update state here — only clear after nativeBuildVersion >= r.code is observed!
      setStatus('Confirm installation in Android. Your session and saved data stay intact.');
    } catch (err) {
      downloadRef.current = null;
      await FS.deleteAsync(path, { idempotent: true }).catch(() => {});
      setFailed(true);
      setProgress(null);
      const detail = err instanceof Error && err.message ? err.message : '';
      setStatus(detail || 'Update could not be downloaded, verified, or opened. Tap Retry to try again.');
    } finally {
      setBusy(false);
    }
  }

  async function cancelDownload() {
    const task = downloadRef.current;
    downloadRef.current = null;
    if (task) {
      await task.cancelAsync().catch(() => {});
    }
    setBusy(false);
    setProgress(null);
    setFailed(true);
    setStatus('Download cancelled. Update remains available whenever you are ready.');
  }

  const required = release ? isUpdateRequired(release, installedCode) : false;
  const sizeText = formatBytes(release?.size_bytes);

  return (
    <View style={ui.box}>
      <View style={[ui.row, { justifyContent: 'space-between', alignItems: 'center' }]}>
        <Text style={ui.title}>
          {release ? `${required ? 'Update required' : 'Update available'} · ${release.version}` : 'App Updates'}
        </Text>
        <StatusPill
          label={
            release
              ? required
                ? 'Required'
                : 'Available'
              : checking || !checkedOnce
                ? 'Checking...'
                : hasError
                  ? 'Retry needed'
                  : "You're up to date"
          }
          tone={
            release
              ? required
                ? 'slate'
                : 'blue'
              : checking || !checkedOnce
                ? 'blue'
                : hasError
                  ? 'slate'
                  : 'green'
          }
        />
      </View>

      <Text style={ui.muted}>
        Installed: {installedVersion}
        {installedCode > 0 ? ` (build ${installedCode})` : ''}
      </Text>

      {release ? (
        <>
          <Text style={ui.muted}>
            Latest: {release.version} (build {release.code}){sizeText ? ` · ${sizeText}` : ''}
          </Text>
          <Text style={{ color: COLORS.navy, fontSize: 13.5, lineHeight: 20 }}>{release.notes}</Text>
          {progress !== null && (
            <View style={{ height: 6, borderRadius: 3, backgroundColor: COLORS.slate, overflow: 'hidden' }}>
              <View style={{ width: `${progress}%`, height: '100%', backgroundColor: COLORS.blue }} />
            </View>
          )}
          <PrimaryButton
            disabled={busy}
            title={busy ? (progress !== null && progress < 100 ? `Downloading ${progress}%...` : 'Verifying...') : failed ? 'Retry Update' : 'Update Now'}
            onPress={() => void startUpdate(release)}
          />
          {busy && progress !== null && progress < 100 && (
            <Pressable
              accessibilityRole="button"
              onPress={() => void cancelDownload()}
              style={{ alignItems: 'center', paddingVertical: 8 }}
            >
              <Text style={{ color: COLORS.redText, fontWeight: '600', fontSize: 13 }}>Cancel download</Text>
            </Pressable>
          )}
        </>
      ) : checking || !checkedOnce ? (
        <View style={[ui.row, { gap: 8, alignItems: 'center', paddingVertical: 4 }]}>
          <ActivityIndicator size="small" color={COLORS.blue} />
          <Text style={ui.muted}>Checking for updates...</Text>
        </View>
      ) : (
        <View style={[ui.row, { gap: 8, alignItems: 'center', paddingVertical: 4 }]}>
          <CheckCircle2 size={18} color={hasError ? COLORS.redText : COLORS.blue} />
          <Text style={[ui.muted, hasError ? { color: COLORS.redText } : undefined]}>
            {status || "You're up to date"}
          </Text>
        </View>
      )}

      {release && !!status && (
        <Text accessibilityLiveRegion="polite" style={ui.muted}>
          {status}
        </Text>
      )}

      {!busy && (
        <Pressable
          accessibilityRole="button"
          onPress={() => void check()}
          disabled={checking}
          style={{ alignItems: 'center', paddingVertical: 6 }}
        >
          <Text style={{ color: COLORS.blue, fontWeight: '600', fontSize: 13 }}>
            {checking ? 'Checking...' : hasError ? 'Retry check' : 'Check for updates'}
          </Text>
        </Pressable>
      )}
    </View>
  );
}
