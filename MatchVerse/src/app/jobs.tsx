import { SalaryLabel } from '@/components/mv/SalaryLabel';
import { useCallback, useEffect, useState, useRef } from 'react';
import { View, Pressable, ScrollView, FlatList, ActivityIndicator, Linking, Alert, Platform } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Text, TextInput } from '@/components/mv/Typography';
import { BottomNav } from '@/components/mv/BottomNav';
import { BrandHeader } from '@/components/mv/AppHeader';
import { ui, Mark, Tags } from '@/components/mv/Guide';
import { verifiedJobUrl, resolveApplication, fetchPublishedJobs, formatRelativeDate, type LiveJob } from '@/lib/jobsData';
import { COLORS as C } from '@/constants/mockData';
import { useAuth } from '@/providers/AuthProvider';
const categories = [
  'All Jobs',
  'Latest Hiring',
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
const formatMeta = (j: LiveJob) => {
  const emp = j.employmentType ? j.employmentType.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '';
  const exp = j.experienceLevel ? j.experienceLevel.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '';
  const loc = [j.location, j.country && !j.location?.toLowerCase().includes(j.country.toLowerCase()) ? j.country : '']
    .filter(Boolean)
    .join(', ');
  return [loc, j.remote ? 'Remote' : '', emp, exp].filter(Boolean).join(' · ') || 'See employer details';
};
export default function Jobs() {
  const params = useLocalSearchParams<{ category: string; q: string; company: string }>();
  const { user } = useAuth();
  const [category, choose] = useState(params.category || categories[0]),
    [region, setRegion] = useState<'all' | 'india' | 'international' | 'remote'>('all'),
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
    [total, count] = useState(0);
  const sequence = useRef(0);
  const load = useCallback(
    async (offset = 0) => {
      const seq = ++sequence.current;
      setBusy(true);
      fail('');
      try {
        const r = await fetchPublishedJobs({
          category,
          region,
          q,
          company,
          location,
          sort,
          pay,
          kind,
          offset,
          limit: 25,
        });
        if (seq === sequence.current) {
          list((old) => (offset ? [...old, ...r.items] : r.items));
          count(r.total);
        }
      } catch {
        if (seq === sequence.current) fail('Jobs could not load. Check your connection and retry.');
      } finally {
        if (seq === sequence.current) setBusy(false);
      }
    },
    [category, region, q, company, location, sort, pay, kind],
  );
  const invalidate = useCallback(() => {
    sequence.current++;
  }, []);
  const hasMountedRef = useRef(false);
  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      void load();
      return () => {
        invalidate();
      };
    }
    const timer = setTimeout(() => void load(), 280);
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
  const renderItem = useCallback(
    ({ item: j }: { item: LiveJob }) => {
      const available = verifiedJobUrl(j);
      return (
        <Pressable
          style={[
            ui.box,
            {
              borderRadius: 12,
              borderColor: '#E5E7EB',
              paddingHorizontal: 16,
              paddingVertical: 14,
              gap: 10,
              shadowColor: '#0F172A',
              shadowOpacity: 0.04,
              shadowRadius: 6,
              shadowOffset: { width: 0, height: 2 },
              elevation: 1,
            },
          ]}
          onPress={() => router.push(('/job/' + j.id) as never)}
        >
          <View style={[ui.row, { alignItems: 'flex-start', gap: 11 }]}>
            <Mark name={j.companyName} size={40} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontSize: 15.5, fontWeight: '700', color: '#0F172A', lineHeight: 20, letterSpacing: -0.2 }} numberOfLines={2}>{j.title}</Text>
              <Text style={{ fontSize: 12.5, fontWeight: '400', color: '#64748B' }} numberOfLines={1}>{j.companyName}</Text>
            </View>
          </View>
          <Text style={{ fontSize: 12, fontWeight: '400', color: '#64748B', lineHeight: 16 }} numberOfLines={2}>{formatMeta(j)}</Text>
          <SalaryLabel value={j.salaryText} />
          {!!j.skills.length && <Tags items={j.skills.slice(0, 4)} />}
          <View style={[ui.row, { justifyContent: 'space-between', marginTop: 2 }]}>
            <Text style={{ fontSize: 12, color: '#64748B' }}>{j.postedAt ? formatRelativeDate(j.postedAt) : 'Recent'}</Text>
            {available ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Apply Now to ${j.title}`}
                onPress={(e) => {
                  e.stopPropagation?.();
                  void openDirectApply(j);
                }}
                style={({ pressed }) => ({
                  backgroundColor: '#2563EB',
                  height: 34,
                  paddingHorizontal: 16,
                  borderRadius: 8,
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: pressed ? 0.88 : 1,
                })}
              >
                <Text style={{ color: 'white', fontWeight: '600', fontSize: 13, letterSpacing: -0.1 }}>Apply Now</Text>
              </Pressable>
            ) : (
              <Text style={[ui.muted, { fontSize: 12 }]}>Application unavailable</Text>
            )}
          </View>
        </Pressable>
      );
    },
    [openDirectApply],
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
          {busy ? 'Checking live jobs...' : total.toLocaleString('en-IN') + ' openings'} · Verified official links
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
        initialNumToRender={10}
        maxToRenderPerBatch={10}
        windowSize={7}
        removeClippedSubviews={Platform.OS === 'android'}
        contentContainerStyle={{ gap: 12, padding: 16, paddingTop: 4, paddingBottom: 100 }}
        keyboardShouldPersistTaps="handled"
        refreshing={busy && !items.length}
        onRefresh={() => load()}
        ListEmptyComponent={
          !busy && !error ? (
            <Text style={ui.muted}>No openings match these filters. Try another location, region or category.</Text>
          ) : undefined
        }
        renderItem={renderItem}
        ListFooterComponent={
          busy ? (
            <ActivityIndicator color={C.blue} />
          ) : items.length < total ? (
            <Pressable style={[ui.box, { alignItems: 'center' }]} onPress={() => void load(items.length)}>
              <Text style={ui.link}>Load more openings</Text>
            </Pressable>
          ) : undefined
        }
      />
      <BottomNav active="jobs" />
    </SafeAreaView>
  );
}
