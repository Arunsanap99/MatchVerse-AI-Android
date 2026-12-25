import { Text, TextInput } from '@/components/mv/Typography';
import { useState, useEffect, useCallback } from 'react';
import { View, Pressable, Alert } from 'react-native';
import { useLocalSearchParams, router } from 'expo-router';
import { useAuth } from '@/providers/AuthProvider';
import { getSupabaseClient } from '@/lib/supabase';
import { COLORS } from '@/constants/mockData';
import { PrimaryButton } from './Primitives';
const types = { support: 'Support', bug: 'Bug report', feedback: 'Feedback', fake_job: 'Report a job' };
const field = {
  backgroundColor: 'white',
  borderWidth: 1,
  borderColor: '#cbd5e1',
  borderRadius: 10,
  padding: 12,
  color: COLORS.navy,
};
type Ticket = {
  id: string;
  category: string;
  status: string;
  subject: string;
  body: string;
  support_replies: { id: string; body: string; created_at: string }[];
};
export default function SupportPanel() {
  const { user } = useAuth();
  const { jobId } = useLocalSearchParams<{ jobId?: string }>();
  const [category, choose] = useState(jobId ? 'fake_job' : 'support'),
    [subject, title] = useState(jobId ? 'Review this job listing' : ''),
    [body, edit] = useState(''),
    [ref, change] = useState(jobId || '');
  const [items, set] = useState<Ticket[]>([]),
    [busy, lock] = useState(false),
    [error, fail] = useState(''),
    [open, view] = useState<string>();
  const [key, reset] = useState(() => Date.now().toString(36) + Math.random().toString(36).slice(2));
  const load = useCallback(async () => {
    if (!user) return;
    const r = await getSupabaseClient()
      .from('support_tickets')
      .select('id,subject,body,status,category,support_replies(id,body,created_at)')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(50);
    if (r.error) {
      fail('Unable to refresh your requests. Check your connection.');
      return;
    }
    const tickets=(r.data||[]) as Ticket[];
    for(const row of tickets)row.support_replies.sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at));
    set(tickets);
    fail('');
  }, [user]);
  useEffect(() => {
    if (!user) return;
    const initial = setTimeout(() => void load(), 0);
    return () => clearTimeout(initial);
  }, [load, user]);
  useEffect(() => {
    if (!user) return;
    const db = getSupabaseClient();
    const ch = db
      .channel('support-' + user.id)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'support_tickets', filter: 'user_id=eq.' + user.id },
        () => void load(),
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'support_replies' },
        () => void load(),
      )
      .subscribe();
    return () => {
      void db.removeChannel(ch);
    };
  }, [load, user]);
  async function submit() {
    if (!user || busy) return;
    if (!subject.trim() || !body.trim()) return Alert.alert('Enter a subject and description');
    if (
      category === 'fake_job' &&
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(ref.trim())
    )
      return Alert.alert('Use Report this job from a job details page');
    lock(true);
    try {
      const r = await getSupabaseClient()
        .from('support_tickets')
        .insert({
          user_id: user.id,
          request_key: key,
          category,
          subject: subject.trim(),
          body: body.trim(),
          job_id: category === 'fake_job' ? ref.trim() : null,
        });
      if(r.error){
        if(r.error.code!=='23505')throw r.error;
        const {data,error}=await getSupabaseClient().from('support_tickets').select('category,subject,body,job_id').eq('user_id',user.id).eq('request_key',key).maybeSingle();
        if(error||!data)throw r.error;
        if(data.category!==category||data.subject!==subject.trim()||data.body!==body.trim()||data.job_id!==(category==='fake_job'?ref.trim():null)){
          reset(Date.now().toString(36)+Math.random().toString(36).slice(2));
          return Alert.alert('Earlier request already saved','Your changes have not been submitted. Review your request before sending again.');
        }
      }
      reset(Date.now().toString(36) + Math.random().toString(36).slice(2));
      edit('');
      title('');
      await load();
      Alert.alert('Request saved', 'Check My requests for replies.');
    } catch {
      Alert.alert('Unable to submit', 'Refresh your requests and retry.');
    } finally {
      lock(false);
    }
  }
  if (!user) return <PrimaryButton title="Sign in for support" onPress={() => router.push('/auth')} />;
  return (
    <View style={{ gap: 12 }}>
      <Text style={{ fontWeight: '700', fontSize: 17, color: COLORS.navy }}>Contact support</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {Object.entries(types).map(([k, v]) => (
          <Pressable
            key={k}
            style={[field, { backgroundColor: category === k ? COLORS.blue : 'white' }]}
            onPress={() => choose(k)}
          >
            <Text style={{ color: category === k ? 'white' : COLORS.navy }}>{v}</Text>
          </Pressable>
        ))}
      </View>
      {category === 'fake_job' && (
        <TextInput style={field} placeholder="Job ID from listing" value={ref} onChangeText={change} />
      )}
      <TextInput style={field} placeholder="Subject" maxLength={150} value={subject} onChangeText={title} />
      <TextInput
        multiline
        style={[field, { minHeight: 90 }]}
        placeholder="Describe the issue. Do not include passwords or codes."
        maxLength={4000}
        value={body}
        onChangeText={edit}
      />
      {error ? (
        <Text style={{ color: COLORS.redText }}>{error}</Text>
      ) : (
        <PrimaryButton title={busy ? 'Saving...' : 'Submit request'} onPress={submit} />
      )}
      <Pressable onPress={load}>
        <Text style={{ color: COLORS.blue, fontWeight: '700' }}>My requests | Refresh</Text>
      </Pressable>
      {items.map((t) => (
        <Pressable key={t.id} style={field} onPress={() => view(open === t.id ? undefined : t.id)}>
          <Text style={{ fontWeight: '600' }}>
            {t.subject} | {t.status}
          </Text>
          {open === t.id && (
            <>
              <Text>{t.body}</Text>
              {t.support_replies.map((r) => (
                <View key={r.id} style={{ marginTop: 12 }}>
                  <Text style={{ color: COLORS.blue }}>
                    Support | {new Date(r.created_at).toLocaleString()}
                  </Text>
                  <Text>{r.body}</Text>
                </View>
              ))}
            </>
          )}
        </Pressable>
      ))}
    </View>
  );
}
