import {PublishedCards,FeatureGate} from '@/providers/ConfigProvider';
import { SalaryLabel } from '@/components/mv/SalaryLabel';
import { Mark } from '@/components/mv/Guide';
import { Text } from '@/components/mv/Typography';
import { deviceMatches, invalidateJobCache } from '@/lib/deviceMatches';

import { useAuth } from '@/providers/AuthProvider';
import { listSavedJobs, saveJobForUser, unsaveJobForUser } from '@/lib/candidateData';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Bookmark, Search, SlidersHorizontal } from 'lucide-react-native';
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BrandHeader } from '@/components/mv/AppHeader';
import { BottomNav } from '@/components/mv/BottomNav';
import { MatchPill } from '@/components/mv/Primitives';
import { COLORS } from '@/constants/mockData';
import { verifiedJobUrl, formatRelativeDate, type LiveJob } from '@/lib/jobsData';

const CATEGORIES = ['For You', 'Design & Product', 'AI & Engineering', 'Remote', 'Full-time'];

export default function GuardedScreen(){return <FeatureGate name="matching"><AIJobMatchesScreen /></FeatureGate>}
function AIJobMatchesScreen() {
  const params = useLocalSearchParams<{
    q?: string;
    location?: string;
    remote?: string;
    score?: string;
    age?: string;
    kind?: string;
    pay?: string;
  }>();
  const [quick, selectQuick] = useState<string[]>([]);
  const [activeCat, setActiveCat] = useState(params.remote === 'true' ? 'Remote' : 'For You');
  const [jobs, setJobs] = useState<LiveJob[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { user } = useAuth();
  const [needsResume, need] = useState(false);
  const [scores, setScores] = useState<Record<string, number>>({});
  const [savedIds, setSavedIds] = useState<string[]>([]);

  const sequence = React.useRef(0);
  const loadJobs = useCallback(
    async (isRefresh = false, offset = 0) => {
      const request = ++sequence.current;
      if (isRefresh) {
        invalidateJobCache();
        setRefreshing(true);
      } else setLoading(true);
      if (!offset) {
        setJobs([]);
        setScores({});
        setTotal(0);
      }
      setError(null);
      try {
        const q = params.q?.trim() || undefined;
        const remote = activeCat === 'Remote' ? true : undefined;
        if (user && offset === 0) {
          const saved = await listSavedJobs(user.id);
          if (request !== sequence.current) return;
          setSavedIds(saved.map((x) => x.job_id));
        }
        if (!user) {
          need(true);
          return;
        }
        const data = await deviceMatches(
          user.id,
          q,
          offset,
          quick.length ||
            activeCat !== 'For You' ||
            params.location ||
            params.age ||
            params.pay ||
            params.score ||
            params.kind
            ? {
                location: params.location,
                remote,
                score: quick.includes('95%+ Match') ? 95 : Number(params.score || 0),
                category: activeCat,
                hybrid: quick.includes('Hybrid'),
                days: quick.includes('Posted recent') ? 7 : Number(params.age || 0),
                kind: activeCat === 'Full-time' ? 'fulltime' : params.kind,
                pay: quick.includes('Salary listed') || params.pay === 'true',
              }
            : undefined,
        );
        if (request !== sequence.current) return;
        need(data.needsResume);
        setScores((prev) => ({
          ...prev,
          ...Object.fromEntries(data.items.map((x) => [x.job.id, x.match.score])),
        }));
        setJobs((prev) => [...(offset ? prev : []), ...data.items.map((x) => x.job)]);
        setTotal(data.total);
      } catch (err) {
        if (request !== sequence.current) return;
        setError(err instanceof Error ? err.message : 'Unable to load jobs.');
      } finally {
        if (request === sequence.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [quick, activeCat, params.q, params.location, user, params.age, params.score, params.pay, params.kind],
  );

  useFocusEffect(
    useCallback(() => {
      const initial = setTimeout(() => void loadJobs(false), 0);
      return () => {
        clearTimeout(initial);
        sequence.current++;
      };
    }, [loadJobs]),
  );

  const toggleSave = async (id: string) => {
    if (!user) return;
    try {
      await (savedIds.includes(id) ? unsaveJobForUser : saveJobForUser)(user.id, id);
    } catch {
      setError('Could not save bookmark');
      return;
    }
    setSavedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  if (needsResume && !loading)
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: COLORS.canvas }} edges={['top']}>
        <BrandHeader />
        <View style={{ flex: 1, padding: 24, justifyContent: 'center', gap: 18 }}>
          <Text style={styles.heading}>Discover your best matches</Text>
          <Text style={styles.sub}>
            Upload a resume for skill comparisons, eligibility checks and practical next steps. All jobs are
            open to browse without a resume.
          </Text>
          <Pressable
            style={{ backgroundColor: COLORS.blue, borderRadius: 14, padding: 16 }}
            onPress={() => router.push('/upload-resume')}
          >
            <Text style={{ color: 'white', textAlign: 'center', fontWeight: '700' }}>
              Upload &amp; analyze resume
            </Text>
          </Pressable>
          <Pressable onPress={() => router.push('/jobs')}>
            <Text style={{ color: COLORS.blue, textAlign: 'center' }}>Browse all jobs</Text>
          </Pressable>
        </View>
        <BottomNav active="matches" />
      </SafeAreaView>
    );
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BrandHeader showAvatar />
        <PublishedCards slot="matches" />
      <View style={styles.searchWrap}>
        <Pressable style={styles.searchBox} onPress={() => router.push('/search')}>
          <Search size={16} color={COLORS.slateText} />
          <Text style={styles.searchPlaceholder}>
            {params.q?.trim() || 'Search roles, skills, or companies...'}
          </Text>
        </Pressable>
        <Pressable style={styles.filterBtn} onPress={() => router.push('/filters')}>
          <SlidersHorizontal size={18} color={COLORS.navy} />
        </Pressable>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.catScroll}
        contentContainerStyle={styles.catRow}
      >
        {CATEGORIES.map((cat) => {
          const active = cat === activeCat;
          return (
            <Pressable
              key={cat}
              style={[styles.catPill, active && styles.catPillActive]}
              onPress={() => setActiveCat(cat)}
            >
              <Text style={[styles.catText, active && styles.catTextActive]}>{cat}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void loadJobs(true)} />}
      >
        <Text style={styles.heading}>Your AI Matches</Text>
        <Text style={styles.sub}>
          {loading
            ? 'Loading verified openings...'
            : `${total} personalized roles matched to your resume & skills`}
        </Text>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 7, alignItems: 'center', paddingBottom: 4 }}
        >
          {['95%+ Match', 'Hybrid', 'Salary listed', 'Posted recent'].map((x) => (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: quick.includes(x) }}
              key={x}
              onPress={() => selectQuick((q) => (q.includes(x) ? q.filter((k) => k !== x) : [...q, x]))}
              style={[
                styles.catPill,
                quick.includes(x) && { backgroundColor: COLORS.blue, borderColor: COLORS.blue },
              ]}
            >
              <Text style={[styles.catText, quick.includes(x) && styles.catTextActive]}>{x}</Text>
            </Pressable>
          ))}
        </ScrollView>
        {!loading&&!error&&user&&<Pressable onPress={()=>router.push('/learning' as never)} style={{margin:14,padding:12,borderRadius:14,backgroundColor:'#DEF7EC'}}><Text style={{color:'#08776C',fontWeight:'700'}}>{total?'Review skill gaps and learning plan':'No results? Review requirements and alternatives'}</Text></Pressable>}
        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
            <Pressable style={styles.retryBtn} onPress={() => void loadJobs(false)}>
              <Text style={styles.retryText}>Retry</Text>
            </Pressable>
          </View>
        )}

        {loading && (
          <View style={styles.centerState}>
            <ActivityIndicator color={COLORS.blue} size="large" />
          </View>
        )}

        {!loading && !error && jobs.length === 0 && (
          <View style={styles.centerState}>
            <Text style={styles.emptyTitle}>No exact matches found</Text>
            <Text style={styles.sub}>Try another category or clear your search filter.</Text>
            <Pressable
              onPress={() => {
                selectQuick([]);
                setActiveCat('For You');
                router.replace('/matches');
              }}
            >
              <Text style={{ color: 'white', backgroundColor: COLORS.blue, padding: 14, borderRadius: 9 }}>
                Reset All Filters
              </Text>
            </Pressable>
            <Pressable onPress={() => router.push('/preferences')}>
              <Text style={styles.sub}>Adjust Job Preferences</Text>
            </Pressable>
          </View>
        )}

        {!loading &&
          jobs.map((job) => {
            const saved = savedIds.includes(job.id);

            return (
              <Pressable key={job.id} style={styles.card} onPress={() => router.push(`/job/${job.id}`)}>
                <View style={styles.cardTop}>
                  <Mark name={job.companyName} size={40} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.jobTitle} numberOfLines={2}>
                      {job.title}
                    </Text>
                    <Text style={styles.jobSub} numberOfLines={1}>
                      {[
                        job.companyName,
                        job.remote ? 'Remote' : job.location || 'Unspecified',
                        job.employmentType ? job.employmentType.replace(/[_-]+/g, ' ') : '',
                        job.experienceLevel ? job.experienceLevel.replace(/[_-]+/g, ' ') : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </View>
                  <MatchPill label={scores[job.id] != null ? scores[job.id] + '% Match' : 'Verified'} />
                </View>

                <SalaryLabel value={job.salaryText} />
                {job.skills.length > 0 ? (
                  <Text style={styles.matchLine} numberOfLines={1}>
                    {job.skills.slice(0, 4).join(' • ')}
                  </Text>
                ) : null}

                <View style={styles.cardBottom}>
                  <Text style={styles.time}>{formatRelativeDate(job.postedAt)}</Text>
                  <View style={styles.actions}>
                    {verifiedJobUrl(job)?(<Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Apply Now to ${job.title}`}
                      style={({ pressed }) => [styles.applyBtn, pressed && { opacity: 0.88 }]}
                      onPress={() => {
                        router.push(('/apply/' + job.id) as import('expo-router').Href);
                      }}
                    >
                      <Text style={styles.applyText}>Apply Now</Text>
                    </Pressable>):<Text style={styles.time}>Unavailable</Text>}
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={saved ? 'Remove saved job' : 'Save job'}
                      style={({ pressed }) => [styles.bookmarkBtn, pressed && { opacity: 0.75 }]}
                      onPress={() => toggleSave(job.id)}
                      hitSlop={6}
                    >
                      <Bookmark
                        size={17}
                        color={saved ? COLORS.blue : COLORS.navy}
                        fill={saved ? COLORS.blue : 'none'}
                        strokeWidth={1.9}
                      />
                    </Pressable>
                  </View>
                </View>
              </Pressable>
            );
          })}
        {jobs.length < total && !loading && (
          <Pressable style={styles.retryBtn} onPress={() => void loadJobs(true, jobs.length)}>
            <Text style={styles.retryText}>Load more jobs</Text>
          </Pressable>
        )}
      </ScrollView>
      <BottomNav active="matches" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  searchWrap: { flexDirection: 'row', padding: 14, paddingHorizontal: 17, backgroundColor: 'white' },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRightWidth: 0,
    borderColor: '#D1D5DB',
    borderTopLeftRadius: 8,
    borderBottomLeftRadius: 8,
    paddingLeft: 12,
    height: 40,
  },
  searchPlaceholder: { fontSize: 12.5, color: COLORS.slateText, flex: 1 },
  filterBtn: {
    width: 44,
    height: 40,
    borderWidth: 1,
    borderLeftWidth: 0,
    borderColor: '#D1D5DB',
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  catScroll: {
    backgroundColor: 'white',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slateBorder,
    flexGrow: 0,
    flexShrink: 0,
    minHeight: 43,
  },
  catRow: { paddingHorizontal: 16, paddingBottom: 13, gap: 7, alignItems: 'center' },
  catPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 99,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    backgroundColor: 'white',
  },
  catPillActive: { backgroundColor: COLORS.navy },
  catText: { fontSize: 11.5, fontWeight: '500', color: COLORS.slateDark },
  catTextActive: { color: COLORS.white },
  scroll: { padding: 16, gap: 12, paddingBottom: 28 },
  heading: { fontSize: 22, fontWeight: '700', color: COLORS.navy },
  sub: { fontSize: 12.5, color: COLORS.slateText, marginTop: -4, marginBottom: 4 },
  centerState: { alignItems: 'center', justifyContent: 'center', paddingVertical: 40, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: COLORS.navy },
  errorBox: {
    backgroundColor: '#FEE2E2',
    borderRadius: 12,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  errorText: { fontSize: 12.5, color: '#991B1B', flex: 1 },
  retryBtn: { backgroundColor: COLORS.navy, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 },
  retryText: { color: COLORS.white, fontSize: 12, fontWeight: '700' },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 12,
    elevation: 1,
    shadowColor: '#0F172A',
    shadowOpacity: 0.04,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    gap: 10,
  },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 11 },
  logoTile: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoLetter: { fontSize: 16, fontWeight: '800', color: COLORS.blue },
  jobTitle: { fontSize: 15.5, fontWeight: '700', color: '#0F172A', lineHeight: 20, letterSpacing: -0.2 },
  jobSub: { fontSize: 12.5, fontWeight: '400', color: '#64748B', marginTop: 2 },
  salary: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  matchLine: { fontSize: 12, color: '#64748B', fontWeight: '400', lineHeight: 16 },
  cardBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  time: { fontSize: 12, color: '#64748B' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  applyBtn: {
    backgroundColor: '#2563EB',
    height: 34,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyText: { fontSize: 13, fontWeight: '600', color: COLORS.white, letterSpacing: -0.1 },
  bookmarkBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: COLORS.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
