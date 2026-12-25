import { useCallback, useState } from 'react';
import { ScrollView, View, Pressable, ActivityIndicator, Linking, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { BackHeader } from '@/components/mv/AppHeader';
import { Text } from '@/components/mv/Typography';
import { ui } from '@/components/mv/Guide';
import { Promotion } from '@/components/mv/Promotion';
import { useAuth } from '@/providers/AuthProvider';
import { getSupabaseClient } from '@/lib/supabase';
import { careerPlan } from '@/lib/deviceMatches';

export default function Learning() {
  const { user } = useAuth();
  const [plan, set] = useState<Awaited<ReturnType<typeof careerPlan>>>(),
    [done, mark] = useState<string[]>([]),
    [busy, lock] = useState(false),
    [error, fail] = useState('');
  useFocusEffect(
    useCallback(() => {
      let live = true;
      set(undefined);
      mark([]);
      fail('');
      if (user)
        void Promise.all([
          careerPlan(user.id),
          getSupabaseClient().from('learning_steps').select('step').eq('user_id', user.id),
        ])
          .then(([p, r]) => {
            if (!live) return;
            if (r.error) throw Error();
            set(p);
            mark(r.data.map((x) => x.step));
          })
          .catch(() => {
            if (live) fail('Could not load your roadmap. Check your connection and reopen this page.');
          });
      return () => {
        live = false;
      };
    }, [user]),
  );
  async function toggle(step: string) {
    if (!user || busy) return;
    lock(true);
    try {
      const db = getSupabaseClient().from('learning_steps');
      const on = done.includes(step);
      const r = await (on ? db.delete().eq('user_id', user.id).eq('step', step) : db.insert({ step }));
      if (r.error) throw Error();
      mark(on ? done.filter((x) => x !== step) : [...done, step]);
    } catch {
      Alert.alert('Progress not saved', 'Check your connection and retry.');
    } finally {
      lock(false);
    }
  }
  const link = (name: string, url: string) => (
    <Pressable onPress={() => void Linking.openURL(url).catch(() => Alert.alert('Browser unavailable'))}>
      <Text style={ui.link}>{name} ↗</Text>
    </Pressable>
  );
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#F8FAFC' }}>
      <BackHeader title="Learning roadmap" />
      <ScrollView contentContainerStyle={{ padding: 18, gap: 14 }}>
        {error ? (
          <Text>{error}</Text>
        ) : plan === undefined ? (
          <ActivityIndicator />
        ) : !plan ? (
          <Text style={ui.muted}>Analyze a resume to see your skill gaps.</Text>
        ) : (
          <>
            <View style={ui.box}>
              <Text style={ui.heading}>{plan.total} eligible openings</Text>
              <Text style={ui.muted}>
                {plan.low
                  ? 'Start with the most frequent gaps.'
                  : 'Build on skills from your strongest matches.'}{' '}
                Based on {plan.sample} {plan.total ? 'top eligible' : 'target'} listings. Missing means not
                found in your resume.
              </Text>
              <Text style={ui.muted}>
                Across the catalog, {plan.experience} listings exceeded your experience or seniority and{' '}
                {plan.education} more had education requirements not confirmed by your resume.
              </Text>
            </View>
            {!plan.skills.length && (
              <Text style={ui.muted}>
                No explicit missing skills found in this sample. Review job requirements and your preferences.
              </Text>
            )}
            {plan.skills.map(([skill, count]) => (
              <View key={skill} style={ui.box}>
                <Text style={ui.title}>
                  {skill} · {count} listings
                </Text>
                {[
                  'Study the fundamentals and complete a practice exercise',
                  'Build a small project using ' + skill + ' for ' + plan.role,
                  'Document the result and add verified evidence to your resume',
                ].map((label, i) => {
                  const key = skill + ':' + i;
                  const checked = done.includes(key);
                  return (
                    <Pressable
                      key={key}
                      disabled={busy}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked }}
                      onPress={() => void toggle(key)}
                      style={[ui.row, { minHeight: 40 }]}
                    >
                      <Text style={ui.link}>{checked ? '✓' : '○'}</Text>
                      <Text style={[ui.muted, { flex: 1 }]}>{label}</Text>
                    </Pressable>
                  );
                })}
                {link(
                  'Find training on Microsoft Learn',
                  'https://learn.microsoft.com/en-us/training/browse/?terms=' + encodeURIComponent(skill),
                )}
                {link(
                  'Check related credentials',
                  'https://learn.microsoft.com/en-us/credentials/browse/?terms=' + encodeURIComponent(skill),
                )}
              </View>
            ))}
            <Text style={ui.title}>Roles to explore</Text>
            {plan.roles.map((j) => (
              <Pressable key={j.id} onPress={() => router.push(('/job/' + j.id) as never)} style={ui.box}>
                <Text style={ui.link}>{j.title}</Text>
                <Text style={ui.muted}>{j.companyName} · Review requirements</Text>
              </Pressable>
            ))}
            <Text style={ui.muted}>
              Check course availability and fees on the provider site. Completing steps does not change your
              score.
            </Text>
          </>
        )}
        <Pressable style={ui.box} onPress={() => router.push('/upload-resume')}>
          <Text style={ui.link}>Update resume and recalculate →</Text>
        </Pressable>
        <Promotion slot="profile" />
      </ScrollView>
    </SafeAreaView>
  );
}
