import { SalaryLabel } from '@/components/mv/SalaryLabel';
import { useCallback, useEffect, useState, useRef } from 'react';
import { View, Pressable, ScrollView, FlatList, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Text, TextInput } from '@/components/mv/Typography';
import { BottomNav } from '@/components/mv/BottomNav';
import { BrandHeader } from '@/components/mv/AppHeader';
import { ui, Mark, Tags } from '@/components/mv/Guide';
import { verifiedJobUrl, fetchPublishedJobs, formatRelativeDate, type LiveJob } from '@/lib/jobsData';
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
export default function Jobs() {
  const params = useLocalSearchParams<{ category: string; q: string; company: string }>();
  const { user } = useAuth();
  const [category, choose] = useState(params.category || categories[0]),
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
    [category, q, company, location, sort, pay, kind],
  );
  const invalidate = useCallback(() => {
    sequence.current++;
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 280);
    return () => {
      invalidate();
      clearTimeout(timer);
    };
  }, [load, invalidate]);
  const chip = (s: string, active: boolean, action: () => void) => (
    <Pressable
      key={s}
      accessibilityRole="button"
      onPress={action}
      style={{
        padding: 10,
        borderRadius: 18,
        backgroundColor: active ? C.blue : 'white',
        borderWidth: 1,
        borderColor: active ? C.blue : C.slateBorder,
      }}
    >
      <Text style={[ui.link, { color: active ? 'white' : C.navy }]}>{s}</Text>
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
            <ScrollView horizontal contentContainerStyle={{ gap: 5 }}>
              {['Newest', 'Company', 'Salary'].map((s) => chip(s, s === sort, () => order(s)))}
              {chip('Pay listed', pay, () => salary(!pay))}
              {chip('Full time', !!kind, () => setKind(kind ? '' : 'full'))}
              {chip('Clear', false, () => {
                type('');
                employer('');
                city('');
                salary(false);
                setKind('');
                order('Newest');
                choose(categories[0]);
              })}
            </ScrollView>
          </View>
        )}
        <Text style={ui.muted}>
          {busy ? 'Checking live jobs...' : total + ' openings'} - No resume required
        </Text>
      </View>
      {error && (
        <Pressable onPress={() => load()}>
          <Text style={{ color: C.redText, padding: 12 }}>{error}</Text>
        </Pressable>
      )}
      <FlatList
        data={items}
        keyExtractor={(j) => j.id}
        contentContainerStyle={{ gap: 12, padding: 16, paddingTop: 2 }}
        keyboardShouldPersistTaps="handled"
        refreshing={busy && !items.length}
        onRefresh={() => load()}
        ListEmptyComponent={
          !busy && !error ? (
            <Text style={ui.muted}>No openings match these filters. Try another location or category.</Text>
          ) : undefined
        }
        renderItem={({ item: j }) => (
          <Pressable style={ui.box} onPress={() => router.push(('/job/' + j.id) as never)}>
            <View style={ui.row}>
              <Mark name={j.companyName} />
              <View style={{ flex: 1 }}>
                <Text style={ui.title}>{j.title}</Text>
                <Text style={ui.muted}>{j.companyName}</Text>
              </View>
            </View>
            <Text style={ui.muted}>
              {[j.location, j.remote ? 'Remote' : '', j.employmentType, j.experienceLevel]
                .filter(Boolean)
                .join(' | ') || 'See employer details'}
            </Text>
            <SalaryLabel value={j.salaryText} />
            {!!j.skills.length && <Tags items={j.skills.slice(0, 4)} />}
            <View style={[ui.row, { justifyContent: 'space-between' }]}>
              <Text style={ui.muted}>{j.postedAt ? formatRelativeDate(j.postedAt) : 'Date unavailable'}</Text>
              <Text style={ui.link}>{verifiedJobUrl(j)?'View & apply':'Application unavailable'}</Text>
            </View>
          </Pressable>
        )}
        ListFooterComponent={
          busy ? (
            <ActivityIndicator color={C.blue} />
          ) : items.length < total ? (
            <Pressable style={ui.box} onPress={() => void load(items.length)}>
              <Text style={ui.link}>Load more</Text>
            </Pressable>
          ) : undefined
        }
      />
      <BottomNav active="jobs" />
    </SafeAreaView>
  );
}
