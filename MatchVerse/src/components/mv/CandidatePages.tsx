import {localInterviewDate} from '@/lib/interviewTime';
import { Promotion } from './Promotion';
import { LocalDate } from './LocalDate';
import { Text, TextInput } from '@/components/mv/Typography';
import { Choices, Role, Tags, Meter, Timeline, ui } from './Guide';
import { BottomNav } from './BottomNav';
import { Avatar } from './Avatar';
import { listInterviews } from '@/lib/candidateData';
import { QuestionPanel } from '@/components/mv/QuestionPanel';
import React, { useState, useEffect } from 'react';
import { View, ScrollView, Pressable, Linking, Switch, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { BackHeader } from '@/components/mv/AppHeader';
import { PrimaryButton } from '@/components/mv/Primitives';
import { COLORS } from '@/constants/mockData';
import { useAuth } from '@/providers/AuthProvider';
import { getSupabaseClient } from '@/lib/supabase';
import { resolveApplyTarget } from '@/lib/directApply';
import { verifiedJobUrl,resolveApplication, fetchPublishedJobById, fetchPublishedJobs } from '@/lib/jobsData';
import { fetchCompanyById } from '@/lib/candidateScreens';
import { listApplications, upsertApplication, type ApplicationStatus } from '@/lib/candidateData';
import { registerExpoPushToken } from '@/lib/notifications';
const go = (path: string) => router.push(path as Href);
const card = ui.box;
const text = (s: string) => <Text style={{ color: '#334155', fontSize: 13, lineHeight: 20 }}>{s}</Text>;
const title = (s: string) => <Text style={{ fontSize: 16, fontWeight: '700', color: '#0f172a' }}>{s}</Text>;
const btn = (s: string, a: () => unknown) => (
  <PrimaryButton
    title={s}
    onPress={() => {
      Promise.resolve()
        .then(a)
        .catch((e) => Alert.alert('Unable to complete', e.message));
    }}
  />
);
function Page({
  name,
  children,
  footer,
  tab,
  right,
}: {
  name: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  tab?: 'neutral' | 'matches';
  right?: React.ReactNode;
}) {
  return (
    <SafeAreaView
      edges={tab ? ['top'] : ['top', 'bottom']}
      style={{ flex: 1, backgroundColor: COLORS.canvas }}
    >
      <BackHeader title={name} right={right} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 30 }}
      >
        {children}
      </ScrollView>
      {footer && <View style={ui.footer}>{footer}</View>}
      {tab && <BottomNav active={tab} />}
    </SafeAreaView>
  );
}
function check(r: { error: { message: string } | null }) {
  if (r.error) throw Error(r.error.message);
}
function useRecord<T>(load: (uid: string, id: string) => Promise<T>) {
  const { user } = useAuth(),
    { id } = useLocalSearchParams<{ id: string }>();
  const [state, set] = useState<{ value?: T; error?: string }>({});
  const loader = React.useRef(load);
  useEffect(() => {
    loader.current = load;
  }, [load]);
  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (live) set({});
    });
    if (user)
      loader
        .current(user.id, id)
        .then((value) => {
          if (live) set({ value });
        })
        .catch((e) => {
          if (live) set({ error: e.message });
        });
    return () => {
      live = false;
    };
  }, [id, user]);
  return {
    value: state.value,
    status: text(
      state.error ||
        (!user ? 'Sign in to continue' : state.value === undefined ? 'Loading...' : 'No record available'),
    ),
    uid: user?.id || '',
    id,
  };
}
export function Editor({ mode }: { mode: 'profile' | 'skills' | 'history' | 'alerts' }) {
  const { profile, refreshProfile } = useAuth();
  const alerts = mode === 'alerts';
  const { value, status, uid } = useRecord(async (uid) => {
    const r = await getSupabaseClient()
      .from(alerts ? 'candidate_preferences' : 'candidate_profiles')
      .select('*')
      .eq('user_id', uid)
      .maybeSingle();
    check(r);
    return r.data || {};
  });
  const [form, set] = useState<Record<string, string>>({});
  const field = (key: string, name: string, initial: unknown, multi = false, placeholder?: string) => {
    const v = Array.isArray(initial)
      ? initial
          .map((x) => (typeof x === 'string' ? x : Object.values(x).join(' - ')))
          .join(multi ? '\n' : ', ')
      : String(initial ?? '');
    return (
      <View style={{ gap: 6 }}>
        {text(name)}
        <TextInput
          accessibilityLabel={name}
          multiline={multi}
          placeholder={placeholder ?? `Enter ${name.toLowerCase()}`}
          placeholderTextColor="#94A3B8"
          style={[card, { padding: 11, minHeight: multi ? 95 : 46, color: '#0f172a' }]}
          value={form[key] ?? v}
          onChangeText={(t) => set({ ...form, [key]: t })}
        />
      </View>
    );
  };
  const [skill, add] = useState('');
  const skills: string[] = (form.skills ?? (value?.skills || []).join(','))
    .split(',')
    .map((x: string) => x.trim())
    .filter(Boolean);
  const toggle = (key: string, name: string) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      {text(name)}
      <Switch
        trackColor={{ false: "#64748b", true: "#08776c" }}
        thumbColor="white"
        value={
          (form[key] ??
            String(
              key.startsWith('email_') || ['latest_hiring', 'follow_up_alerts'].includes(key)
                ? value[key] === true
                : value[key] !== false,
            )) === 'true'
        }
        onValueChange={(t) => set({ ...form, [key]: String(t) })}
      />
    </View>
  );
  async function save() {
    const db = getSupabaseClient(),
      patch: Record<string, unknown> = { user_id: uid, updated_at: new Date().toISOString() },
      base: Record<string, string> = {};
    for (const [k, v] of Object.entries(form)) {
      if (['full_name', 'phone', 'headline', 'location'].includes(k)) base[k] = v.trim();
      if (k === 'full_name' || k === 'phone') continue;
      if (k === 'skills' || k === 'experience' || k === 'education')
        patch[k] = [
          ...new Set(
            v
              .split(k === 'skills' ? ',' : '\n')
              .map((x) => x.trim())
              .filter(Boolean),
          ),
        ];
      else if (k === 'experience_years' || k === 'minimum_score') {
        if (!Number.isFinite(+v) || +v < 0 || +v > 100) throw Error('Enter a number from 0 to 100');
        patch[k] = +v;
      } else if (
        ['latest_hiring', 'announcements'].includes(k) ||
        k.endsWith('_enabled') ||
        k.endsWith('_alerts') ||
        k.startsWith('email_')
      )
        patch[k] = v === 'true';
      else patch[k] = v.trim();
    }
    if (Object.keys(base).length)
      check(await db.from('profiles').update(base).eq('id', uid).select('id').single());
    check(
      await db
        .from(alerts ? 'candidate_preferences' : 'candidate_profiles')
        .upsert(patch, { onConflict: 'user_id' }),
    );
    await refreshProfile();
    router.back();
  }
  return (
    <Page
      footer={
        value &&
        btn(
          {
            profile: 'Save Changes',
            history: 'Save & Update Profile',
            skills: 'Save Skill Profile',
            alerts: 'Save Job Alerts',
          }[mode],
          save,
        )
      }
      name={
        {
          profile: 'Edit Profile',
          skills: 'Manage Skills',
          history: 'Experience & Education',
          alerts: 'Job Alerts',
        }[mode]
      }
    >
      {!value ? (
        status
      ) : (
        <>
          {mode === 'profile' ? (
            <>
              <View style={{ alignItems: 'center', gap: 6 }}>
                <Avatar size={72} />
                <Text style={ui.title}>{profile?.full_name}</Text>
              </View>
              <View style={card}>
                {title('Basic Information')}
                {field('full_name', 'Full Name', profile?.full_name, false, 'e.g. Arun Sanap')}
                {field('headline', 'Professional Headline', value.headline ?? profile?.headline, false, 'e.g. Software Engineer · React & Node.js')}
                {field('location', 'Location', value.location ?? profile?.location, false, 'e.g. Bengaluru, India')}
              </View>
              <View style={card}>
                {title('Contact Details')}
                {text('Email Address')}
                <Text selectable style={ui.field}>
                  {profile?.email}
                </Text>
                {field('phone', 'Phone Number', profile?.phone, false, 'e.g. +91 98765 43210')}
              </View>
              <View style={card}>
                {title('About / Bio')}
                {field('summary', 'Professional summary', value.summary, true, 'Write a short summary of your skills, projects, and target roles...')}
              </View>
            </>
          ) : mode === 'skills' ? (
            <>
              <Text style={ui.heading}>Skills &amp; Expertise</Text>
              <Text style={ui.muted}>Keep your resume skills current to refine your matches.</Text>
              <View style={ui.row}>
                <TextInput
                  style={[ui.field, { flex: 1 }]}
                  placeholder="e.g. React, Python, Java"
                  value={skill}
                  onChangeText={add}
                />
                <Pressable
                  onPress={() => {
                    if (skill.trim()) {
                      set({ ...form, skills: [...new Set([...skills, skill.trim()])].join(',') });
                      add('');
                    }
                  }}
                >
                  <Text style={ui.link}>+ Add</Text>
                </Pressable>
              </View>
              <View style={card}>
                {title('Core Skills')}
                <Text style={ui.muted}>Tap a skill to remove it.</Text>
                <View style={ui.wrap}>
                  {skills.map((x, i) => (
                    <Pressable
                      key={x + i}
                      onPress={() => set({ ...form, skills: skills.filter((_, j) => j !== i).join(',') })}
                    >
                      <Tags green items={[x + '  x']} />
                    </Pressable>
                  ))}
                </View>
              </View>
              <View style={card}>
                {title('More skills')}
                <View style={ui.wrap}>
                  {[
                    'Communication',
                    'Python',
                    'SQL',
                    'Figma',
                    'React',
                    'Project Management',
                    'Data Analysis',
                    'Prototyping',
                  ]
                    .filter((x) => !skills.some((a) => a.toLowerCase() === x.toLowerCase()))
                    .map((x) => (
                      <Pressable key={x} onPress={() => set({ ...form, skills: [...skills, x].join(',') })}>
                        <Tags items={['+ ' + x]} />
                      </Pressable>
                    ))}
                </View>
              </View>
            </>
          ) : mode === 'history' ? (
            <>
              <Text style={ui.heading}>Experience &amp; Education</Text>
              <Text style={ui.muted}>Keep your work history up to date for more accurate matches.</Text>
              <View style={card}>
                {title('Work Experience')}
                {field('experience_years', 'Years of experience', value.experience_years ?? 0, false, '0')}
                {field('experience', 'Company, role and dates per line', value.experience, true, 'e.g. Acme Labs - SDE Intern - 2025 to 2026')}
              </View>
              <View style={card}>
                {title('Education')}
                {field('education', 'Degree, institute and graduation year per line', value.education, true, 'e.g. B.Tech CS, Pune University, 2026')}
              </View>
            </>
          ) : (
            <>
              <Text style={ui.heading}>Job Alerts &amp; Notifications</Text>
              <View style={card}>
                {title(value.target_roles?.join(' / ') || 'My job preferences')}
                <Tags items={[...(value.preferred_locations || []), ...(value.work_modes || [])]} />
                <Pressable onPress={() => go('/preferences')}>
                  <Text style={ui.link}>Edit job preferences</Text>
                </Pressable>
              </View>
              <View style={card}>
                {title('Alert Delivery Preferences')}
                {toggle('job_alerts_enabled', 'Job match alerts')}
                {toggle('latest_hiring', 'Latest hiring digest')}
                {toggle('follow_up_alerts', 'Application follow-up reminders')}
                {toggle('announcements', 'Admin announcements')}
                {toggle('interview_reminders_enabled', 'Interview reminders')}
                {toggle('deadline_alerts', 'Saved job deadlines')}
                {toggle('application_alerts', 'Verified application updates')}
              </View>
              <View style={card}>
                {title('Email preferences')}
                {text('Delivery requires a verified mail service.')}
                {toggle('email_support', 'Support requests and replies')}
                {toggle('email_jobs', 'Job matches')}
                {toggle('email_interviews', 'Interview reminders')}
                {field('minimum_score', 'Minimum match score', value.minimum_score ?? 65, false, 'e.g. 65')}
                {btn('Enable device notifications', async () => {
                  try {
                    const token = await registerExpoPushToken(uid);
                    Alert.alert(token ? 'Registered' : 'No notification token returned');
                  } catch (err) {
                    Alert.alert(
                      'Notifications unavailable',
                      err instanceof Error ? err.message : 'Check device settings.',
                    );
                  }
                })}
              </View>
            </>
          )}
        </>
      )}
    </Page>
  );
}

