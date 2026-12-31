import { useCardMatch } from '@/lib/useCardMatch';
import { MatchPill } from '@/components/mv/Primitives';
import { SalaryLabel } from '@/components/mv/SalaryLabel';
import { useCallback, useEffect, useMemo, useState, useRef, memo } from 'react';
import { Bookmark } from 'lucide-react-native';
import { View, Pressable, ScrollView, FlatList, ActivityIndicator, Linking, Alert, Platform, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Text, TextInput } from '@/components/mv/Typography';
import { BottomNav } from '@/components/mv/BottomNav';
import { BrandHeader } from '@/components/mv/AppHeader';
import { ui, Mark } from '@/components/mv/Guide';
import { listSavedJobs, saveJobForUser, unsaveJobForUser } from '@/lib/candidateData';
import { resolveApplyTarget } from '@/lib/directApply';
import { verifiedJobUrl, resolveApplication, fetchPublishedJobs, fetchRecentlyAddedJobs, formatAddedLabel, invalidateJobsListCache, type LiveJob } from '@/lib/jobsData';
import { COLORS as C } from '@/constants/mockData';
import { useAuth } from '@/providers/AuthProvider';
const categories = [
  'All Jobs',
  'Recently Added',
  'Latest Hiring',
  'Tech',
  'Non-Tech',
  'Freshers',
  'Internships',
  'Experienced',
  'Remote',
  'Campus',
  'Off-Campus',
  'Companies',
  'Saved Jobs',
];
const regions: { key: 'all' | 'india' | 'international' | 'remote'; label: string }[] = [
  { key: 'all', label: 'All Regions' },
  { key: 'india', label: 'India' },
  { key: 'international', label: 'International' },
  { key: 'remote', label: 'Remote' },
];
export default function Jobs() {
  const params = useLocalSearchParams<{ category: string; q: string; company: string }>();
  const { user } = useAuth();
  const cardMatch = useCardMatch(user?.id);
  const [category, choose] = useState(params.category || categories[0]),
    [region, setRegion] = useState<'all' | 'india' | 'international' | 'remote'>('india'),
    [q, type] = useState(params.q || ''),
    [company, employer] = useState(params.company || ''),
    [location, city] = useState(''),
    [sort, order] = useState(params.category === 'Companies' ? 'Company' : 'Newest'),
    [pay, salary] = useState(false),
    [filters, expand] = useState(!!params.company || params.category === 'Companies'),
    [kind, setKind] = useState(''),
    [busy, setBusy] = useState(true),
    [error, fail] = useState(''),
    [items, list] = useState<LiveJob[]>([]),
    [total, count] = useState(0),
    [savedState, setSavedState] = useState<{ uid: string; ids: string[] }>({ uid: '', ids: [] });
  const savedIds = useMemo(
    () => (user && savedState.uid === user.id ? savedState.ids : []),
    [savedState, user],
  );
  const savedIdSet = useMemo(() => new Set(savedIds), [savedIds]);
  const sequence = useRef(0);
  const loadingMoreRef = useRef(false);
  const nextPageRef = useRef<number | null>(2);
  const hasMoreRef = useRef(true);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  useEffect(() => {
    if (!user) return;
    const uid = user.id;
    let active = true;
    void listSavedJobs(uid)
      .then((rows) => {
        if (active) setSavedState({ uid, ids: rows.map((r) => r.job_id) });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [user]);
  const toggleSave = useCallback(
    async (jobId: string) => {
      if (!user) {
        router.push('/auth');
        return;
      }
      const uid = user.id;
      const isSaved = savedIds.includes(jobId);
      setSavedState((prev) => {
        const base = prev.uid === uid ? prev.ids : [];
        return { uid, ids: isSaved ? base.filter((id) => id !== jobId) : [...base, jobId] };
      });
      try {
        if (isSaved) await unsaveJobForUser(uid, jobId);
        else await saveJobForUser(uid, jobId);
      } catch {
        setSavedState((prev) => {
          const base = prev.uid === uid ? prev.ids : [];
          return {
            uid,
            ids: isSaved
              ? base.includes(jobId)
                ? base
                : [...base, jobId]
              : base.filter((id) => id !== jobId),
          };
        });
        Alert.alert('Unable to save', 'Could not update saved job. Please retry.');
      }
    },
    [user, savedIds],
  );
  const load = useCallback(
    async (requestedPage = 1) => {
      const isAppend = requestedPage > 1;
      if (isAppend && loadingMoreRef.current) return;
      const seq = isAppend ? sequence.current : ++sequence.current;
      if (isAppend) {
        loadingMoreRef.current = true;
        setLoadingMore(true);
        setLoadMoreError(null);
      } else {
        loadingMoreRef.current = false;
        setLoadingMore(false);
        setLoadMoreError(null);
        nextPageRef.current = 2;
        hasMoreRef.current = true;
        seenIdsRef.current = new Set();
        setBusy(true);
      }
      fail('');
      try {
        const PAGE_LIMIT = 25;
        const MAX_AUTO_ADVANCE = 3;
        let currentPage = requestedPage;
        let appendedBatch: LiveJob[] = [];
        let latestTotal = 0;
        let nextCursor: string | null = null;

        for (let hop = 0; hop < (isAppend ? MAX_AUTO_ADVANCE : 1); hop++) {
          const r =
            category === 'Recently Added'
              ? await fetchRecentlyAddedJobs({
                  region,
                  page: currentPage,
                  limit: PAGE_LIMIT,
                })
              : await fetchPublishedJobs({
                  category,
                  region,
                  q,
                  company,
                  location,
                  sort,
                  pay,
                  kind,
                  page: currentPage,
                  limit: PAGE_LIMIT,
                });
          if (seq !== sequence.current) return;
          latestTotal = r.total;
          nextCursor = r.nextCursor ?? null;

          const unique = r.items.filter((x) => {
            if (!verifiedJobUrl(x)) return false;
            if (isAppend && seenIdsRef.current.has(x.id)) return false;
            return true;
          });
          for (const x of unique) seenIdsRef.current.add(x.id);
          appendedBatch = isAppend ? [...appendedBatch, ...unique] : unique;

          // If this page yielded new unique jobs, or there are no more pages, stop advancing.
          if (unique.length > 0 || !nextCursor) break;
          const parsedNext = Number.parseInt(nextCursor, 10);
          currentPage = Number.isFinite(parsedNext) && parsedNext > currentPage ? parsedNext : currentPage + 1;
        }

        if (seq === sequence.current) {
          if (nextCursor) {
            const parsedNext = Number.parseInt(nextCursor, 10);
            nextPageRef.current = Number.isFinite(parsedNext) && parsedNext > currentPage ? parsedNext : currentPage + 1;
            hasMoreRef.current = true;
          } else {
            nextPageRef.current = null;
            hasMoreRef.current = false;
          }
          list((old) => {
            if (!isAppend) return appendedBatch;
            return appendedBatch.length ? [...old, ...appendedBatch] : old;
          });
          count(latestTotal);
        }
      } catch {
        if (seq === sequence.current) {
          if (isAppend) {
            setLoadMoreError('Could not load more jobs. Tap to retry.');
          } else {
            fail('Jobs could not load. Check your connection and retry.');
          }
        }
      } finally {
        if (isAppend) {
          loadingMoreRef.current = false;
          setLoadingMore(false);
        }
        if (seq === sequence.current && !isAppend) setBusy(false);
      }
    },
    [category, region, q, company, location, sort, pay, kind],
  );
  const invalidate = useCallback(() => {
    sequence.current++;
  }, []);
  const hasMountedRef = useRef(false);
  const lastFocusRefreshRef = useRef(0);
  useFocusEffect(
    useCallback(() => {
      if (!hasMountedRef.current) return;
      if (Date.now() - lastFocusRefreshRef.current < 20_000) return;
      lastFocusRefreshRef.current = Date.now();
      invalidateJobsListCache();
      void load(1);
    }, [load]),
  );
  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      lastFocusRefreshRef.current = Date.now();
      void load(1);
      return () => {
        invalidate();
      };
    }
    const timer = setTimeout(() => void load(1), 280);
    return () => {
      invalidate();
      clearTimeout(timer);
    };
  }, [load, invalidate]);
  const openDirectApply = useCallback(async (j: LiveJob) => {
    try {
      const url = await resolveApplication(j.id);
      if (!url) {
        Alert.alert('Listing closed', 'This role is no longer accepting applications.');
        return;
      }
      await Linking.openURL(url);
    } catch {
      Alert.alert('Unable to open', 'Could not open the official application link. Please retry.');
    }
  }, []);
  const keyExtractor = useCallback((j: LiveJob) => j.id, []);
  const onOpenJob = useCallback((id: string) => router.push(('/job/' + id) as never), []);
  const handleEndReached = useCallback(() => {
    if (busy || loadingMoreRef.current || !hasMoreRef.current || !nextPageRef.current) return;
    void load(nextPageRef.current);
  }, [busy, load]);
  const renderItem = useCallback(
    ({ item: j }: { item: LiveJob }) => (
      <JobListCard
        job={j}
        matchScore={cardMatch(j)}
        isSaved={savedIdSet.has(j.id)}
        onOpen={onOpenJob}
        onApply={openDirectApply}
        onToggleSave={toggleSave}
      />
    ),
    [openDirectApply, savedIdSet, toggleSave, cardMatch, onOpenJob],
  );
  const chip = (s: string, active: boolean, action: () => void) => (
    <Pressable
      key={s}
      accessibilityRole="button"
      onPress={action}
      style={{
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 18,
        backgroundColor: active ? C.blue : 'white',
        borderWidth: 1,
        borderColor: active ? C.blue : C.slateBorder,
      }}
    >
      <Text style={[ui.link, { color: active ? 'white' : C.navy, fontSize: 12 }]}>{s}</Text>
    </Pressable>
  );
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: C.canvas }} edges={['top']}>
      <BrandHeader />
      <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 9 }}>
        <View style={[ui.row, { justifyContent: 'space-between' }]}>
          <Text style={ui.heading}>Jobs &amp; Hiring</Text>
          {chip('Filters', filters, () => expand(!filters))}
        </View>
        <TextInput
          style={ui.field}
          placeholder="Search jobs, skills or companies"
          value={q}
          onChangeText={type}
          returnKeyType="search"
        />
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 6 }}
        >
          {categories.map((v) =>
            chip(v, v === category, () => {
              if (v === 'Saved Jobs') return router.push(user ? '/saved' : '/auth');
              choose(v);
              if (v === 'Companies') {
                expand(true);
                order('Company');
              } else {
                employer('');
                order('Newest');
              }
            }),
          )}
        </ScrollView>
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 6 }}
        >
          {regions.map((r) => chip(r.label, region === r.key, () => setRegion(r.key)))}
        </ScrollView>
        {filters && (
          <View style={{ gap: 6 }}>
            <View style={ui.row}>
              <TextInput
                style={[ui.field, { flex: 1 }]}
                placeholder="Enter city or location"
                value={location}
                onChangeText={city}
              />
              <TextInput
                style={[ui.field, { flex: 1 }]}
                placeholder="Search companies"
                value={company}
                onChangeText={employer}
              />
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 5 }}>
              {['Newest', 'Company', 'Salary'].map((s) => chip(s, s === sort, () => order(s)))}
              {chip('Pay listed', pay, () => salary(!pay))}
              {chip('Full time', !!kind, () => setKind(kind ? '' : 'full'))}
              {chip('Clear', false, () => {
                type('');
                employer('');
                city('');
                salary(false);
                setKind('');
                setRegion('all');
                order('Newest');
                choose(categories[0]);
              })}
            </ScrollView>
          </View>
        )}
        <Text style={ui.muted}>
          {busy
            ? 'Checking live jobs...'
            : error
              ? 'Unable to load openings right now'
              : total.toLocaleString('en-IN') + ' openings · Verified official links'}
        </Text>
      </View>
      {!!error && (
        <Pressable onPress={() => load()}>
          <Text style={{ color: C.redText, padding: 12 }}>{error}</Text>
        </Pressable>
      )}
      <FlatList
        data={items}
        keyExtractor={keyExtractor}
        initialNumToRender={7}
        maxToRenderPerBatch={6}
        updateCellsBatchingPeriod={40}
        windowSize={5}
        removeClippedSubviews={Platform.OS === 'android'}
        onEndReached={handleEndReached}
        onEndReachedThreshold={0.65}
        contentContainerStyle={{ gap: 12, padding: 16, paddingTop: 4, paddingBottom: 100 }}
        keyboardShouldPersistTaps="handled"
        refreshing={busy && !items.length}
        onRefresh={() => load(1)}
        ListEmptyComponent={
          !busy && !error ? (
            <Text style={ui.muted}>No openings match these filters. Try another location, region or category.</Text>
          ) : undefined
        }
        renderItem={renderItem}
        ListFooterComponent={
          loadingMore ? (
            <View style={{ paddingVertical: 14 }}>
              <ActivityIndicator color={C.blue} />
            </View>
          ) : loadMoreError ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                if (nextPageRef.current) void load(nextPageRef.current);
              }}
              style={{
                paddingVertical: 12,
                paddingHorizontal: 16,
                alignItems: 'center',
                borderRadius: 10,
                borderWidth: 1,
                borderColor: C.slateBorder,
                backgroundColor: 'white',
                marginTop: 4,
              }}
            >
              <Text style={{ color: C.blue, fontWeight: '600', fontSize: 13 }}>
                {loadMoreError}
              </Text>
            </Pressable>
          ) : undefined
        }
      />
      <BottomNav active="jobs" />
    </SafeAreaView>
  );
}

