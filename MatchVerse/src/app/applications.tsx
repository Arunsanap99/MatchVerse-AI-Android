import { Text } from '@/components/mv/Typography';
import { ui, Choices, Timeline, Mark } from '@/components/mv/Guide';
import { getSupabaseClient } from '@/lib/supabase';
import { router } from 'expo-router';
import { Briefcase } from 'lucide-react-native';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BrandHeader } from '@/components/mv/AppHeader';
import { BottomNav } from '@/components/mv/BottomNav';
import { StatusPill } from '@/components/mv/Primitives';
import { COLORS } from '@/constants/mockData';
import { listApplications, type ApplicationItem } from '@/lib/candidateData';
import { formatRelativeDate } from '@/lib/jobsData';
import { useAuth } from '@/providers/AuthProvider';

export default function ApplicationsScreen() {
  const { user } = useAuth();
  const [items, setItems] = useState<ApplicationItem[]>([]);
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
        setItems(await listApplications(user.id));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load applications.');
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
      .channel('applications:' + user.id)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'job_applications', filter: 'user_id=eq.' + user.id },
        () => void load(true),
      )
      .subscribe();
    return () => {
      void db.removeChannel(channel);
    };
  }, [load, user]);

  const [tab, choose] = useState(0);
  const groups = [
    items,
    items.filter((a) => ['applied', 'screening'].includes(a.status)),
    items.filter((a) => a.status === 'interview'),
    items.filter((a) => a.status === 'offer'),
  ];
  const toneFor = (s: string) =>
    s === 'offer' ? 'green' : s === 'interview' ? 'amber' : s === 'applied' ? 'blue' : 'slate';

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BrandHeader />
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
      >
        <Text style={ui.heading}>Track Applications</Text>
        <Text style={ui.muted}>Monitor your interviews and offers in real time.</Text>
        <Choices
          labels={['All', 'Active', 'Interviews', 'Offers'].map(
            (x, i) => x + ' (' + groups[i].length + ')',
          )}
          index={tab}
          onChange={choose}
        />
        {error ? <Text style={styles.err}>{error}</Text> : null}
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={COLORS.blue} size="large" />
          </View>
        ) : groups[tab].length === 0 ? (
          <View style={styles.center}>
            <Briefcase size={28} color={COLORS.slateText} />
            <Text style={styles.emptyTitle}>No tracked applications yet</Text>
            <Text style={styles.sub}>
              Applications appear only when you explicitly mark a job as applied.
            </Text>
            <Pressable style={styles.cta} onPress={() => router.push('/matches')}>
              <Text style={styles.ctaText}>Browse Live Jobs</Text>
            </Pressable>
          </View>
        ) : (
          groups[tab].map((app) => (
            <Pressable
              key={app.id}
              style={styles.card}
              onPress={() =>
                router.push(app.status === 'offer' ? `/offer/${app.id}` : `/application/${app.id}`)
              }
            >
              <View style={styles.row}>
                <Mark name={app.jobs?.company_name || 'Job'} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.title}>{app.jobs?.title ?? 'Role'}</Text>
                  <Text style={styles.sub}>{app.jobs?.company_name ?? 'Company'}</Text>
                </View>
                <StatusPill
                  label={app.status[0].toUpperCase() + app.status.slice(1)}
                  tone={toneFor(app.status)}
                />
              </View>
              <Timeline stage={app.status} />
              <Text style={styles.meta}>
                Updated {formatRelativeDate(app.updated_at)}
                {app.applied_at ? ` • Applied ${new Date(app.applied_at).toLocaleDateString()}` : ''}
              </Text>
              <View
                style={{ backgroundColor: COLORS.blue, borderRadius: 8, padding: 11, alignItems: 'center' }}
              >
                <Text style={{ fontWeight: '600', color: 'white' }}>
                  {app.status === 'offer'
                    ? 'View Offer & Terms'
                    : app.status === 'interview'
                      ? 'View Details & Prep'
                      : 'Track Progress'}
                </Text>
              </View>
            </Pressable>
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
  sub: { fontSize: 12.5, color: COLORS.slateText },
  err: { fontSize: 12.5, color: COLORS.redText },
  cta: {
    backgroundColor: COLORS.blue,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
    marginTop: 6,
  },
  ctaText: { color: COLORS.white, fontWeight: '700', fontSize: 13 },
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
    gap: 8,
  },
  row: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  title: { fontSize: 14.5, fontWeight: '700', color: COLORS.navy },
  meta: { fontSize: 11.5, color: COLORS.slateText },
});
