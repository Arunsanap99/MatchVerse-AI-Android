import { useCardMatch } from '@/lib/useCardMatch';
import { MatchPill } from '@/components/mv/Primitives';
import {PublishedCards} from '@/providers/ConfigProvider';
import { resolveApplyTarget } from '@/lib/directApply';
import { SalaryLabel } from '@/components/mv/SalaryLabel';
import { Hero } from '@/components/mv/Hero';
import { Text } from '@/components/mv/Typography';
import { useState, useCallback, useRef } from 'react';
import { View, ScrollView, Pressable, ActivityIndicator, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowRight, Search, GraduationCap, Briefcase, FileText } from 'lucide-react-native';
import { router, useFocusEffect } from 'expo-router';
import { BrandHeader } from '@/components/mv/AppHeader';
import { BottomNav } from '@/components/mv/BottomNav';
import { ui, Mark } from '@/components/mv/Guide';
import { COLORS as C } from '@/constants/mockData';
import { useAuth } from '@/providers/AuthProvider';
import { deviceMatches, invalidateJobCache } from '@/lib/deviceMatches';
import { fetchPublishedJobs, formatAddedLabel, invalidateJobsListCache, type LiveJob } from '@/lib/jobsData';
import { listSavedJobs, type SavedJobItem } from '@/lib/candidateData';
import { getSupabaseClient } from '@/lib/supabase';
const go = (s: string) => router.push(s as never);
export default function Home() {
  const { user, profile } = useAuth();
  const cardMatch = useCardMatch(user?.id);
  const [recent, list] = useState<LiveJob[]>([]),
    [busy, loading] = useState(true),
    [error, fail] = useState(''),
    [refresh, reload] = useState(0);
  const [summary, set] = useState<{
    uid: string;
    saved: number;
    applied: number;
    complete: number;
    resume: string;
    matches: { job: LiveJob; match: { score: number } }[];
    savedJobs: SavedJobItem[];
  }>();
  const userId = user?.id ?? null;
  const userEmail = user?.email ?? null;
  const fullName = profile?.full_name ?? null;
  const lastLoadedAtRef = useRef<number>(0);
  const lastLoadedUidRef = useRef<string | null>(null);
  const info = summary?.uid === userId ? summary : undefined;
  useFocusEffect(
    useCallback(() => {
      let active = true;
      const sameUser = lastLoadedUidRef.current === userId;
      const recentlyLoaded = sameUser && Date.now() - lastLoadedAtRef.current < 20_000;
      if (refresh === 0 && recentlyLoaded && recent.length > 0) {
        return () => {
          active = false;
        };
      }
      async function load() {
        // Preserve cached Home content during refresh — never wipe summary/recent to blank.
        if (!recent.length || !sameUser) loading(true);
        fail('');
        try {
          if (refresh) {
            invalidateJobCache();
            invalidateJobsListCache();
          }
          const jobs = await fetchPublishedJobs({ region: 'india', limit: 50 });
          if (!active) return;
          list(jobs.items);
          lastLoadedAtRef.current = Date.now();
          lastLoadedUidRef.current = userId;
        } catch {
          if (active && !recent.length) fail('Could not load jobs right now. Tap to retry.');
        }

        if (!userId) {
          if (active) loading(false);
          return;
        }

        try {
          const db = getSupabaseClient();
          const [sRes, aRes, cRes, rRes, mRes, svListRes] = await Promise.allSettled([
            db.from('saved_jobs').select('id', { count: 'exact', head: true }).eq('user_id', userId),
            db
              .from('job_applications')
              .select('id', { count: 'exact', head: true })
              .eq('user_id', userId)
              .neq('status', 'saved'),
            db
              .from('candidate_profiles')
              .select('skills,location,education')
              .eq('user_id', userId)
              .maybeSingle(),
            db.from('current_analysis').select('id,parsed_data').eq('user_id', userId).maybeSingle(),
            deviceMatches(userId, undefined, 0),
            listSavedJobs(userId),
          ]);
          if (!active) return;

          const sVal = sRes.status === 'fulfilled' && !sRes.value.error ? (sRes.value.count ?? 0) : (info?.saved ?? 0);
          const aVal = aRes.status === 'fulfilled' && !aRes.value.error ? (aRes.value.count ?? 0) : (info?.applied ?? 0);
          const cData = cRes.status === 'fulfilled' && !cRes.value.error ? cRes.value.data : null;
          const rData = rRes.status === 'fulfilled' && !rRes.value.error ? rRes.value.data : null;
          const mData = mRes.status === 'fulfilled' ? mRes.value : null;

          const complete = [
            fullName,
            userEmail,
            cData?.skills?.length,
            cData?.location,
            cData?.education?.length,
            mData ? !mData.needsResume : undefined,
          ].filter(Boolean).length;

          const resumeLabel = !rData
            ? (info?.resume || 'Upload your resume')
            : mData?.needsResume
              ? 'Upload again to validate your resume'
              : 'Resume analyzed';

          set({
            uid: userId,
            complete: complete || info?.complete || 0,
            saved: sVal,
            applied: aVal,
            resume: resumeLabel,
            matches: mData ? mData.items.slice(0, 3) : (info?.matches ?? []),
            savedJobs:
              svListRes.status === 'fulfilled'
                ? svListRes.value.filter((x) => Boolean(x.jobs)).slice(0, 3)
                : (info?.savedJobs ?? []),
          });
        } catch {
          if (active) fail('Could not refresh all sections. Tap to retry.');
        } finally {
          if (active) loading(false);
        }
      }
      void load();
      return () => {
        active = false;
      };
    }, [userId, userEmail, fullName, refresh]),
  );
  const companies = new Map<string, number>();
  for (const j of recent) companies.set(j.companyName, (companies.get(j.companyName) || 0) + 1);
  // Recently Added: prioritizes newly discovered eligible Indian tech jobs by firstDiscoveredAt
  // without falsifying original employer postedAt dates.
  const TECH_RE = /\b(software|developer|engineer|sde|full[\s-]?stack|mern|java|python|ai|ml|data|cyber|cloud|devops|qa|sdet|android|kotlin|flutter|ui\/?ux|it support|tech support|intern)\b/i;
  const recentlyAdded = [...recent]
    .filter((j) => Boolean(j.firstDiscoveredAt))
    .sort((a, b) => {
      const ta = TECH_RE.test(a.title) ? 0 : 1;
      const tb = TECH_RE.test(b.title) ? 0 : 1;
      const da = Date.parse(a.firstDiscoveredAt || '') || 0;
      const db = Date.parse(b.firstDiscoveredAt || '') || 0;
      // Within the same day, float tech roles first; otherwise strictly newest firstDiscoveredAt first.
      if (Math.abs(db - da) < 12 * 3_600_000 && ta !== tb) return ta - tb;
      return db - da;
    })
    .slice(0, 3);
  const recentlyAddedIds = new Set(recentlyAdded.map((j) => j.id));
  const latestHiring = recent.filter((j) => !recentlyAddedIds.has(j.id)).slice(0, 3);
  const row = (j: LiveJob) => {
    const matchScore = cardMatch(j);
    const target = resolveApplyTarget(j);
    return (
    <Pressable key={j.id} style={[ui.box, ui.row]} onPress={() => go('/job/' + j.id)}>
      <Mark name={j.companyName} companyId={j.companyId} applyUrl={j.applyUrl} company={j.company} />
      <View style={{ flex: 1, gap: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={ui.title}>{j.title}</Text>
            <Text style={ui.muted}>{[j.companyName, j.location].filter(Boolean).join(' | ')}</Text>
          </View>
          {matchScore !== null && <MatchPill label={matchScore + '% Match'} />}
        </View>
          <SalaryLabel value={j.salaryText} country={j.country} location={j.location} />
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
          <Text style={ui.muted}>{formatAddedLabel(j)}</Text>
          {target.kind !== 'unavailable' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${target.label} to ${j.title}`}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
              onPress={(e) => {
                e.stopPropagation?.();
                go('/apply/' + j.id);
              }}
              style={{
                backgroundColor: '#2563EB',
                minHeight: 36,
                paddingHorizontal: 16,
                borderRadius: 7,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text style={{ fontSize: 13.5, color: '#FFFFFF', fontWeight: '600', letterSpacing: -0.1 }}>
                {target.label}
              </Text>
            </Pressable>
          ) : (
            <Text style={ui.muted}>Direct application link unavailable</Text>
          )}
        </View>
      </View>
    </Pressable>
    );
  };
  const section = (name: string, path: string) => (
    <View style={[ui.row, { justifyContent: 'space-between', marginTop: 5 }]}>
      <Text style={ui.title}>{name}</Text>
      <Pressable onPress={() => go(path)}>
        <Text style={ui.link}>View all</Text>
      </Pressable>
    </View>
  );
  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: C.canvas }}>
      <BrandHeader />
      <ScrollView
        refreshControl={
          <RefreshControl refreshing={busy && !!recent.length} onRefresh={() => reload((x) => x + 1)} />
        }
        contentContainerStyle={{ padding: 18, gap: 13 }}
      >
        <Text style={ui.heading}>
          {user
            ? 'Hello, ' + (profile?.full_name?.trim().split(' ')[0] || user.email?.split('@')[0] || 'there')
            : 'Explore your next opportunity'}
        </Text>
        {info && (
          <Pressable onPress={() => go('/profile')}>
            <Text style={ui.muted}>Profile - {info.complete} of 6 details complete</Text>
            <View style={{ height: 5, borderRadius: 5, backgroundColor: '#DDE8F4', marginTop: 7 }}>
              <View
                style={{
                  height: 5,
                  borderRadius: 5,
                  backgroundColor: '#0D9488',
                  width: ((info.complete / 6) * 100 + '%') as `${number}%`,
                }}
              />
            </View>
          </Pressable>
        )}
        <Pressable style={[ui.box, ui.row]} onPress={() => go('/search')}>
          <Search size={19} color={C.blue} />
          <Text style={ui.muted}>Search jobs, skills and companies</Text>
        </Pressable>
        <Hero signedIn={!!user} />
        <PublishedCards slot="home" />
        <View style={ui.row}>
          {['Freshers', 'Internships'].map((v, i) => (
            <Pressable
              key={v}
              style={[ui.box, { flex: 1, backgroundColor: i ? '#E6F9F6' : '#EDF4FF' }]}
              onPress={() => go('/jobs?category=' + v)}
            >
              {i ? <Briefcase size={20} color="#0D9488" /> : <GraduationCap size={20} color={C.blue} />}
              <Text style={ui.title}>{v}</Text>
            </Pressable>
          ))}
        </View>
        {!!error && (
          <Pressable onPress={() => reload((x) => x + 1)}>
            <Text style={ui.link}>{error}</Text>
          </Pressable>
        )}
        {busy && !recent.length && <ActivityIndicator color={C.blue} />}
        {!!recentlyAdded.length && (
          <>
            {section('Recently Added', '/jobs?category=Latest%20Hiring')}
            {recentlyAdded.map((j) => row(j))}
          </>
        )}
        {section('Latest hiring', '/jobs?category=Latest%20Hiring')}
        {(latestHiring.length ? latestHiring : recent.slice(0, 3)).map((j) => row(j))}
        <Pressable style={[ui.box, ui.row]} onPress={() => go(user ? '/upload-resume' : '/auth')}>
          <FileText color={C.blue} />
          <View style={{ flex: 1 }}>
            <Text style={ui.title}>{info?.resume || 'Personalize your matches'}</Text>
            <Text style={ui.muted}>Review skills, experience and job fit</Text>
          </View>
          <ArrowRight size={18} color={C.blue} />
        </Pressable>
        {info&&<View style={ui.row}>{[['Learning roadmap','/learning'],['Ask Matchy','/matchy']].map(([label,path])=><Pressable key={path} style={[ui.box,{flex:1,backgroundColor:'#ECFDF8'}]} onPress={()=>go(path)}><Text style={[ui.link,{color:'#08776C'}]}>{label}</Text></Pressable>)}</View>}
        {!!info?.matches.length && (
          <>
            {section('Recommended for you', '/matches')}
            {info.matches.map((x) => row(x.job))}
          </>
        )}
        {!!info?.savedJobs.length && (
          <>
            {section('Saved jobs', '/saved')}
            {info.savedJobs.map((item) => {
              const j = item.jobs!;
              return (
                <Pressable key={item.id} style={[ui.box, ui.row]} onPress={() => go('/job/' + j.id)}>
                  <Mark name={j.company_name} companyId={j.company_id} applyUrl={j.apply_url} company={j.company} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={ui.title} numberOfLines={1}>{j.title}</Text>
                    <Text style={ui.muted} numberOfLines={1}>{[j.company_name, j.location].filter(Boolean).join(' | ')}</Text>
                  </View>
                  <ArrowRight size={16} color={C.blue} />
                </Pressable>
              );
            })}
          </>
        )}
        {info && (
          <View style={ui.row}>
            {['Saved jobs', 'Applications'].map((v, i) => (
              <Pressable
                key={v}
                style={[ui.box, { flex: 1 }]}
                onPress={() => go(i ? '/applications' : '/saved')}
              >
                <Text style={ui.heading}>{i ? info.applied : info.saved}</Text>
                <Text style={ui.muted}>{v}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {section('Hiring companies', '/jobs?category=Companies')}
        <Text style={ui.muted}>Most active across the latest {recent.length} listings</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
          {[...companies]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([name, n]) => {
              const sample = recent.find((j) => j.companyName === name);
              return (
                <Pressable
                  key={name}
                  style={ui.box}
                  onPress={() => go('/jobs?company=' + encodeURIComponent(name))}
                >
                  <Mark
                    name={name}
                    companyId={sample?.companyId}
                    applyUrl={sample?.applyUrl}
                    company={sample?.company}
                  />
                  <Text style={ui.title}>{name}</Text>
                  <Text style={ui.muted}>{n} recent</Text>
                </Pressable>
              );
            })}
        </ScrollView>
        {section('Recently posted', '/jobs')}
        {recent.slice(3, 6).map((j) => row(j))}
      </ScrollView>
      <BottomNav active="home" />
    </SafeAreaView>
  );
}
