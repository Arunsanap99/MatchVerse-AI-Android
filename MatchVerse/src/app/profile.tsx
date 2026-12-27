import {PublishedCards} from '@/providers/ConfigProvider';
import { isVerifiedAdmin } from '@/lib/adminAccess';
import { Promotion } from '@/components/mv/Promotion';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/components/mv/Typography';
import { ui, Meter } from '@/components/mv/Guide';
import { router, useFocusEffect } from 'expo-router';
import { Bell, Bookmark, ChevronRight, FileText, Settings, SlidersHorizontal } from 'lucide-react-native';
import React, { useCallback, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BottomNav } from '@/components/mv/BottomNav';
import { StatusPill } from '@/components/mv/Primitives';
import { COLORS } from '@/constants/mockData';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import { useAuth } from '@/providers/AuthProvider';

export default function CandidateProfileScreen() {
  const { user, profile } = useAuth();
  const [counts, setCounts] = useState({ saved: 0, applied: 0, interviews: 0, resumes: 0 });
  const [details, setDetails] = useState<{
    resume?: { id: string; file_name: string; created_at: string };
    prefs?: {
      target_roles?: string[];
      preferred_locations?: string[];
      min_salary?: number;
      work_modes?: string[];
    };
  }>({});
  const [skills, setSkills] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (refresh = false) => {
      if (!user || !isSupabaseConfigured) {
        setLoading(false);
        return;
      }
      if (refresh) setRefreshing(true);
      else setLoading(true);
      try {
        const sb = getSupabaseClient();
        const [s, a, i, r, cp, pref] = await Promise.all([
          sb.from('saved_jobs').select('id', { count: 'exact', head: true }).eq('user_id', user.id),
          sb.from('job_applications').select('id', { count: 'exact', head: true }).eq('user_id', user.id),
          sb.from('interviews').select('id', { count: 'exact', head: true }).eq('user_id', user.id),
          sb
            .from('resumes')
            .select('id,file_name,created_at', { count: 'exact' })
            .eq('user_id', user.id)
            .order('created_at', { ascending: false })
            .limit(1),
          sb.from('candidate_profiles').select('skills').eq('user_id', user.id).maybeSingle(),
          sb
            .from('candidate_preferences')
            .select('target_roles,preferred_locations,min_salary,work_modes')
            .eq('user_id', user.id)
            .maybeSingle(),
        ]);
        setDetails({ resume: r.data?.[0], prefs: pref.data || undefined });
        setCounts({
          saved: s.count ?? 0,
          applied: a.count ?? 0,
          interviews: i.count ?? 0,
          resumes: r.count ?? 0,
        });
        setSkills(Array.isArray(cp.data?.skills) ? (cp.data.skills as string[]) : []);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [user],
  );

  useFocusEffect(
    useCallback(() => {
      void load(false);
    }, [load]),
  );

  const [adminId, showAdmin] = useState('');
  useFocusEffect(
    useCallback(() => {
      let current = true;
      showAdmin('');
      if (!refreshing && user?.id)
        void isVerifiedAdmin(user.id)
          .then((ok) => {
            if (current && ok) showAdmin(user.id);
          })
          .catch(() => {});
      return () => {
        current = false;
        showAdmin('');
      };
    }, [user, refreshing]),
  );
  const name = profile?.full_name || user?.email?.split('@')[0] || 'Candidate';
  const email = profile?.email || user?.email || '';
  const initial = name.slice(0, 1).toUpperCase();

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>My Profile</Text>
        <Pressable onPress={() => router.push('/settings')} hitSlop={8}>
          <Settings size={21} color={COLORS.navy} />
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
      >
        {adminId === user?.id && (
          <Pressable
            accessibilityRole="button"
            style={[
              styles.card,
              { backgroundColor: '#eff6ff', flexDirection: 'row', justifyContent: 'space-between' },
            ]}
            onPress={() => router.push('/admin' as never)}
          >
            <Text style={{ fontWeight: '700', color: '#1749bb' }}>Admin Dashboard</Text>
            <ChevronRight color="#1749bb" size={20} />
          </Pressable>
        )}
        <View style={styles.card}>
          <View style={styles.idRow}>
            <View style={styles.avatar}>
              <Text style={styles.avatarTxt}>{initial}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <View style={styles.nameRow}>
                <Text style={styles.name}>{name}</Text>
                <StatusPill label={adminId === user?.id ? 'Admin' : 'Active'} tone="green" />
              </View>
              <Text style={styles.sub}>{email}</Text>
              {profile?.headline ? <Text style={styles.sub}>{profile.headline}</Text> : null}
              <Pressable
                style={styles.editBtn}
                onPress={() => router.push('/edit-profile' as import('expo-router').Href)}
              >
                <Text style={styles.editBtnText}>Edit Profile</Text>
              </Pressable>{' '}
            </View>
          </View>
        </View>

        <View style={styles.card}>
          <Meter
            label="Profile Strength"
            score={
              [profile?.full_name, profile?.headline, profile?.phone, counts.resumes, skills.length].filter(
                Boolean,
              ).length * 20
            }
          />
          <Text style={ui.muted}>Complete pending tasks to improve matches.</Text>
          {loading ? (
            <ActivityIndicator color={COLORS.blue} />
          ) : (
            <View style={styles.kpiRow}>
              <Pressable style={styles.kpiChip} onPress={() => router.push('/saved')}>
                <Text style={styles.kpiTxt}>{counts.saved} Saved</Text>
              </Pressable>
              <Pressable style={styles.kpiChip} onPress={() => router.push('/applications')}>
                <Text style={styles.kpiTxt}>{counts.applied} Applied</Text>
              </Pressable>
              <Pressable style={styles.kpiChip} onPress={() => router.push('/interview-schedule')}>
                <Text style={styles.kpiTxt}>
                  {counts.interviews} {counts.interviews === 1 ? 'Interview' : 'Interviews'}
                </Text>
              </Pressable>
              <Pressable style={styles.kpiChip} onPress={() => router.push('/upload-resume')}>
                <Text style={styles.kpiTxt}>
                  {counts.resumes} {counts.resumes === 1 ? 'Resume' : 'Resumes'}
                </Text>
              </Pressable>
            </View>
          )}
        </View>

        <View style={styles.card}>
          <View style={ui.row}>
            <Text style={[ui.title, { flex: 1 }]}>Resume &amp; Documents</Text>
            <Pressable onPress={() => router.push('/upload-resume')}>
              <Text style={ui.link}>Manage</Text>
            </Pressable>
          </View>
          <View style={ui.row}>
            <FileText size={23} color={COLORS.blue} />
            <View style={{ flex: 1 }}>
              <Text style={ui.title} numberOfLines={1}>
                {details.resume?.file_name || 'Upload your resume'}
              </Text>
              {details.resume && (
                <Text style={ui.muted}>
                  Uploaded {new Date(details.resume.created_at).toLocaleDateString()}
                </Text>
              )}
            </View>
          </View>
          <View style={[ui.row, { justifyContent: 'flex-end' }]}>
            {details.resume && (
              <Pressable onPress={() => router.push(('/document/' + details.resume!.id) as never)}>
                <Text style={ui.link}>View file</Text>
              </Pressable>
            )}
            <Pressable
              style={{
                backgroundColor: COLORS.blue,
                paddingVertical: 7,
                paddingHorizontal: 12,
                borderRadius: 5,
              }}
              onPress={() => router.push('/upload-resume')}
            >
              <Text style={{ fontSize: 12, color: 'white' }}>Update Resume</Text>
            </Pressable>
          </View>
        </View>
        {skills.length > 0 && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>AI Extracted Skills ({skills.length})</Text>
            <View style={styles.skillsWrap}>
              {skills.slice(0, 12).map((s) => (
                <View key={s} style={styles.skillPill}>
                  <Text style={styles.skillTxt}>{s}</Text>
                </View>
              ))}
            </View>
          </View>
        )}

        <View style={styles.card}>
          <View style={ui.row}>
            <Text style={[ui.title, { flex: 1 }]}>Job Preferences</Text>
            <Pressable onPress={() => router.push('/preferences')}>
              <Text style={ui.link}>Edit</Text>
            </Pressable>
          </View>
          {Object.entries({
            'Desired Role': details.prefs?.target_roles?.join(', '),
            'Expected Salary': details.prefs?.min_salary
              ? 'INR ' + details.prefs.min_salary.toLocaleString('en-IN') + '/yr'
              : '',
            'Work Type': details.prefs?.work_modes?.join(', '),
            Locations: details.prefs?.preferred_locations?.join(', '),
          }).map(([label, v]) => (
            <Pressable key={label} onPress={() => router.push('/preferences')} style={ui.row}>
              <Text style={ui.muted}>{label}</Text>
              <Text
                numberOfLines={1}
                style={{ flex: 1, textAlign: 'right', fontSize: 12, color: COLORS.navy }}
              >
                {v || 'Set preference'}
              </Text>
              <ChevronRight size={14} />
            </Pressable>
          ))}
          <Pressable onPress={() => router.push('/job-alerts')}>
            <Text style={ui.link}>Job Alerts &amp; Notifications</Text>
          </Pressable>
        </View>
        <View style={styles.card}>
          <Text style={ui.title}>Career Tools &amp; Resources</Text>
          {[
            ['Skills', '/skills'],
            ['Experience & Education', '/experience'],
            ['Interview Preparation', '/interview-prep'],
            ['Salary Insights', '/salary-insights'],
            ['Recruiter Inbox', '/messages'],
          ].map(([name, path]) => (
            <Pressable
              key={name}
              style={styles.menuRow}
              onPress={() => router.push(path as import('expo-router').Href)}
            >
              <Text style={styles.menuTxt}>{name}</Text>
              <ChevronRight size={16} />
            </Pressable>
          ))}
          <Pressable style={styles.menuRow} onPress={() => router.push('/upload-resume')}>
            <FileText size={17} color={COLORS.blue} />
            <Text style={styles.menuTxt}>Resumes &amp; Documents</Text>
            <ChevronRight size={16} color={COLORS.slateText} />
          </Pressable>
          <Pressable style={styles.menuRow} onPress={() => router.push('/saved')}>
            <Bookmark size={17} color={COLORS.blue} />
            <Text style={styles.menuTxt}>Saved Jobs</Text>
            <ChevronRight size={16} color={COLORS.slateText} />
          </Pressable>
          <Pressable style={styles.menuRow} onPress={() => router.push('/preferences')}>
            <SlidersHorizontal size={17} color={COLORS.blue} />
            <Text style={styles.menuTxt}>Job Preferences</Text>
            <ChevronRight size={16} color={COLORS.slateText} />
          </Pressable>
          <Pressable
            style={[styles.menuRow, { borderBottomWidth: 0 }]}
            onPress={() => router.push('/notifications')}
          >
            <Bell size={17} color={COLORS.blue} />
            <Text style={styles.menuTxt}>Notifications</Text>
            <ChevronRight size={16} color={COLORS.slateText} />
          </Pressable>
        </View>
        <Promotion slot="profile" />
        <PublishedCards slot="profile" />
      </ScrollView>
      <BottomNav active="profile" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slateBorder,
  },
  headerTitle: { fontSize: 18, fontWeight: '800', color: COLORS.navy },
  scroll: { padding: 14, gap: 10, paddingBottom: 28 },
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
    padding: 12,
    gap: 8,
  },
  idRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 1,
    borderColor: COLORS.blueBorder,
    backgroundColor: COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarTxt: { fontSize: 22, fontWeight: '800', color: COLORS.blue },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  name: { fontSize: 16, fontWeight: '800', color: COLORS.navy },
  sub: { fontSize: 12.5, color: COLORS.slateText },
  editBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    marginTop: 6,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    borderRadius: 5,
    paddingVertical: 5,
    alignItems: 'center',
  },
  editBtnText: { fontSize: 13, fontWeight: '700', color: COLORS.navy },
  cardTitle: { fontSize: 14, fontWeight: '700', color: COLORS.navy },
  kpiRow: { flexDirection: 'row', gap: 4 },
  kpiChip: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    borderRadius: 6,
    paddingVertical: 7,
  },
  kpiTxt: { fontSize: 10, fontWeight: '600', color: COLORS.navy },
  skillsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  skillPill: {
    backgroundColor: COLORS.greenBg,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  skillTxt: { fontSize: 12, fontWeight: '700', color: COLORS.blue },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate,
  },
  menuTxt: { flex: 1, fontSize: 13.5, fontWeight: '600', color: COLORS.navy },
});
