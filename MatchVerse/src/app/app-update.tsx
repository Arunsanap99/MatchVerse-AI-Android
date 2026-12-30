import React from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { PrimaryButton, StatusPill } from '@/components/mv/Primitives';
import { Text } from '@/components/mv/Typography';
import { UpdateCard } from '@/components/mv/UpdateCard';
import { COLORS } from '@/constants/mockData';
import { shortUpdateRef } from '@/lib/otaPolicy';
import { useOtaUpdates } from '@/providers/OtaUpdateProvider';

function OtaStatusCard() {
  const ota = useOtaUpdates();

  const pillLabel =
    ota.status === 'ready'
      ? 'Ready'
      : ota.status === 'downloading'
        ? 'Downloading'
        : ota.status === 'checking'
          ? 'Checking'
          : ota.status === 'up-to-date'
            ? 'Up to date'
            : ota.status === 'error'
              ? 'Retry later'
              : ota.isEmergencyLaunch
                ? 'Fallback'
                : 'Built-in';

  const pillTone =
    ota.status === 'ready' || ota.status === 'downloading' || ota.status === 'checking'
      ? 'blue'
      : ota.status === 'up-to-date'
        ? 'green'
        : 'slate';

  return (
    <View style={styles.note}>
      <View style={styles.rowBetween}>
        <Text style={styles.noteTitle}>Instant Live Updates (OTA)</Text>
        <StatusPill label={pillLabel} tone={pillTone} />
      </View>

      {ota.enabled ? (
        <>
          <Text style={styles.meta}>
            Channel: {ota.channel || 'production'} · Runtime: {shortUpdateRef(ota.runtimeVersion, 12)}
          </Text>
          <Text style={styles.meta}>
            Active bundle: {ota.isEmbeddedLaunch ? 'Built-in APK bundle' : `OTA ${shortUpdateRef(ota.currentUpdateId, 10)}`}
          </Text>
          {ota.lastCheckedAt && (
            <Text style={styles.meta}>
              Last checked: {new Date(ota.lastCheckedAt).toLocaleString()}
            </Text>
          )}
          {ota.isEmergencyLaunch && (
            <Text style={styles.warn}>
              MatchVerse started in safe fallback mode to protect startup stability.
            </Text>
          )}
          {ota.status === 'ready' ? (
            <>
              <Text style={styles.noteBody}>
                A compatible update has been downloaded and verified. Restart to apply it now — your login session and saved data stay intact.
              </Text>
              <PrimaryButton title="Restart to Apply Update" onPress={() => void ota.applyUpdateNow()} />
            </>
          ) : (
            <Text style={styles.noteBody}>
              Checks run automatically in the background on launch and resume. Updates apply safely on restart without interrupting active sessions.
            </Text>
          )}
          {!!ota.errorMessage && <Text style={styles.meta}>{ota.errorMessage}</Text>}
          {ota.status !== 'checking' && ota.status !== 'downloading' && (
            <Pressable
              accessibilityRole="button"
              onPress={() => void ota.checkNow({ force: true })}
              style={styles.checkBtn}
            >
              <Text style={styles.checkBtnText}>Check for live updates</Text>
            </Pressable>
          )}
        </>
      ) : (
        <Text style={styles.noteBody}>
          Automatic live updates are enabled on production Android builds and apply safely without logging you out.
        </Text>
      )}
    </View>
  );
}

class UpdateScreenBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <View style={styles.note}>
          <Text style={styles.noteTitle}>Unable to display update details</Text>
          <Text style={styles.noteBody}>Tap Retry to reload the update checker without restarting the app.</Text>
          <PrimaryButton title="Retry" onPress={() => this.setState({ hasError: false })} />
        </View>
      );
    }
    return this.props.children;
  }
}

export default function AppUpdateScreen() {
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BackHeader title="App Updates" />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <UpdateScreenBoundary>
          <UpdateCard />
          <OtaStatusCard />
        </UpdateScreenBoundary>
        <View style={styles.note}>
          <Text style={styles.noteTitle}>Safe &amp; Verified Updates</Text>
          <Text style={styles.noteBody}>
            Every MatchVerse APK is cryptographically verified via SHA-256 checksum before Android prompts you to install.
            If push notifications are disabled, you can always check here in Settings.
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  scroll: { padding: 16, gap: 14, paddingBottom: 32 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  note: {
    backgroundColor: COLORS.white,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    padding: 14,
    gap: 6,
  },
  noteTitle: { fontSize: 14, fontWeight: '700', color: COLORS.navy, flexShrink: 1 },
  noteBody: { fontSize: 13, lineHeight: 19, color: COLORS.slateText },
  meta: { fontSize: 12, lineHeight: 17, color: COLORS.slateText },
  warn: { fontSize: 12.5, lineHeight: 18, color: COLORS.redText, fontWeight: '600' },
  checkBtn: { alignItems: 'center', paddingVertical: 6 },
  checkBtnText: { color: COLORS.blue, fontWeight: '600', fontSize: 13 },
});