export function Company() {
  const [section, pick] = useState(0);
  const { value, status } = useRecord(async (_, id) => {
    const [company, jobs] = await Promise.all([
      fetchCompanyById(id),
      fetchPublishedJobs({ companyId: id, limit: 50 }),
    ]);
    return company ? { company, jobs } : null;
  });
  return (
    <Page
      name="Company Profile"
      footer={
        value &&
        btn(section === 1 ? 'About ' + value.company.name : 'View ' + value.jobs.total + ' Open Roles', () =>
          pick(section === 1 ? 0 : 1),
        )
      }
    >
      {value ? (
        <>
          <View style={card}>
            <Role
              name={value.company.name}
              company={value.company.industry || 'Company'}
              sub={value.company.location}
            />
            {value.company.website?.startsWith('https://') && (
              <Pressable onPress={() => void Linking.openURL(value.company.website!)}>
                <Text style={ui.link}>Official Company Website ↗</Text>
              </Pressable>
            )}
            {value.company.careers_url?.startsWith('https://') && (
              <Pressable onPress={() => void Linking.openURL(value.company.careers_url!)}>
                <Text style={ui.link}>Company Careers Page ↗</Text>
              </Pressable>
            )}
          </View>
          <Choices
            labels={['About', 'Open Roles (' + value.jobs.total + ')', 'Culture & Perks', 'Skills']}
            index={section}
            onChange={pick}
          />
          {section === 0 && (
            <>
              <View style={card}>
                {title('About ' + value.company.name)}
                {text(
                  [value.company.industry, value.company.location].filter(Boolean).join(' - ') ||
                    'Company details are not listed.',
                )}
                {text(value.jobs.total + ' published openings')}
              </View>
              <View style={[card, { backgroundColor: COLORS.blueSoft }]}>
                {title('Hiring locations')}
                <Tags items={value.jobs.items.map((j) => j.location || 'Not listed').slice(0, 8)} />
              </View>
            </>
          )}
          {section === 1 &&
            value.jobs.items.map((j) => (
              <Pressable key={j.id} style={card} onPress={() => go('/job/' + j.id)}>
                <Role name={j.title} company={j.companyName} sub={j.location} />
              </Pressable>
            ))}
          {section === 2 && (
            <View style={card}>
              {title('Culture & Benefits')}
              {text('Review each role for the employer-published benefits and working arrangements.')}
              <Tags
                items={value.jobs.items.map((j) => (j.remote ? 'Remote' : j.employmentType || 'See listing'))}
              />
            </View>
          )}
          {(section === 0 || section === 3) && (
            <View style={card}>
              {title('Skills & Tools')}
              <Tags items={[...new Set(value.jobs.items.flatMap((j) => j.skills))].slice(0, 18)} />
              {!value.jobs.items.some((j) => j.skills.length) && text('No skill tags listed.')}
            </View>
          )}
        </>
      ) : (
        status
      )}
    </Page>
  );
}
export function Document() {
  const { value, status } = useRecord(async (uid, id) => {
    const r = await getSupabaseClient()
      .from('resumes')
      .select('file_name,storage_path,parsed_text,size_bytes,created_at')
      .eq('user_id', uid)
      .eq('id', id)
      .maybeSingle();
    check(r);
    return r.data;
  });
  const [zoom, scale] = useState(100);
  return (
    <Page
      name="Resume Preview"
      footer={
        value && (
          <View style={ui.row}>
            <View style={{ flex: 1 }}>
              {btn('Open original', async () => {
                const r = await getSupabaseClient()
                  .storage.from('resumes')
                  .createSignedUrl(value.storage_path, 60);
                check(r);
                if (r.data) await Linking.openURL(r.data.signedUrl);
              })}
            </View>
            <View style={{ flex: 1 }}>{btn('Replace PDF', () => go('/upload-resume'))}</View>
          </View>
        )
      }
    >
      {value ? (
        <View style={card}>
          {title(value.file_name)}
          {text(
            new Date(value.created_at).toLocaleDateString() +
              ' / ' +
              Math.ceil(value.size_bytes / 1024) +
              ' KB',
          )}
          <View style={[card, { minHeight: 360 }]}>
            <Text
              selectable
              style={{ fontSize: (14 * zoom) / 100, lineHeight: (22 * zoom) / 100, color: COLORS.navy }}
            >
              {value.parsed_text?.replace(/\\n/g, '\n') ||
                'Inline preview is unavailable. Open the original using a private link valid for one minute.'}
            </Text>
          </View>
          {value.parsed_text && (
            <View style={[ui.row, { justifyContent: 'center' }]}>
              <Pressable onPress={() => scale(Math.max(75, zoom - 25))}>
                <Text style={ui.heading}> - </Text>
              </Pressable>
              {text(zoom + '%')}
              <Pressable onPress={() => scale(Math.min(200, zoom + 25))}>
                <Text style={ui.heading}> + </Text>
              </Pressable>
            </View>
          )}
        </View>
      ) : (
        status
      )}
    </Page>
  );
}
export function Apply() {
  const { user, profile } = useAuth();
  const { value, status, uid, id } = useRecord((_, id) => fetchPublishedJobById(id));
  const [opened, set] = useState(false);
  const target = value ? resolveApplyTarget(value) : null;
  const canApply = Boolean(value && verifiedJobUrl(value) && target?.kind !== 'unavailable');
  return (
    <Page
      footer={
        value && canApply && target && (
          <View style={{ gap: 8 }}>
            {btn(target.isDirect ? 'Apply Now' : 'View Job & Apply', async () => {
              const url = await resolveApplication(id);
              if (!url) throw Error('This listing is unavailable');
              await Linking.openURL(url);
              set(true);
            })}
            {opened &&
              btn('I submitted my application', async () => {
                await upsertApplication(uid, id, 'applied');
                router.replace({ pathname: '/application-confirmation', params: { id } });
              })}
          </View>
        )
      }
      name={value && !canApply ? 'Application unavailable' : value ? 'Apply to ' + value.companyName : 'Quick Application'}
    >
      {value ? (
        <View style={card}>
          <>
            <View style={card}>
              <Meter label="Step 2 of 2 - Review & Submit" score={100} />
              <Role name={value.title} company={value.companyName} sub={value.location} />
            </View>
            <View style={card}>
              {title('Resume & Contact')}
              {text(profile?.full_name || '')}
              {text(user?.email || '')}
              {text(profile?.phone || '')}
              <Pressable onPress={() => go('/upload-resume')}>
                <Text style={ui.link}>Manage resume</Text>
              </Pressable>
            </View>
            <View style={card}>
              {title('Screening Questions')}
              {text('Complete screening questions on the official employer page.')}
              <Tags items={value.skills.slice(0, 6)} />
            </View>
          </>
          {text('Submit your application on the employer\u2019s site. Return here to track it.')}
        </View>
      ) : (
        status
      )}
    </Page>
  );
}
function VerifiedUpdates({ id }: { id: string }) {
  const [events, show] = useState<{ id: string; message: string; provider: string }[]>([]);
  const [error, fail] = useState(false);
  useEffect(() => {
    const db = getSupabaseClient();
    let live = true;
    const load = async () => {
      const r = await db
        .from('application_events')
        .select('id,provider,message')
        .eq('application_id', id)
        .order('verified_at', { ascending: false })
        .limit(25);
      if (live) {
        fail(!!r.error);
        show(r.data || []);
      }
    };
    const channel = db
      .channel('application-events-' + id)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'application_events',
          filter: 'application_id=eq.' + id,
        },
        () => void load(),
      )
      .subscribe();
    void load();
    return () => {
      live = false;
      void db.removeChannel(channel);
    };
  }, [id]);
  return (
    <View style={{ gap: 8 }}>
      {title('Verified updates')}
      {error
        ? text('Updates unavailable')
        : events.length
          ? events.map((e) => <View key={e.id}>{text(e.provider + ' - ' + e.message)}</View>)
          : text('No verified employer updates received.')}
    </View>
  );
}
export function Application() {
  const { value, status, uid } = useRecord(
    async (uid, id) => (await listApplications(uid)).find((x) => x.id === id) ?? null,
  );
  const [notes, set] = useState<string>(),
    [stage, change] = useState<ApplicationStatus>();
  return (
    <Page
      name="Application Details"
      footer={
        value && (
          <View style={ui.row}>
            <View style={{ flex: 1 }}>
              {btn('Save Progress', async () => {
                check(
                  await getSupabaseClient()
                    .from('job_applications')
                    .update({
                      notes: notes ?? value.notes,
                      status: stage ?? value.status,
                      updated_at: new Date().toISOString(),
                      ...(!value.applied_at && stage === 'applied'
                        ? { applied_at: new Date().toISOString() }
                        : {}),
                    })
                    .eq('user_id', uid)
                    .eq('id', value.id)
                    .select('id')
                    .single(),
                );
                router.back();
              })}
            </View>
            <View style={{ flex: 1 }}>
              {btn('Interview Prep', () => go('/interview-prep?id=' + value.id))}
            </View>
          </View>
        )
      }
    >
      {value ? (
        <>
          <View style={card}>
            <Role name={value.jobs?.title || 'Application'} company={value.jobs?.company_name || 'Company'} />
            <Timeline stage={stage || value.status} />
          </View>
          <View style={[card, { backgroundColor: COLORS.blueSoft }]}>
            <VerifiedUpdates id={value.id} />
          </View>
          <View style={card}>
            {title('Application Timeline')}
            {value.applied_at && text('Applied on ' + new Date(value.applied_at).toLocaleDateString())}
            {text('Updated ' + new Date(value.updated_at).toLocaleDateString())}
            {text('Your tracked stage - ' + (stage || value.status))}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {(
                ['saved', 'applied', 'screening', 'interview', 'offer', 'rejected', 'withdrawn'] as const
              ).map((x) => (
                <Pressable
                  key={x}
                  style={[
                    card,
                    { padding: 10, backgroundColor: (stage || value.status) === x ? '#dbeafe' : 'white' },
                  ]}
                  onPress={() => change(x)}
                >
                  {text(x)}
                </Pressable>
              ))}
            </View>
            <TextInput
              style={card}
              placeholder="Application notes"
              multiline
              value={notes ?? value.notes ?? ''}
              onChangeText={set}
            />
            {value.status === 'offer' && btn('Offer details', () => go('/offer/' + value.id))}
          </View>
        </>
      ) : (
        status
      )}
    </Page>
  );
}
export function Interview() {
  const [practice, practicing] = useState(false),
    [problem, report] = useState('');
  const [create, creating] = useState(false);
  const [completed, mark] = useState<string[]>();
  const [saving, lock] = useState(false);
  const { value, status, uid } = useRecord(async (uid, id) => ({
    interviews: await listInterviews(uid),
    apps: await listApplications(uid),
    selected: id,
  }));
  const [company, c] = useState<string>(),
    [role, r] = useState<string>(),
    [date, d] = useState(''),
    [url, u] = useState(''),
    [round, n] = useState(''),
    [notes, t] = useState('');
  const app = value?.apps.find((x) => x.id === value.selected);
  const name = company ?? app?.jobs?.company_name ?? '',
    job = role ?? app?.jobs?.title ?? '';
  const next = value?.interviews
    .filter(
      (x) =>
        ['scheduled', 'rescheduled'].includes(x.status) &&
        (!value.selected || x.application_id === value.selected),
    )
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))[0];
  const tasks = [
    'Review role',
    'Research employer',
    'Prepare portfolio',
    'Practice key examples',
    'Check meeting setup',
  ];
  const done = completed ?? next?.preparation ?? [];
  return (
    <Page
      name="Interview Prep"
      right={
        <Pressable
          onPress={() => {
            practicing(false);
            creating(!create);
          }}
        >
          <Text style={ui.link}>{create ? 'Prep' : '+ Add'}</Text>
        </Pressable>
      }
      footer={value && !create && next && btn('View Interview Details', () => go('/interview-schedule'))}
    >
      <Pressable style={card} onPress={() => practicing(!practice)}>
        <Text style={ui.link}>
          {practice ? 'Back to scheduled interviews' : 'General practice without scheduling'}
        </Text>
      </Pressable>
      {practice ? (
        <View style={card}>
          {title('Practice questions')}
          {text('Target role')}
          <TextInput style={ui.field} value={job} onChangeText={r} placeholder="Role" />
          {text('Company (optional)')}
          <TextInput style={ui.field} value={name} onChangeText={c} placeholder="Company" />
          {!!job.trim() && <QuestionPanel role={job} company={name} />}
        </View>
      ) : !value ? (
        status
      ) : next && !create ? (
        <>
          <View style={[card, { backgroundColor: COLORS.navy }]}>
            <View style={{ alignSelf: 'flex-start' }}>
              <Tags items={['Upcoming Interview']} />
            </View>
            <Text style={[ui.heading, { color: 'white' }]}>
              {next.company_name} - {next.round_name || next.role_title}
            </Text>
            <Text style={{ color: 'white' }}>{new Date(next.scheduled_at).toLocaleString()}</Text>
            {btn('View schedule', () => go('/interview-schedule'))}
          </View>
          <View style={card}>
            {title('Preparation Checklist')}
            <Meter
              label={done.length + ' / ' + tasks.length + ' complete'}
              score={Math.round((100 * done.length) / tasks.length)}
            />
            {tasks.map((t) => (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: done.includes(t) }}
                disabled={saving}
                style={[
                  ui.row,
                  { paddingVertical: 9, borderBottomWidth: 1, borderColor: COLORS.slateBorder },
                ]}
                key={t}
                onPress={async () => {
                  lock(true);
                  try {
                    const preparation = done.includes(t) ? done.filter((a) => a !== t) : [...done, t];
                    check(
                      await getSupabaseClient()
                        .from('interviews')
                        .update({ preparation })
                        .eq('id', next.id)
                        .eq('user_id', uid)
                        .select('id')
                        .single(),
                    );
                    mark(preparation);
                  } catch {
                    Alert.alert('Could not save checklist');
                  } finally {
                    lock(false);
                  }
                }}
              >
                <View
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: COLORS.slateBorder,
                    backgroundColor: done.includes(t) ? COLORS.greenText : 'white',
                  }}
                />
                {text(t)}
              </Pressable>
            ))}
          </View>
          <View style={card}>
            {title('Key Topics to Review')}
            <Tags items={[next.role_title, 'Projects', 'Technical', 'HR']} />
            <QuestionPanel role={next.role_title} company={next.company_name} />
          </View>
        </>
      ) : (
        <View style={card}>
          {title('Schedule an interview')}
          {text('Use your device\u2019s local time.')}
          {text('Company')}
          <TextInput style={card} placeholder="Company" value={name} onChangeText={c} />
          {text('Role')}
          <TextInput style={card} placeholder="Role" value={job} onChangeText={r} />
          <TextInput style={card} placeholder="Round" value={round} onChangeText={n} />
          <LocalDate value={date} set={d} />
          <TextInput style={card} placeholder="Meeting URL (optional)" value={url} onChangeText={u} />
          <TextInput multiline style={card} placeholder="Preparation notes" value={notes} onChangeText={t} />
          {!!problem && <Text style={{ color: COLORS.redText }}>{problem}</Text>}
          {btn(saving ? 'Saving...' : 'Save interview', async () => {
            if (saving) return;
            lock(true);
            report('');
            try {
              const at = localInterviewDate(date);
              if (
                !name.trim() ||
                !job.trim() ||
                !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(date) ||
                !(at.getTime() > new Date().getTime())
              )
                throw Error('Enter a company, role and future date');
              if (url && new URL(url).protocol !== 'https:') throw Error('Use an HTTPS meeting link');
              check(
                await getSupabaseClient()
                  .from('interviews')
                  .insert({
                    user_id: uid,
                    application_id: app?.id ?? null,
                    company_name: name,
                    role_title: job,
                    scheduled_at: at.toISOString(),
                    meeting_url: url || null,
                    round_name: round,
                    notes,
                  }),
              );
              router.replace('/interview-schedule');
            } catch (e) {
              report(e instanceof Error ? e.message : 'Unable to save interview');
            } finally {
              lock(false);
            }
          })}
        </View>
      )}
      <Promotion slot="interview" />
    </Page>
  );
}
export function Salary() {
  const { value, status } = useRecord(async () => {
    const r = await getSupabaseClient()
      .from('active_listings')
      .select('id,title,company_name,salary_text')
      .or('expires_at.is.null,expires_at.gt.' + new Date().toISOString())
      .eq('status', 'published')
      .not('salary_text', 'is', null)
      .limit(40);
    check(r);
    return r.data || [];
  });
  return (
    <Page name="Salary Insights" tab="matches">
      {value && value.length > 0 && (
        <>
          <View style={card}>
            {title('Disclosed Compensation')}
            {text(value.length + ' salary disclosures in this sample')}
            <Text style={ui.heading}>{value[0]?.salary_text}</Text>
            {text(value[0]?.title || '')}
          </View>
          <View style={card}>
            {title('Companies disclosing pay')}
            <Tags items={[...new Set(value.map((v) => v.company_name))].slice(0, 8)} />
          </View>
        </>
      )}
      {!value ? (
        status
      ) : !value.length ? (
        <View style={[card, { paddingVertical: 36, alignItems: 'center' }]}>
          {title('No published salary ranges yet')}
          <Text style={[ui.muted, { textAlign: 'center' }]}>
            Compensation insights will appear when employers disclose pay. You can still set your desired
            salary.
          </Text>
          {btn('Set salary preference', () => go('/preferences'))}
        </View>
      ) : (
        value.map((x) => (
          <Pressable style={card} key={x.id} onPress={() => go('/job/' + x.id)}>
            {title(x.title)}
            {text(x.company_name)}
            {text(x.salary_text)}
          </Pressable>
        ))
      )}
    </Page>
  );
}
export function Offer() {
  const { value, status } = useRecord(
    async (uid, id) => (await listApplications(uid)).find((x) => x.id === id && x.status === 'offer') ?? null,
  );
  return (
    <Page
      name="Offer Details"
      footer={
        value && (
          <View style={ui.row}>
            <View style={{ flex: 1 }}>
              <PrimaryButton
                title="Job Details"
                variant="outline"
                onPress={() => go('/job/' + value.job_id)}
              />
            </View>
            <View style={{ flex: 1 }}>{btn('Review Offer', () => go('/application/' + value.id))}</View>
          </View>
        )
      }
    >
      {value ? (
        <View style={card}>
          <Role name={value.jobs?.title || 'Offer'} company={value.jobs?.company_name || 'Company'} />
          <Tags items={['Offer recorded']} green />
          {title('Offer Details')}
          {text('Last updated ' + new Date(value.updated_at).toLocaleDateString())}
          {title('Compensation & Terms')}
          {text(value.jobs?.company_name || '')}
          {text(value.notes || 'No terms recorded. Confirm terms with the employer directly.')}
          {text('Confirm acceptance or negotiation with the employer directly.')}
        </View>
      ) : (
        status
      )}
    </Page>
  );
}
export function Confirmation() {
  const { value, status } = useRecord(
    async (uid, id) => (await listApplications(uid)).find((a) => a.job_id === id) ?? null,
  );
  return (
    <Page
      name="Application Confirmation"
      footer={
        <View style={{ gap: 9 }}>
          {btn('Track Application', () =>
            value ? go('/application/' + value.id) : router.replace('/applications'),
          )}
          <PrimaryButton
            variant="outline"
            title="Back to Matches"
            onPress={() => router.replace('/matches')}
          />
        </View>
      }
    >
      {value ? (
        <>
          <View style={{ alignItems: 'center', gap: 12, paddingVertical: 24 }}>
            <View
              style={{
                height: 76,
                width: 76,
                borderRadius: 38,
                backgroundColor: COLORS.greenBg,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text style={{ fontSize: 38, color: COLORS.greenText }}>{'\u2713'}</Text>
            </View>
            <Text style={ui.heading}>Application Tracked!</Text>
            <Text style={[ui.muted, { textAlign: 'center' }]}>
              You recorded an application for {value.jobs?.title} at {value.jobs?.company_name}.
            </Text>
          </View>
          <View style={card}>
            <Role name={value.jobs?.title || 'Role'} company={value.jobs?.company_name || 'Company'} />
            {[
              ['Status', value.status],
              ['Date', new Date(value.applied_at || value.updated_at).toLocaleDateString()],
            ].map(([k, v]) => (
              <View style={ui.row} key={k}>
                <Text style={[ui.muted, { flex: 1 }]}>{k}</Text>
                {text(v)}
              </View>
            ))}
            {title('Application Timeline')}
            <Timeline stage={value.status} />
          </View>
          <View style={[card, { backgroundColor: COLORS.blueSoft }]}>
            {text('Check your employer confirmation for submission details.')}
          </View>
        </>
      ) : (
        status
      )}
    </Page>
  );
}
export function Inbox() {
  const [tab, pick] = useState(0),
    [q, search] = useState('');
  return (
    <Page name="Messages" tab="neutral">
      <TextInput
        style={ui.field}
        value={q}
        onChangeText={search}
        placeholder="Search conversations"
      />
      <Choices labels={['All', 'Unread (0)', 'Interviews (0)']} index={tab} onChange={pick} />
      <View style={card}>
        {title(
          q ? 'No matching conversations' : tab ? 'No messages in this category' : 'No conversations yet',
        )}
        {text(
          'Recruiter messaging is unavailable. Check the contact information in your employer confirmation.',
        )}
        {btn('My Applications', () => go('/applications'))}
      </View>
    </Page>
  );
}
export function Conversation() {
  return (
    <Page
      name="Recruiter Conversation"
      footer={
        <View style={ui.row}>
          <TextInput editable={false} placeholder="Messaging unavailable" style={[ui.field, { flex: 1 }]} />
          <Text style={ui.muted}>Send</Text>
        </View>
      }
    >
      <View style={card}>
        {text('This conversation is unavailable.')}
        {btn('Return to Inbox', () => router.replace('/messages'))}
      </View>
    </Page>
  );
}
export function Filters() {
  const [q, set] = useState(''),
    [location, loc] = useState(''),
    [remote, toggle] = useState(false),
    [age, when] = useState(0),
    [kind, type] = useState(0),
    [min, score] = useState(0),
    [pay, disclose] = useState(false);
  const reset = () => {
    set('');
    loc('');
    toggle(false);
    when(0);
    type(0);
    score(0);
    disclose(false);
  };
  return (
    <Page
      name="Filters"
      right={
        <Pressable onPress={reset}>
          <Text style={ui.link}>Reset All</Text>
        </Pressable>
      }
      footer={btn('Apply Filters', () =>
        router.push({
          pathname: '/matches',
          params: {
            q,
            location,
            remote: String(remote),
            score: String(min),
            age: String([0, 1, 3, 7][age]),
            pay: String(pay),
            kind: ['', 'fulltime', 'contract', 'parttime', 'intern'][kind],
          },
        }),
      )}
    >
      <View style={card}>
        {title('AI Match Score')}
        <Meter label="Minimum match" score={min} />
        <Choices
          labels={['Any', '50%', '70%', '80%', '90%+']}
          index={[0, 50, 70, 80, 90].indexOf(min)}
          onChange={(i) => score([0, 50, 70, 80, 90][i])}
        />
      </View>
      <View style={card}>
        {title('Job Function')}
        <TextInput style={ui.field} value={q} onChangeText={set} placeholder="Job title or skill" />
        <View style={ui.wrap}>
          {['Design', 'Product', 'Engineering', 'Data Science', 'Marketing', 'Non-Tech'].map((x) => (
            <Pressable key={x} onPress={() => set(x)}>
              <Tags green={q === x} items={[x]} />
            </Pressable>
          ))}
        </View>
      </View>
      <View style={card}>
        {title('Job Type')}
        <Choices
          labels={['Any', 'Full-time', 'Contract', 'Part-time', 'Internship']}
          index={kind}
          onChange={type}
        />
        <TextInput style={ui.field} value={location} onChangeText={loc} placeholder="Location" />
        <View style={ui.row}>
          <Text style={[ui.title, { flex: 1 }]}>Remote only</Text>
          <Switch value={remote} onValueChange={toggle} />
        </View>
      </View>
      <View style={card}>
        {title('Salary Range')}
        <View style={ui.row}>
          <Text style={[ui.muted, { flex: 1 }]}>Only show salary disclosed</Text>
          <Switch value={pay} onValueChange={disclose} />
        </View>
      </View>
      <View style={card}>
        {title('Date Posted')}
        <Choices labels={['Anytime', 'Past 24h', 'Past 3 days', 'Past week']} index={age} onChange={when} />
      </View>
    </Page>
  );
}
