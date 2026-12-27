import {localInterviewDate} from '@/lib/interviewTime';
import { LocalDate } from '@/components/mv/LocalDate';
import { TextInput, Text } from '@/components/mv/Typography';
import { ui, Mark } from '@/components/mv/Guide';
import { QuestionPanel } from '@/components/mv/QuestionPanel';
import { getSupabaseClient } from '@/lib/supabase';
import {
  Alert,
  ActivityIndicator,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { Calendar, Trash2 } from 'lucide-react-native';
import React, { useCallback, useEffect, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { BottomNav } from '@/components/mv/BottomNav';
import { StatusPill } from '@/components/mv/Primitives';
import { COLORS } from '@/constants/mockData';
import { listInterviews, type InterviewItem } from '@/lib/candidateData';
import { useAuth } from '@/providers/AuthProvider';

function Preparation({ item, uid, reload }: { item: InterviewItem; uid: string; reload: () => void }) {
  const [problem, report] = useState(''),
    [company, name] = useState(item.company_name),
    [role, title] = useState(item.role_title);
  const [draft, edit] = useState<string>();
  const [busy, lock] = useState(false);
  const [when, move] = useState('');
  const [link, setLink] = useState(item.meeting_url || '');
  const [expanded, expand] = useState(false);
  async function save(patch: Partial<InterviewItem>) {
    if (busy) return;
    lock(true);
    report('');
    try {
      const r = await getSupabaseClient()
        .from('interviews')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', item.id)
        .eq('user_id', uid)
        .select('id')
        .single();
      if (r.error) throw r.error;
      reload();
    } catch {
      report('Unable to save interview changes');
    } finally {
      lock(false);
    }
  }
  const tasks = [
    'Review role',
    'Research employer',
    'Prepare portfolio',
    'Practice key examples',
    'Check meeting setup',
  ];
  return (
    <View style={{ gap: 10 }}>
      <Pressable onPress={() => expand(!expanded)}>
        <Text style={styles.link}>
          {expanded ? 'Hide details' : 'Preparation & results'} ({item.preparation.length}/{tasks.length})
        </Text>
      </Pressable>
      {expanded && (
        <>
          {!!problem && <Text style={{ color: '#b91c1c' }}>{problem}</Text>}
          <QuestionPanel role={item.role_title} company={item.company_name} />
          {tasks.map((t) => (
            <Pressable
              key={t}
              disabled={busy}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: item.preparation.includes(t) }}
              onPress={() =>
                save({
                  preparation: item.preparation.includes(t)
                    ? item.preparation.filter((v) => v !== t)
                    : [...item.preparation, t],
                })
              }
            >
              <Text style={styles.meta}>
                {item.preparation.includes(t) ? '[x] ' : '[ ] '}
                {t}
              </Text>
            </Pressable>
          ))}
          {['scheduled', 'rescheduled'].includes(item.status) && (
            <>
              <Text style={styles.meta}>Company</Text>
              <TextInput style={ui.field} placeholder="Enter company name" value={company} onChangeText={name} />
              <Text style={styles.meta}>Role</Text>
              <TextInput style={ui.field} placeholder="Enter job title / role" value={role} onChangeText={title} />
              <Text style={styles.meta}>Reschedule (optional)</Text>
              <LocalDate value={when} set={move} />
              <TextInput
                placeholder="HTTPS meeting link"
                autoCapitalize="none"
                value={link}
                onChangeText={setLink}
              />
              <Pressable
                disabled={busy}
                onPress={() => {
                  if (!company.trim() || !role.trim()) return report('Enter company and role');
                  const date = localInterviewDate(when);
                  if (
                    when &&
                    (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(when) || !(date.getTime() > Date.now()))
                  )
                    return report('Enter a future date and time');
                  if (link && !/^https:\/\/[^\s/]+/i.test(link)) return report('Use an HTTPS meeting link');
                  void save({
                    company_name: company.trim(),
                    role_title: role.trim(),
                    meeting_url: link || null,
                    ...(when
                      ? {
                          status: 'rescheduled' as const,
                          scheduled_at: date.toISOString(),
                          reminder_sent: false,
                        }
                      : {}),
                  });
                }}
              >
                <Text style={styles.link}>Update meeting</Text>
              </Pressable>
            </>
          )}
          <Pressable
            disabled={busy}
            onPress={() =>
              Alert.alert('Delete this interview?', 'This permanently removes your schedule and notes.', [
                { text: 'Cancel' },
                {
                  text: 'Delete',
                  style: 'destructive',
                  onPress: async () => {
                    const result = await getSupabaseClient()
                      .from('interviews')
                      .delete()
                      .eq('id', item.id)
                      .eq('user_id', uid)
                      .select('id')
                      .single();
                    if (result.error) report('Unable to delete interview');
                    else reload();
                  },
                },
              ])
            }
          >
            <Text style={{ color: '#b91c1c' }}>Delete interview</Text>
          </Pressable>
          <TextInput
            multiline
            maxLength={2000}
            placeholder="Your notes on the outcome"
            value={draft ?? item.result_note ?? ''}
            onChangeText={edit}
          />
          <Pressable disabled={busy} onPress={() => save({ result_note: draft ?? item.result_note })}>
            <Text style={styles.link}>Save personal result notes</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}
export default function InterviewScheduleScreen() {
  const { user } = useAuth();
  const [day, pickDay] = useState('');
  const [days] = useState(() =>
    Array.from({ length: 14 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() + i);
      return d;
    }),
  );
  const [items, setItems] = useState<InterviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (refresh = false) => {
      if (!user) {
        setItems([]);
        setLoading(false);
        return;
      }
      if (refresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        setItems(await listInterviews(user.id));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load interviews.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [user],
  );

  useEffect(() => {
    const initial = setTimeout(() => void load(false), 0);
    return () => clearTimeout(initial);
  }, [load, user]);
  useEffect(() => {
    if (!user) return;
    const db = getSupabaseClient();
    const channel = db
      .channel('interviews-' + user.id)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'interviews', filter: 'user_id=eq.' + user.id },
        () => void load(true),
      )
      .subscribe();
    return () => {
      void db.removeChannel(channel);
    };
  }, [load, user]);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BackHeader
        right={
          <Pressable onPress={() => router.push('/interview-prep')}>
            <Text style={{ color: COLORS.blue }}>+ Add</Text>
          </Pressable>
        }
        title="Schedule & Interviews"
      />
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
      >
        <View style={ui.box}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 5 }}>
            {days.map((d) => {
              const key = d.toDateString(),
                chosen = key === day;
              return (
                <Pressable
                  key={key}
                  onPress={() => pickDay(chosen ? '' : key)}
                  style={{
                    alignItems: 'center',
                    paddingVertical: 9,
                    borderRadius: 21,
                    width: 43,
                    backgroundColor: chosen ? COLORS.blue : COLORS.canvas,
                  }}
                >
                  <Text style={{ fontSize: 11, color: chosen ? 'white' : COLORS.slateText }}>
                    {d.toLocaleDateString('en-US', { weekday: 'short' })}
                  </Text>
                  <Text style={{ fontSize: 15, fontWeight: '700', color: chosen ? 'white' : COLORS.navy }}>
                    {d.getDate()}
                  </Text>
                  {items.some((x) => new Date(x.scheduled_at).toDateString() === key) && (
                    <Text style={{ color: chosen ? 'white' : COLORS.blue }}>+</Text>
                  )}
                </Pressable>
              );
            })}
          </ScrollView>
          <Text style={ui.muted}>
            {day || 'All dates'} /{' '}
            {items.filter((iv) => !day || new Date(iv.scheduled_at).toDateString() === day).length} interviews
          </Text>
        </View>
        {error ? <Text style={styles.err}>{error}</Text> : null}
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={COLORS.blue} size="large" />
          </View>
        ) : items.length === 0 ? (
          <View style={styles.center}>
            <Calendar size={28} color={COLORS.slateText} />
            <Text style={styles.emptyTitle}>No interviews scheduled</Text>
            <Text style={styles.sub}>Upcoming interview rounds and reminders will appear here.</Text>
          </View>
        ) : (
          items
            .filter((iv) => !day || new Date(iv.scheduled_at).toDateString() === day)
            .map((iv) => (
              <View
                key={iv.id}
                style={[
                  styles.card,
                  iv.status === 'scheduled' && {
                    backgroundColor: COLORS.blueSoft,
                    borderColor: COLORS.blueBorder,
                  },
                ]}
              >
                <View style={styles.row}>
                  <Mark name={iv.company_name} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.title}>{iv.role_title}</Text>
                    <Text style={styles.sub}>
                      {iv.company_name}
                      {iv.round_name ? ` • ${iv.round_name}` : ''}
                    </Text>
                  </View>
                  <StatusPill
                    label={iv.status}
                    tone={iv.status === 'scheduled' ? 'blue' : iv.status === 'completed' ? 'green' : 'slate'}
                  />
                  {user && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Delete interview"
                      hitSlop={8}
                      onPress={() =>
                        Alert.alert(
                          'Delete interview?',
                          `Remove "${iv.role_title}" at ${iv.company_name} and your notes?`,
                          [
                            { text: 'Cancel', style: 'cancel' },
                            {
                              text: 'Delete',
                              style: 'destructive',
                              onPress: async () => {
                                const result = await getSupabaseClient()
                                  .from('interviews')
                                  .delete()
                                  .eq('id', iv.id)
                                  .eq('user_id', user.id)
                                  .select('id')
                                  .single();
                                if (result.error) Alert.alert('Error', 'Unable to delete interview.');
                                else void load(true);
                              },
                            },
                          ],
                        )
                      }
                      style={{ padding: 4 }}
                    >
                      <Trash2 size={16} color={COLORS.redText} />
                    </Pressable>
                  )}
                </View>
                <Text style={styles.meta}>{new Date(iv.scheduled_at).toLocaleString()}</Text>
                {iv.notes && <Text style={styles.sub}>{iv.notes}</Text>}
                {user &&
                  ['scheduled', 'rescheduled'].includes(iv.status) &&
                  (['completed', 'cancelled'] as const).map((status) => (
                    <Pressable
                      key={status}
                      onPress={() =>
                        Alert.alert('Mark interview ' + status + '?', undefined, [
                          { text: 'Back' },
                          {
                            text: 'Confirm',
                            onPress: async () => {
                              const { error } = await getSupabaseClient()
                                .from('interviews')
                                .update({ status })
                                .eq('id', iv.id)
                                .eq('user_id', user.id);
                              if (error) Alert.alert(error.message);
                              else void load(true);
                            },
                          },
                        ])
                      }
                    >
                      <Text style={styles.link}>Mark {status}</Text>
                    </Pressable>
                  ))}
                {user && <Preparation item={iv} uid={user.id} reload={() => void load(true)} />}
                {iv.meeting_url?.startsWith('https://') ? (
                  <Pressable onPress={() => void Linking.openURL(iv.meeting_url!)}>
                    <Text
                      style={{
                        textAlign: 'center',
                        padding: 10,
                        backgroundColor: COLORS.blue,
                        borderRadius: 6,
                        color: 'white',
                        fontWeight: '600',
                      }}
                    >
                      Join Meeting
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ))
        )}
      </ScrollView>
      <BottomNav active="applied" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  scroll: { padding: 16, gap: 12, paddingBottom: 28 },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    gap: 8,
    paddingHorizontal: 20,
  },
  emptyTitle: { fontSize: 15, fontWeight: '800', color: COLORS.navy },
  sub: { fontSize: 12.5, color: COLORS.slateText, textAlign: 'center' },
  err: { fontSize: 12.5, color: COLORS.redText },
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
    padding: 14,
    gap: 6,
  },
  row: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  title: { fontSize: 14.5, fontWeight: '700', color: COLORS.navy },
  meta: { fontSize: 12, color: COLORS.slateDark, fontWeight: '600' },
  link: { fontSize: 12.5, fontWeight: '700', color: COLORS.blue, marginTop: 2 },
});
