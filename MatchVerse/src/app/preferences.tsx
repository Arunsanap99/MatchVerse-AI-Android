import { Text, TextInput } from '@/components/mv/Typography';
import { router } from 'expo-router';
import { Check, Plus } from 'lucide-react-native';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { PrimaryButton, StickyFooter, ToggleSwitch } from '@/components/mv/Primitives';
import { COLORS } from '@/constants/mockData';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import { useAuth } from '@/providers/AuthProvider';

interface Prefs {
  target_roles: string[];
  preferred_locations: string[];
  work_modes: string[];
  remote_only: boolean;
  employment_types: string[];
  job_alerts_enabled: boolean;
  interview_reminders_enabled: boolean;
}

const DEFAULT_PREFS: Prefs = {
  target_roles: [],
  preferred_locations: [],
  work_modes: ['Hybrid', 'Remote'],
  remote_only: false,
  employment_types: ['Full-Time'],
  job_alerts_enabled: true,
  interview_reminders_enabled: true,
};

const WORK_MODES = ['Hybrid', 'Remote', 'Onsite'];
const EMPLOYMENT_TYPES = ['Full-Time', 'Part-Time', 'Contract', 'Internship'];

export default function OnboardingPreferencesScreen() {
  const { user } = useAuth();
  const [salary, setSalary] = useState('');
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [newRole, setNewRole] = useState('');
  const [newLocation, setNewLocation] = useState('');

  useEffect(() => {
    let mounted = true;
    (async () => {
      if (!user || !isSupabaseConfigured) {
        if (mounted) setLoading(false);
        return;
      }
      try {
        const sb = getSupabaseClient();
        const { data, error } = await sb
          .from('candidate_preferences')
          .select('*')
          .eq('user_id', user.id)
          .maybeSingle();
        if (error) throw error;
        if (mounted && data) {
          setSalary(data.min_salary == null ? '' : String(data.min_salary));
          setPrefs({
            target_roles: Array.isArray(data.target_roles) ? data.target_roles : [],
            preferred_locations: Array.isArray(data.preferred_locations) ? data.preferred_locations : [],
            work_modes:
              Array.isArray(data.work_modes) && data.work_modes.length
                ? data.work_modes
                : data.remote_only
                  ? ['Remote']
                  : DEFAULT_PREFS.work_modes,
            remote_only: Boolean(data.remote_only),
            employment_types: Array.isArray(data.employment_types)
              ? data.employment_types
              : DEFAULT_PREFS.employment_types,
            job_alerts_enabled: data.job_alerts_enabled !== false,
            interview_reminders_enabled: data.interview_reminders_enabled !== false,
          });
        }
      } catch {
        // Keep defaults on error
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [user]);

  const toggleIn = (list: string[], item: string): string[] =>
    list.includes(item) ? list.filter((i) => i !== item) : [...list, item];

  const addRole = () => {
    const r = newRole.trim();
    if (r && !prefs.target_roles.includes(r)) {
      setPrefs((p) => ({ ...p, target_roles: [...p.target_roles, r] }));
    }
    setNewRole('');
  };

  const addLocation = () => {
    const l = newLocation.trim();
    if (l && !prefs.preferred_locations.includes(l)) {
      setPrefs((p) => ({ ...p, preferred_locations: [...p.preferred_locations, l] }));
    }
    setNewLocation('');
  };

  const save = async () => {
    if (!user || !isSupabaseConfigured) {
      router.push('/matches');
      return;
    }
    setSaving(true);
    try {
      const sb = getSupabaseClient();
      const { error } = await sb.from('candidate_preferences').upsert(
        {
          user_id: user.id,
          min_salary: salary ? Number(salary) : null,
          target_roles: prefs.target_roles,
          preferred_locations: prefs.preferred_locations,
          work_modes: prefs.work_modes,
          remote_only: prefs.work_modes.includes('Remote') && prefs.work_modes.length === 1,
          employment_types: prefs.employment_types,
          job_alerts_enabled: prefs.job_alerts_enabled,
          interview_reminders_enabled: prefs.interview_reminders_enabled,
        },
        { onConflict: 'user_id' },
      );
      if (error) throw error;
      Alert.alert('Saved', 'Your job preferences have been updated.');
      router.push('/matches');
    } catch (e) {
      Alert.alert('Error', e instanceof Error ? e.message : 'Failed to save preferences.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={[styles.safe, styles.center]} edges={['top']}>
        <BackHeader title="Set Job Preferences" />
        <ActivityIndicator color={COLORS.blue} size="large" />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BackHeader title="Set Job Preferences" right={<Text style={styles.step}>Step 3 of 3</Text>} />
      <View style={styles.progressBar}>
        <View style={styles.progressFill} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Text style={styles.heading}>What are your career targets?</Text>
        <Text style={styles.sub}>
          AI uses these preferences to prioritize and filter your best job matches.
        </Text>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Target Job Titles</Text>
          <View style={styles.wrap}>
            {prefs.target_roles.map((t) => (
              <Pressable
                key={t}
                style={styles.chipActive}
                onPress={() =>
                  setPrefs((p) => ({ ...p, target_roles: p.target_roles.filter((x) => x !== t) }))
                }
              >
                <Text style={styles.chipActiveText}>{t}</Text>
                <Check size={12} color={COLORS.blue} strokeWidth={2.5} />
              </Pressable>
            ))}
            <View style={styles.chipAddInput}>
              <TextInput
                style={styles.chipInput}
                value={newRole}
                onChangeText={setNewRole}
                placeholder="Add role..."
                placeholderTextColor="#94A3B8"
                onSubmitEditing={addRole}
                returnKeyType="done"
              />
              <Pressable onPress={addRole} hitSlop={8}>
                <Plus size={12} color={COLORS.slateDark} />
              </Pressable>
            </View>
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Work Mode</Text>
          <View style={styles.wrap}>
            {WORK_MODES.map((m) => {
              const active = prefs.work_modes.includes(m);
              return (
                <Pressable
                  key={m}
                  onPress={() => setPrefs((p) => ({ ...p, work_modes: toggleIn(p.work_modes, m) }))}
                  style={[styles.modePill, active && styles.modePillActive]}
                >
                  <Text style={[styles.modeText, active && styles.modeTextActive]}>{m}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Desired Compensation</Text>
          <TextInput
            style={{
              borderColor: COLORS.slateBorder,
              borderWidth: 1,
              borderRadius: 8,
              padding: 12,
              color: COLORS.navy,
            }}
            keyboardType="number-pad"
            value={salary}
            onChangeText={(v) => setSalary(v.replace(/[^0-9]/g, '').slice(0, 10))}
            placeholder="Minimum annual salary (INR)"
          />
          <View style={{ height: 6, borderRadius: 4, backgroundColor: COLORS.slate }}>
            <View
              style={{
                height: 6,
                width: (Math.min(Number(salary) / 30000, 100) + '%') as `${number}%`,
                backgroundColor: COLORS.blue,
              }}
            />
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            {[0, 300000, 600000, 1200000, 3000000].map((v) => (
              <Pressable key={v} onPress={() => setSalary(v ? String(v) : '')}>
                <Text style={{ color: COLORS.blue, fontSize: 13 }}>{v ? v / 100000 + 'L' : 'Any'}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Employment Type</Text>
          <View style={styles.wrap}>
            {EMPLOYMENT_TYPES.map((t) => {
              const active = prefs.employment_types.includes(t);
              return (
                <Pressable
                  key={t}
                  onPress={() =>
                    setPrefs((p) => ({ ...p, employment_types: toggleIn(p.employment_types, t) }))
                  }
                  style={[active ? styles.chipActive : styles.chipIdle]}
                >
                  <Text style={active ? styles.chipActiveText : styles.chipIdleText}>{t}</Text>
                  {active && <Check size={12} color={COLORS.blue} strokeWidth={2.5} />}
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Target Locations</Text>
          <View style={styles.wrap}>
            {prefs.preferred_locations.map((loc) => (
              <Pressable
                key={loc}
                style={styles.chipActive}
                onPress={() =>
                  setPrefs((p) => ({
                    ...p,
                    preferred_locations: p.preferred_locations.filter((x) => x !== loc),
                  }))
                }
              >
                <Text style={styles.chipActiveText}>{loc}</Text>
                <Check size={12} color={COLORS.blue} strokeWidth={2.5} />
              </Pressable>
            ))}
            <View style={styles.chipAddInput}>
              <TextInput
                style={styles.chipInput}
                value={newLocation}
                onChangeText={setNewLocation}
                placeholder="Add location..."
                placeholderTextColor="#94A3B8"
                onSubmitEditing={addLocation}
                returnKeyType="done"
              />
              <Pressable onPress={addLocation} hitSlop={8}>
                <Plus size={12} color={COLORS.slateDark} />
              </Pressable>
            </View>
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Notifications</Text>
          <View style={styles.switchRow}>
            <Text style={styles.switchLbl}>Job alerts for matching roles</Text>
            <ToggleSwitch
              value={prefs.job_alerts_enabled}
              onValueChange={(v) => setPrefs((p) => ({ ...p, job_alerts_enabled: v }))}
            />
          </View>
          <View style={styles.switchRow}>
            <Text style={styles.switchLbl}>Interview reminders</Text>
            <ToggleSwitch
              value={prefs.interview_reminders_enabled}
              onValueChange={(v) => setPrefs((p) => ({ ...p, interview_reminders_enabled: v }))}
            />
          </View>
        </View>
      </ScrollView>

      <StickyFooter>
        <PrimaryButton title={saving ? 'Saving...' : 'Save & View Matches'} onPress={() => void save()} />
      </StickyFooter>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.white },
  center: { justifyContent: 'center', alignItems: 'center' },
  step: { fontSize: 11.5, fontWeight: '700', color: COLORS.slateText },
  progressBar: { height: 3, backgroundColor: COLORS.slate },
  progressFill: { height: '100%', width: '100%', backgroundColor: COLORS.blue },
  scroll: { padding: 18, paddingBottom: 24, gap: 12 },
  heading: { fontSize: 20, fontWeight: '700', color: COLORS.navy },
  sub: { fontSize: 12.5, color: COLORS.slateText, marginTop: -6, marginBottom: 4 },
  card: {
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    borderRadius: 10,
    elevation: 1,
    shadowColor: '#0F172A',
    shadowOpacity: 0.045,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    padding: 14,
    backgroundColor: COLORS.white,
    gap: 10,
  },
  cardTitle: { fontSize: 13.5, fontWeight: '700', color: COLORS.navy },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chipActive: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: COLORS.blueSoft,
    borderWidth: 1,
    borderColor: COLORS.blueBorder,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  chipActiveText: { fontSize: 12, fontWeight: '600', color: COLORS.blue },
  chipIdle: {
    backgroundColor: COLORS.slate,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  chipIdleText: { fontSize: 12, fontWeight: '600', color: COLORS.slateDark },
  chipAddInput: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    borderStyle: 'dashed',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    minWidth: 120,
  },
  chipInput: { fontSize: 12, color: COLORS.navy, paddingVertical: 2, minWidth: 80 },
  modePill: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: COLORS.slate,
  },
  modePillActive: { backgroundColor: COLORS.blue },
  modeText: { fontSize: 12.5, fontWeight: '700', color: COLORS.slateDark },
  modeTextActive: { color: COLORS.white },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  switchLbl: { fontSize: 12.5, color: COLORS.slateDark, fontWeight: '600' },
});
