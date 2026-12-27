import {FeatureGate} from '@/providers/ConfigProvider';
import { Text } from '@/components/mv/Typography';
import { ui, Choices, Timeline, Mark } from '@/components/mv/Guide';
import { getSupabaseClient } from '@/lib/supabase';
import { router } from 'expo-router';
import { Briefcase, CheckSquare, Square, Trash2 } from 'lucide-react-native';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BrandHeader } from '@/components/mv/AppHeader';
import { BottomNav } from '@/components/mv/BottomNav';
import { StatusPill } from '@/components/mv/Primitives';
import { COLORS } from '@/constants/mockData';
import {
  deleteApplication,
  deleteApplications,
  listApplications,
  upsertApplication,
  type ApplicationItem,
} from '@/lib/candidateData';
import { formatRelativeDate } from '@/lib/jobsData';
import { useAuth } from '@/providers/AuthProvider';

export default function GuardedScreen(){return <FeatureGate name="tracker"><ApplicationsScreen /></FeatureGate>}
function ApplicationsScreen() {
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
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [undoItems, setUndoItems] = useState<ApplicationItem[]>([]);

  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const removeOne = (app: ApplicationItem) => {
    if (!user) return;
    Alert.alert('Remove tracked job', `Remove "${app.jobs?.title ?? 'this job'}" from your tracker?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await deleteApplication(user.id, app.id);
              setUndoItems([app]);
              setItems((prev) => prev.filter((x) => x.id !== app.id));
            } catch (e) {
              Alert.alert('Error', e instanceof Error ? e.message : 'Unable to delete application.');
            }
          })();
        },
      },
    ]);
  };

  const removeSelected = () => {
    if (!user || !selectedIds.length) return;
    const toRemove = items.filter((x) => selectedIds.includes(x.id));
    Alert.alert('Remove selected', `Remove ${selectedIds.length} tracked applications?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete All',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await deleteApplications(user.id, selectedIds);
              setUndoItems(toRemove);
              setItems((prev) => prev.filter((x) => !selectedIds.includes(x.id)));
              setSelectedIds([]);
              setSelectMode(false);
            } catch (e) {
              Alert.alert('Error', e instanceof Error ? e.message : 'Unable to delete selected.');
            }
          })();
        },
      },
    ]);
  };

  const handleUndo = async () => {
    if (!user || !undoItems.length) return;
    const restore = undoItems;
    setUndoItems([]);
    try {
      await Promise.all(
        restore.map((a) => upsertApplication(user.id, a.job_id, a.status, a.notes ?? undefined)),
      );
      await load(true);
    } catch {
      Alert.alert('Undo failed', 'Could not restore removed records.');
    }
  };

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
        contentContainerStyle={[styles.scroll, { paddingBottom: 96 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
      >
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <View style={{ flex: 1 }}>
            <Text style={ui.heading}>Track Applications</Text>
            <Text style={ui.muted}>Monitor your interviews and offers in real time.</Text>
          </View>
          {items.length > 0 && (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setSelectMode(!selectMode);
                setSelectedIds([]);
              }}
              style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10, backgroundColor: selectMode ? COLORS.blue : '#EFF6FF' }}
            >
              <Text style={{ fontWeight: '700', fontSize: 12, color: selectMode ? 'white' : COLORS.blue }}>
                {selectMode ? 'Done' : 'Select'}
              </Text>
            </Pressable>
          )}
        </View>
        {selectMode && (
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#EFF6FF', padding: 10, borderRadius: 10 }}>
            <Text style={{ fontSize: 12.5, fontWeight: '600', color: COLORS.navy }}>
              {selectedIds.length} selected
            </Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Pressable onPress={() => setSelectedIds(groups[tab].map((x) => x.id))}>
                <Text style={{ fontSize: 12.5, fontWeight: '700', color: COLORS.blue }}>Select All</Text>
              </Pressable>
              {selectedIds.length > 0 && (
                <Pressable onPress={removeSelected}>
                  <Text style={{ fontSize: 12.5, fontWeight: '700', color: COLORS.redText }}>Delete</Text>
                </Pressable>
              )}
            </View>
          </View>
        )}
        {undoItems.length > 0 && (
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#0F172A', padding: 12, borderRadius: 10 }}>
            <Text style={{ color: 'white', fontSize: 12.5 }}>
              Removed {undoItems.length} {undoItems.length === 1 ? 'application' : 'applications'}
            </Text>
            <Pressable onPress={() => void handleUndo()}>
              <Text style={{ color: '#2DD4BF', fontWeight: '700', fontSize: 12.5 }}>UNDO</Text>
            </Pressable>
          </View>
        )}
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
          groups[tab].map((app) => {
            const checked = selectedIds.includes(app.id);
            return (
              <Pressable
                key={app.id}
                style={[styles.card, checked && { borderColor: COLORS.blue, backgroundColor: '#F8FAFF' }]}
                onPress={() =>
                  selectMode
                    ? toggleSelect(app.id)
                    : router.push(app.status === 'offer' ? `/offer/${app.id}` : `/application/${app.id}`)
                }
              >
                <View style={styles.row}>
                  {selectMode && (
                    <View style={{ paddingTop: 4 }}>
                      {checked ? <CheckSquare size={20} color={COLORS.blue} /> : <Square size={20} color={COLORS.slateText} />}
                    </View>
                  )}
                  <Mark name={app.jobs?.company_name || 'Job'} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.title}>{app.jobs?.title ?? 'Role'}</Text>
                    <Text style={styles.sub}>{app.jobs?.company_name ?? 'Company'}</Text>
                  </View>
                  <StatusPill
                    label={app.status[0].toUpperCase() + app.status.slice(1)}
                    tone={toneFor(app.status)}
                  />
                  {!selectMode && (
                    <Pressable
                      accessibilityLabel="Remove tracked job"
                      hitSlop={8}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        removeOne(app);
                      }}
                      style={{ padding: 4 }}
                    >
                      <Trash2 size={16} color={COLORS.redText} />
                    </Pressable>
                  )}
                </View>
                <Timeline stage={app.status} />
                <Text style={styles.meta}>
                  Updated {formatRelativeDate(app.updated_at)}
                  {app.applied_at ? ` • Applied ${new Date(app.applied_at).toLocaleDateString()}` : ''}
                </Text>
                {!selectMode && (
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
                )}
              </Pressable>
            );
          })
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
