import { FeatureGate } from '@/providers/ConfigProvider';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { Text, TextInput } from '@/components/mv/Typography';
import { ui } from '@/components/mv/Guide';
import { BackHeader } from '@/components/mv/AppHeader';
import { useAuth } from '@/providers/AuthProvider';
import { getSupabaseClient } from '@/lib/supabase';
import { API_BASE_URL, apiClient } from '@/lib/api/client';
import { listApplications } from '@/lib/candidateData';
import { resolveApplyTarget } from '@/lib/directApply';
import { fetchPublishedJobs } from '@/lib/jobsData';
import { deviceMatches } from '@/lib/deviceMatches';
import { intent, paths, localReply, languages, type Topic } from '@/lib/matchy';

function makeTicketKey(uid: string): string {
  return `matchy-${uid.slice(0, 8)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

type TicketDraft = { category: string; subject: string; description: string; requestKey?: string };
type Turn = {
  question: string;
  reply: string;
  topic: Topic;
  source: string;
  action: string;
  followUps?: string[];
  ticketDraft?: TicketDraft | null;
};

export default function GuardedScreen() {
  return (
    <FeatureGate name="matchy">
      <Matchy />
    </FeatureGate>
  );
}
function Matchy() {
  const { user } = useAuth();
  return user ? <Chat key={user.id} uid={user.id} /> : null;
}
function Chat({ uid }: { uid: string }) {
  const [text, type] = useState(''),
    [turns, set] = useState<Turn[]>([]),
    [context, setContext] = useState<Record<string, unknown>>({}),
    [busy, lock] = useState(false),
    [cloud, opt] = useState(false),
    [lang, language] = useState(0),
    [ready, loaded] = useState(Platform.OS === 'web'),
    [rated, rate] = useState(false),
    [hint, show] = useState(''),
    [confirmingTicket, setConfirmingTicket] = useState(false),
    [submittedTicketKeys, setSubmittedTicketKeys] = useState<Record<number, boolean>>({});
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const key = 'matchy.' + uid;
  useEffect(() => {
    let active = true;
    if (Platform.OS !== 'web')
      void SecureStore.getItemAsync(key)
        .then((raw) => {
          if (active && raw) {
            const h = JSON.parse(raw);
            if (Array.isArray(h)) set(h);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (active) loaded(true);
        });
    void getSupabaseClient()
      .from('current_analysis')
      .select('parsed_data')
      .eq('user_id', uid)
      .maybeSingle()
      .then(({ data, error }) => {
        if (active && !error && !data?.parsed_data?.skills?.length)
          show('No analyzed skills found. I can help you upload a readable resume.');
      });
    return () => {
      active = false;
    };
  }, [uid, key]);

  async function confirmTicket(turnIndex: number, draft: TicketDraft) {
    if (confirmingTicket || submittedTicketKeys[turnIndex]) return;
    setConfirmingTicket(true);
    try {
      const requestKey = draft.requestKey || `matchy-${uid.slice(0, 8)}-${turnIndex}-${draft.subject.length}`;
      await apiClient.post('/api/v1/candidate/matchy/ticket', {
        requestKey,
        category: draft.category,
        subject: draft.subject,
        description: draft.description,
      });
      setSubmittedTicketKeys((prev) => ({ ...prev, [turnIndex]: true }));
      Alert.alert('Support ticket created', 'Check Help & Support for updates and replies.');
    } catch {
      Alert.alert('Unable to submit', 'Open Help & Support to submit your ticket directly.');
    } finally {
      setConfirmingTicket(false);
    }
  }

  async function send(question: string) {
    const q = question.trim();
    if (!q || busy || !ready) return;
    if (/@|https?:|\b\d{6}\b|(?:password|otp|token|secret)\s*[:=]|gsk_|AIza|\+?\d[\d ()-]{7,}\d/i.test(q)) {
      Alert.alert('Remove private information', 'Never send a password, OTP, link or contact details.');
      return;
    }
    type('');
    lock(true);
    rate(false);
    const prev = turns[turns.length - 1]?.topic;
    let topic = intent(q, prev),
      reply = '',
      source = 'Local guide',
      extra = '',
      action = '',
      followUps: string[] | undefined,
      ticketDraft: TicketDraft | null = null;
    try {
      if (API_BASE_URL) {
        try {
          const { data } = await apiClient.post(
            '/api/v1/candidate/matchy',
            {
              text: q,
              language: languages[lang],
              previous: prev,
              cloud,
              history: turns.slice(-4).map((t) => ({
                question: t.question.slice(0, 300),
                reply: t.reply.slice(0, 600),
              })),
              context: Object.keys(context).length ? context : undefined,
            },
            { timeout: 14000 },
          );
          if (Object.hasOwn(paths, data.topic) && typeof data.reply === 'string') {
            topic = data.topic;
            reply = data.reply;
            source = data.provider || 'Live data';
            if (typeof data.action === 'string' && data.action.startsWith('/')) action = data.action;
            if (Array.isArray(data.followUps)) followUps = data.followUps.slice(0, 4);
            if (data.context && typeof data.context === 'object') setContext(data.context);
            if (data.ticketDraft && typeof data.ticketDraft === 'object') {
              ticketDraft = {
                ...data.ticketDraft,
                requestKey: makeTicketKey(uid),
              };
            }
          }
        } catch {
          source = cloud ? 'AI unavailable · Local guide' : 'Local guide';
        }
      }
      if (!reply) {
        reply = localReply(topic, lang);
        if (topic === 'applications') {
          const rows = (await listApplications(uid)).filter((x) => x.status !== 'saved');
          extra = rows.length
            ? rows
                .slice(0, 3)
                .map((x) => (x.jobs?.title || 'Application') + ' · ' + x.status)
                .join('\n')
            : '0 applications';
        } else if (topic === 'matches') {
          const m = await deviceMatches(uid, undefined, 0);
          if (m.needsResume) {
            reply = localReply('resume', lang);
            action = '/upload-resume';
          } else {
            const top = m.items[0];
            extra = top
              ? [
                  top.job.title + ' · ' + top.match.score + '%',
                  ...top.match.reasons,
                  ...top.match.improvementTips,
                ].join('\n')
              : '0 matches';
            action = '/learning';
          }
        } else if (topic === 'jobs') {
          const search = q
            .replace(
              /\b(show|me|please|jobs?|hiring|find|openings?|for|in|mujhe|dikhao|chahiye|search|remote)\b/gi,
              ' ',
            )
            .replace(/[^a-z0-9+#. ]/gi, ' ')
            .trim();
          const remote = /remote|wfh/i.test(q);
          const results = await fetchPublishedJobs({ q: search, remote: remote ? true : undefined, limit: 3 });
          extra =
            results.total +
            ' openings\n' +
            results.items
              .map((j) => {
                const target = resolveApplyTarget(j);
                return j.title + ' · ' + j.companyName + ' [' + target.label + ']';
              })
              .join('\n');
          action = '/jobs?q=' + encodeURIComponent(search) + (remote ? '&category=Remote' : '');
        }
      }
    } catch {
      extra = 'Live data unavailable. Check your connection.';
    }
    const next: Turn[] = [
      ...turns,
      {
        question: q,
        reply: [reply, extra].filter(Boolean).join('\n\n'),
        topic,
        action,
        source,
        followUps,
        ticketDraft,
      },
    ].slice(-8);
    set(next);
    if (Platform.OS !== 'web')
      try {
        await SecureStore.setItemAsync(
          key,
          JSON.stringify(
            next.slice(-2).map(({ question: qt, reply: rp, topic: tp, source: sc, action: ac }) => ({
              question: qt,
              reply: rp,
              topic: tp,
              source: sc,
              action: ac,
            })),
          ),
        );
      } catch {
        show('Chat available for this session only.');
      }
    lock(false);
  }
  const last = turns[turns.length - 1];
  function vote(helpful: boolean) {
    Alert.alert(
      'Share feedback?',
      'Only the topic and rating are shared for review. Your message stays out of the feedback log.',
      [
        { text: 'Cancel' },
        {
          text: 'Share',
          onPress: async () => {
            const r = await getSupabaseClient()
              .from('matchy_feedback')
              .insert({ topic: last.topic, helpful });
            if (r.error) Alert.alert('Feedback unavailable');
            else rate(true);
          },
        },
      ],
    );
  }
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#F8FAFC' }}>
      <BackHeader title="Matchy AI" />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView
          ref={scroll}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 16, gap: 12 }}
          onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}
        >
          <View style={ui.box}>
            <Text style={ui.title}>How can I help?</Text>
            <View style={[ui.row, { flexWrap: 'wrap' }]}>
              {languages.map((l, i) => (
                <Pressable key={l} onPress={() => language(i)}>
                  <Text style={lang === i ? ui.link : ui.muted}>{l}</Text>
                </Pressable>
              ))}
            </View>
            {API_BASE_URL ? (
              <View style={ui.row}>
                <Text style={[ui.muted, { flex: 1 }]}>
                  Send my question and previous topic to the configured AI provider. Account records stay out
                  of the prompt.
                </Text>
                <Switch value={cloud} onValueChange={opt} />
              </View>
            ) : (
              <Text style={ui.muted}>Local guide · Cloud AI is unavailable</Text>
            )}
            <Text style={ui.muted}>
              Do not share passwords, OTPs or personal information. Last two turns saved privately on Android.
            </Text>
            {!!hint && <Text style={ui.muted}>{hint}</Text>}
            {['Explain my matches', 'Find remote jobs', 'Track applications', 'Resume upload'].map((x) => (
              <Pressable key={x} onPress={() => void send(x)}>
                <Text style={ui.link}>{x}</Text>
              </Pressable>
            ))}
          </View>
          {turns.map((t, i) => (
            <View key={i} style={ui.box}>
              <Text style={ui.title}>{t.question}</Text>
              <Text style={ui.muted}>{t.reply}</Text>
              <Text style={{ fontSize: 11, color: '#08776C' }}>{t.source}</Text>
              {t.ticketDraft && !submittedTicketKeys[i] && (
                <Pressable
                  disabled={confirmingTicket}
                  onPress={() => void confirmTicket(i, t.ticketDraft!)}
                >
                  <Text style={ui.link}>
                    {confirmingTicket ? 'Creating ticket...' : 'Confirm & create support ticket →'}
                  </Text>
                </Pressable>
              )}
              {submittedTicketKeys[i] && (
                <Text style={{ fontSize: 11, color: '#08776C' }}>Support ticket submitted</Text>
              )}
              <Pressable onPress={() => router.push((t.action || paths[t.topic]) as never)}>
                <Text style={ui.link}>
                  {t.action === '/learning'
                    ? 'View skill gaps'
                    : t.action === '/upload-resume'
                      ? 'Upload resume'
                      : 'Open ' + t.topic}{' '}
                  →
                </Text>
              </Pressable>
              {i === turns.length - 1 && !!t.followUps?.length && !busy && (
                <View style={{ gap: 6, marginTop: 4 }}>
                  {t.followUps.map((f) => (
                    <Pressable key={f} onPress={() => void send(f)}>
                      <Text style={ui.link}>{f}</Text>
                    </Pressable>
                  ))}
                </View>
              )}
            </View>
          ))}
          {busy && <ActivityIndicator />}
          {last && !busy && (
            <View style={[ui.row, { flexWrap: 'wrap' }]}>
              {!rated &&
                [true, false].map((v) => (
                  <Pressable key={String(v)} onPress={() => vote(v)}>
                    <Text style={ui.link}>{v ? 'Helpful' : 'Not helpful'}</Text>
                  </Pressable>
                ))}
              <Pressable onPress={() => router.push('/help?ticket=1')}>
                <Text style={ui.link}>Human support</Text>
              </Pressable>
              <Pressable
                onPress={() =>
                  Alert.alert('Clear chat?', undefined, [
                    { text: 'Cancel' },
                    {
                      text: 'Clear',
                      onPress: async () => {
                        try {
                          if (Platform.OS !== 'web') await SecureStore.deleteItemAsync(key);
                          set([]);
                          setContext({});
                          setSubmittedTicketKeys({});
                        } catch {
                          Alert.alert('Could not clear saved chat');
                        }
                      },
                    },
                  ])
                }
              >
                <Text style={ui.muted}>Clear</Text>
              </Pressable>
            </View>
          )}
        </ScrollView>
        <View style={[ui.row, { padding: 12 }]}>
          <TextInput
            value={text}
            onChangeText={type}
            style={[ui.field, { flex: 1 }]}
            maxLength={300}
            placeholder="Ask Matchy"
            onSubmitEditing={() => void send(text)}
          />
          <Pressable disabled={busy || !ready} onPress={() => void send(text)} style={{ padding: 10 }}>
            <Text style={ui.link}>Send</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