const JobListCard = memo(function JobListCard({
  job: j,
  matchScore,
  isSaved,
  onOpen,
  onApply,
  onToggleSave,
}: {
  job: LiveJob;
  matchScore: number | null;
  isSaved: boolean;
  onOpen: (id: string) => void;
  onApply: (job: LiveJob) => void;
  onToggleSave: (id: string) => void;
}) {
  const target = useMemo(() => resolveApplyTarget(j), [j]);
  const available = useMemo(() => verifiedJobUrl(j) && target.kind !== 'unavailable', [j, target.kind]);
  const subtitle = useMemo(
    () => [j.companyName, j.location || j.country, j.remote && !/remote/i.test(j.location || '') ? 'Remote' : ''].filter(Boolean).join(' \u00b7 '),
    [j.companyName, j.location, j.country, j.remote],
  );
  const addedText = useMemo(() => formatAddedLabel(j), [j]);
  return (
    <Pressable style={cardStyles.card} onPress={() => onOpen(j.id)}>
      <View style={cardStyles.topRow}>
        <Mark name={j.companyName} companyId={j.companyId} applyUrl={j.applyUrl} company={j.company} size={36} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={cardStyles.title} numberOfLines={2}>{j.title}</Text>
          <Text style={cardStyles.company} numberOfLines={1}>{subtitle}</Text>
        </View>
        {matchScore !== null && <MatchPill label={matchScore + '% Match'} />}
      </View>
      <SalaryLabel value={j.salaryText} country={j.country} location={j.location} />
      {!!j.skills.length && (
        <Text style={cardStyles.meta} numberOfLines={2} ellipsizeMode="tail">
          Skills: {j.skills.slice(0, 6).join(', ')}
        </Text>
      )}
      <View style={cardStyles.footerRow}>
        <Text style={cardStyles.time} numberOfLines={1}>{addedText}</Text>
        <View style={cardStyles.actions}>
          {available ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${target.label} to ${j.title}`}
              onPress={(e) => {
                e.stopPropagation?.();
                onApply(j);
              }}
              style={cardStyles.applyBtn}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
            >
              <Text style={cardStyles.applyText}>{target.label}</Text>
            </Pressable>
          ) : (
            <Text style={cardStyles.time}>Direct application link unavailable</Text>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isSaved ? 'Remove saved job' : 'Save job'}
            onPress={(e) => {
              e.stopPropagation?.();
              onToggleSave(j.id);
            }}
            style={cardStyles.bookmarkBtn}
            hitSlop={6}
          >
            <Bookmark
              size={17}
              color={isSaved ? '#2563EB' : '#0F172A'}
              fill={isSaved ? '#2563EB' : 'none'}
              strokeWidth={1.9}
            />
          </Pressable>
        </View>
      </View>
    </Pressable>
  );
});

const cardStyles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    paddingHorizontal: 13,
    paddingVertical: 12,
    gap: 8,
    shadowColor: '#0F172A',
    shadowOpacity: 0.04,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  topRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  title: { fontSize: 15.5, fontWeight: '700', color: '#0F172A', lineHeight: 20, letterSpacing: -0.2 },
  company: { fontSize: 12.5, fontWeight: '400', color: '#64748B' },
  meta: { fontSize: 12, fontWeight: '400', color: '#64748B', lineHeight: 16 },
  footerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 2 },
  time: { fontSize: 12, color: '#64748B' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  applyBtn: {
    backgroundColor: '#2563EB',
    minHeight: 36,
    paddingHorizontal: 16,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyText: { color: '#FFFFFF', fontWeight: '600', fontSize: 13.5, letterSpacing: -0.1 },
  bookmarkBtn: {
    width: 36,
    minHeight: 36,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
