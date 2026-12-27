import {PublishedCards} from '@/providers/ConfigProvider';
import {useAvailableAppUpdate} from '@/components/mv/UpdateCard';
import { Text } from '@/components/mv/Typography';
import { getSupabaseClient } from '@/lib/supabase';
import { router } from 'expo-router';
import { ChevronRight, Download, HelpCircle, Lock, Mail, Shield, User } from 'lucide-react-native';
import React, { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, View, Switch } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { PrimaryButton, StatusPill } from '@/components/mv/Primitives';
import { COLORS, VERSION } from '@/constants/mockData';
import { useAuth } from '@/providers/AuthProvider';

export default function AccountSettingsScreen() {
  const { signOut, profile, user } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const { release: availableUpdate } = useAvailableAppUpdate();

  const [prefs, update] = useState<Record<string, boolean>>();
  const [pending, busy] = useState(false);
  React.useEffect(() => {
    if (!user) return;
    let valid = true;
    void getSupabaseClient()
      .from('candidate_preferences')
      .select('job_alerts_enabled,interview_reminders_enabled,deadline_alerts')
      .eq('user_id', user.id)
      .maybeSingle()
      .then((r) => {
        if (valid && !r.error) update(r.data || {});
      });
    return () => {
      valid = false;
    };
  }, [user]);
  const displayName = profile?.full_name || 'Candidate';
  const displayEmail = profile?.email || user?.email || '';

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      const res = await signOut();
      if (res.error) {
        Alert.alert('Sign Out Failed', res.error);
        return;
      }
      router.replace('/auth');
    } catch {
      Alert.alert('Sign out incomplete','Check your connection and try again.');
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BackHeader title="Account & Settings" />

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <PublishedCards slot="plans" />
        <View style={styles.card}>
          <Text style={styles.groupTitle}>Account</Text>
          <Pressable
            style={styles.row}
            onPress={() => router.push('/edit-profile' as import('expo-router').Href)}
          >
            <User size={16} color={COLORS.slateDark} />
            <Text style={styles.rowLbl}>Personal Information</Text>
            <Text style={styles.rowVal}>{displayName}</Text>
            <ChevronRight size={15} color={COLORS.slateText} />
          </Pressable>
          <Pressable
            style={styles.row}
            onPress={() => router.push('/edit-profile' as import('expo-router').Href)}
          >
            <Mail size={16} color={COLORS.slateDark} />
            <Text style={styles.rowLbl}>Email & Phone</Text>
            <Text style={styles.rowVal} numberOfLines={1}>
              {displayEmail}
            </Text>
            <ChevronRight size={15} color={COLORS.slateText} />
          </Pressable>
          <Pressable style={styles.row} onPress={() => router.push('/security')}>
            <Shield size={16} color={COLORS.slateDark} />
            <Text style={styles.rowLbl}>Password & 2FA</Text>
            <StatusPill label="Security" tone="slate" />
            <ChevronRight size={15} color={COLORS.slateText} />
          </Pressable>
        </View>

        <View style={styles.card}>
          <Pressable style={styles.row} onPress={() => router.push('/job-alerts')}>
            <Text style={styles.groupTitle}>Notifications &amp; AI</Text>
            <ChevronRight size={17} />
          </Pressable>
          {Object.entries({
            job_alerts_enabled: 'Job Match Alerts',
            interview_reminders_enabled: 'Interview Reminders',
            deadline_alerts: 'Saved Job Deadlines',
          }).map(([k, label]) => (
            <View key={k} style={styles.row}>
              <Text style={styles.rowLbl}>{label}</Text>
              <Switch
                accessibilityLabel={label}
                trackColor={{ false: "#64748b", true: "#08776c" }}
                thumbColor="white"
                disabled={!prefs || pending}
                value={!!prefs && prefs[k] !== false}
                onValueChange={async (value) => {
                  if (!user) return;
                  busy(true);
                  try {
                    const result = await getSupabaseClient()
                      .from('candidate_preferences')
                      .upsert({ user_id: user.id, [k]: value }, { onConflict: 'user_id' });
                    if (result.error) throw result.error;
                    update({ ...prefs, [k]: value });
                  } catch {
                    Alert.alert('Could not save setting');
                  } finally {
                    busy(false);
                  }
                }}
              />
            </View>
          ))}
        </View>
        <View style={styles.card}>
          <Text style={styles.groupTitle}>Connected Accounts</Text>
          <View style={styles.row}>
            <Text style={styles.gIcon}>G</Text>
            <Text style={styles.rowLbl}>Google</Text>
            <StatusPill label={user?.identities?.some(i=>i.provider==='google')?'Connected':'Not linked'} tone="slate" />
          </View>
          <View style={styles.row}>
            <Text style={styles.inIcon}>in</Text>
            <Text style={styles.rowLbl}>LinkedIn</Text>
            <StatusPill label="Unavailable" tone="slate" />
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.groupTitle}>Privacy & Support</Text>
          <Pressable style={styles.row} onPress={() => router.push('/job-alerts')}>
            <Shield size={16} color={COLORS.slateDark} />
            <Text style={styles.rowLbl}>Alert Preferences</Text>
            <Text style={styles.rowVal}>Manage</Text>
            <ChevronRight size={15} color={COLORS.slateText} />
          </Pressable>
          <Pressable style={styles.row} onPress={() => router.push('/legal')}>
            <Lock size={16} color={COLORS.slateDark} />
            <Text style={styles.rowLbl}>Data & Resume Privacy</Text>
            <ChevronRight size={15} color={COLORS.slateText} />
          </Pressable>
          <Pressable style={styles.row} onPress={() => router.push('/help')}>
            <HelpCircle size={16} color={COLORS.slateDark} />
            <Text style={styles.rowLbl}>Help Center & FAQ</Text>
            <ChevronRight size={15} color={COLORS.slateText} />
          </Pressable>
        </View>

        <View style={styles.card}>
          <Text style={styles.groupTitle}>App Updates</Text>
          <Pressable
            accessibilityRole="button"
            style={[styles.row, { borderBottomWidth: 0 }]}
            onPress={() => router.push('/app-update' as import('expo-router').Href)}
          >
            <Download size={16} color={availableUpdate ? COLORS.blue : COLORS.slateDark} />
            <Text style={styles.rowLbl}>Check &amp; install updates</Text>
            <StatusPill
              label={availableUpdate ? `v${availableUpdate.version}` : 'Up to date'}
              tone={availableUpdate ? 'blue' : 'green'}
            />
            <ChevronRight size={15} color={COLORS.slateText} />
          </Pressable>
        </View>

        <PrimaryButton
          title={signingOut ? 'Signing Out...' : 'Sign Out'}
          variant="danger"
          onPress={handleSignOut}
        />
        <Text style={styles.version}>MatchVerse {VERSION}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  scroll: { padding: 16, gap: 12, paddingBottom: 32 },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 10,
    elevation: 1,
    shadowColor: '#0F172A',
    shadowOpacity: 0.045,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  groupTitle: { fontSize: 15, fontWeight: '700', color: COLORS.navy, marginBottom: 6 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate,
  },
  rowLbl: { flex: 1, fontSize: 14, fontWeight: '500', color: COLORS.navy },
  rowVal: { fontSize: 12, color: COLORS.slateText, maxWidth: 130 },
  gIcon: { fontSize: 15, fontWeight: '900', color: COLORS.blue, width: 18, textAlign: 'center' },
  inIcon: {
    fontSize: 10,
    fontWeight: '900',
    color: COLORS.white,
    backgroundColor: '#0A66C2',
    paddingHorizontal: 4,
    paddingVertical: 2,
    borderRadius: 3,
    overflow: 'hidden',
  },
  version: { textAlign: 'center', fontSize: 11.5, color: '#94A3B8', marginTop: 2 },
});
