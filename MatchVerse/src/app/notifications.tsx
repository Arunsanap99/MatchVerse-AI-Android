import { Text } from '@/components/mv/Typography';
import { ui, Choices } from '@/components/mv/Guide';
import { getSupabaseClient } from '@/lib/supabase';
import { router, useFocusEffect } from 'expo-router';
import { Bell, CalendarDays, CheckSquare, Sparkles, Square, ClipboardCheck, Trash2 } from 'lucide-react-native';
import React, { useCallback, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { BottomNav } from '@/components/mv/BottomNav';
import { COLORS } from '@/constants/mockData';
import {
  listNotifications,
  markNotificationRead,
  subscribeToNotifications,
  type NotificationItem,
} from '@/lib/candidateData';
import { formatRelativeDate } from '@/lib/jobsData';
import { useAuth } from '@/providers/AuthProvider';

export default function NotificationsScreen() {
  const { user } = useAuth();
  const [tab, choose] = useState(0);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deletingIds, setDeletingIds] = useState<string[]>([]);

  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const sequence = useRef(0);
  const load = useCallback(
    async (refresh = false, quiet = false) => {
      const request = ++sequence.current;
      if (!user) {
        setItems([]);
        setLoading(false);
        return;
      }
      if (refresh) setRefreshing(true);
      else if (!quiet) setLoading(true);
      setError(null);
      try {
        const rows = await listNotifications(user.id);
        if (sequence.current === request) setItems(rows);
      } catch (err) {
        if (sequence.current === request && !quiet)
          setError(err instanceof Error ? err.message : 'Unable to load notifications.');
      } finally {
        if (sequence.current === request) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [user],
  );

  useFocusEffect(
    useCallback(() => {
      if (!user) return;
      let live = true;
      const reconcile = () => {
        if (live && AppState.currentState === 'active') void load(false, true);
      };
      const stop = subscribeToNotifications(user.id, (incoming) => {
        if (!live) return;
        sequence.current++;
        setItems((prev) =>
          prev.some((n) => n.id === incoming.id) ? prev : [incoming, ...prev].slice(0, 50),
        );
        reconcile();
      });
      const wake = AppState.addEventListener('change', (state) => {
        if (state === 'active') reconcile();
      });
      const timer = setInterval(reconcile, 60000);
      void load();
      return () => {
        live = false;
        sequence.current++;
        stop();
        wake.remove();
        clearInterval(timer);
      };
    }, [load, user]),
  );

  const handleMarkRead = async (notif: NotificationItem) => {
    if (notif.kind === 'system' && notif.title === 'New support reply') router.push('/help');
    else if (notif.kind === 'application') router.push('/applications');
    else if (notif.kind === 'interview') router.push('/interview-schedule');
    else if (notif.job_id) router.push(('/job/' + notif.job_id) as import('expo-router').Href);
    if (!user || notif.read) return;
    setItems((prev) => prev.map((x) => (x.id === notif.id ? { ...x, read: true } : x)));
    await markNotificationRead(user.id, notif.id).catch(() => {
      void load(true);
    });
  };

  const handleDeleteOne = (notif: NotificationItem) => {
    if (!user || deletingIds.includes(notif.id)) return;
    Alert.alert('Delete notification?', `Remove "${notif.title}" permanently?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setDeletingIds((ids) => [...ids, notif.id]);
            const prev = items;
            setItems((list) => list.filter((n) => n.id !== notif.id));
            setSelectedIds((ids) => ids.filter((x) => x !== notif.id));
            const { error: delErr } = await getSupabaseClient()
              .from('notifications')
              .delete()
              .eq('user_id', user.id)
              .eq('id', notif.id);
            setDeletingIds((ids) => ids.filter((x) => x !== notif.id));
            if (delErr) {
              setItems(prev);
              setError('Unable to delete notification.');
            }
          })();
        },
      },
    ]);
  };

  const handleDeleteSelected = () => {
    if (!user || !selectedIds.length) return;
    const targets = [...selectedIds];
    Alert.alert('Delete selected?', `Delete ${targets.length} selected notification(s)?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            const prev = items;
            setItems((list) => list.filter((n) => !targets.includes(n.id)));
            setSelectedIds([]);
            setSelectMode(false);
            const { error: delErr } = await getSupabaseClient()
              .from('notifications')
              .delete()
              .eq('user_id', user.id)
              .in('id', targets);
            if (delErr) {
              setItems(prev);
              setError('Unable to delete selected notifications.');
            }
          })();
        },
      },
    ]);
  };

  const handleClearAll = () => {
    if (!user || items.length === 0) return;
    Alert.alert('Clear notifications', `Delete all ${items.length} notification(s)?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete all',
        style: 'destructive',
        onPress: async () => {
          const prev = items;
          setItems([]);
          setSelectedIds([]);
          setSelectMode(false);
          const { error: delErr } = await getSupabaseClient()
            .from('notifications')
            .delete()
            .eq('user_id', user.id);
          if (delErr) {
            setItems(prev);
            setError('Unable to clear notifications.');
          }
        },
      },
    ]);
  };

  const shown = items.filter(
    (n) =>
      !tab ||
      (tab === 1
        ? n.kind === 'interview'
        : tab === 2
          ? n.kind === 'job_match'
          : ['system', 'application'].includes(n.kind)),
  );
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BackHeader
        title="Notifications"
        right={
          <Pressable
            onPress={async () => {
              if (!user) return;
              const ids = items.filter((n) => !n.read).map((n) => n.id);

              const result = await getSupabaseClient()
                .from('notifications')
                .update({ read: true })
                .eq('user_id', user.id)
                .eq('read', false);
              if (result.error) setError('Unable to mark notifications read');
              else setItems((list) => list.map((n) => (ids.includes(n.id) ? { ...n, read: true } : n)));
            }}
          >
            <Text style={ui.link}>Mark all read</Text>
          </Pressable>
        }
      />
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
      >
        <View style={[ui.row, { justifyContent: 'space-between' }]}>
          <Pressable onPress={() => router.push('/job-alerts')}>
            <Text style={ui.link}>Notification preferences</Text>
          </Pressable>
          {items.length > 0 && (
            <View style={{ flexDirection: 'row', gap: 14, alignItems: 'center' }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setSelectMode((v) => !v);
                  setSelectedIds([]);
                }}
              >
                <Text style={ui.link}>{selectMode ? 'Done' : 'Select'}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={handleClearAll}>
                <Text style={[ui.link, { color: COLORS.redText }]}>Delete all</Text>
              </Pressable>
            </View>
          )}
        </View>
        {selectMode && (
          <View style={[ui.row, { justifyContent: 'space-between', backgroundColor: '#EFF6FF', padding: 10, borderRadius: 10 }]}>
            <Text style={{ fontSize: 12.5, fontWeight: '600', color: COLORS.navy }}>
              {selectedIds.length} selected
            </Text>
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <Pressable onPress={() => setSelectedIds(shown.map((n) => n.id))}>
                <Text style={{ fontSize: 12.5, fontWeight: '700', color: COLORS.blue }}>Select all</Text>
              </Pressable>
              {selectedIds.length > 0 && (
                <Pressable onPress={handleDeleteSelected}>
                  <Text style={{ fontSize: 12.5, fontWeight: '700', color: COLORS.redText }}>Delete</Text>
                </Pressable>
              )}
            </View>
          </View>
        )}
        <Choices
          labels={[
            `All (${items.length})`,
            `Interviews (${items.filter((n) => n.kind === 'interview').length})`,
            `Matches (${items.filter((n) => n.kind === 'job_match').length})`,
            `Updates (${items.filter((n) => ['system', 'application'].includes(n.kind)).length})`,
          ]}
          index={tab}
          onChange={choose}
        />
        {error ? <Text style={styles.err}>{error}</Text> : null}
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={COLORS.blue} size="large" />
          </View>
        ) : shown.length === 0 ? (
          <View style={styles.center}>
            <Bell size={28} color={COLORS.slateText} />
            <Text style={styles.emptyTitle}>All caught up</Text>
            <Text style={styles.sub}>Job match alerts and interview reminders appear here live.</Text>
          </View>
        ) : (
          shown.map((n, i) => (
            <React.Fragment key={n.id}>
              {(!i ||
                new Date(shown[i - 1].created_at).toDateString() !==
                  new Date(n.created_at).toDateString()) && (
                <Text style={ui.muted}>{new Date(n.created_at).toLocaleDateString()}</Text>
              )}
              <Pressable
                key={n.id}
                style={[
                  styles.card,
                  !n.read && styles.unreadCard,
                  selectedIds.includes(n.id) && { borderColor: COLORS.blue, backgroundColor: '#F8FAFF' },
                ]}
                onPress={() => (selectMode ? toggleSelect(n.id) : void handleMarkRead(n))}
              >
                <View style={ui.row}>
                  {selectMode && (
                    <View style={{ paddingRight: 2 }}>
                      {selectedIds.includes(n.id) ? (
                        <CheckSquare size={20} color={COLORS.blue} />
                      ) : (
                        <Square size={20} color={COLORS.slateText} />
                      )}
                    </View>
                  )}
                  <View
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 17,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: COLORS.blueSoft,
                    }}
                  >
                    {React.createElement(
                      n.kind === 'interview'
                        ? CalendarDays
                        : n.kind === 'job_match'
                          ? Sparkles
                          : n.kind === 'application'
                            ? ClipboardCheck
                            : Bell,
                      { size: 17, color: COLORS.blue },
                    )}
                  </View>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={styles.title}>{n.title}</Text>
                    {n.body ? <Text style={styles.body}>{n.body}</Text> : null}
                    <Text style={styles.meta}>{formatRelativeDate(n.created_at)}</Text>
                  </View>
                  {!n.read && (
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: COLORS.blue }} />
                  )}
                  {!selectMode && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Delete notification"
                      disabled={deletingIds.includes(n.id)}
                      hitSlop={10}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        handleDeleteOne(n);
                      }}
                      style={{ padding: 4, opacity: deletingIds.includes(n.id) ? 0.4 : 1 }}
                    >
                      <Trash2 size={16} color={COLORS.redText} />
                    </Pressable>
                  )}
                </View>
              </Pressable>
            </React.Fragment>
          ))
        )}
      </ScrollView>
      <BottomNav active="neutral" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  scroll: { padding: 16, gap: 10, paddingBottom: 28 },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    gap: 8,
    paddingHorizontal: 20,
  },
  emptyTitle: { fontSize: 15, fontWeight: '800', color: COLORS.navy },
  sub: { fontSize: 12.5, color: COLORS.slateText, textAlign: 'center' },
  err: { fontSize: 12.5, color: COLORS.redText },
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
    gap: 4,
  },
  unreadCard: { borderColor: COLORS.blueBorder, backgroundColor: '#FBFDFF' },
  title: { fontSize: 14, fontWeight: '700', color: COLORS.navy },
  body: { fontSize: 12.5, color: COLORS.slateDark, lineHeight: 18 },
  meta: { fontSize: 11, color: COLORS.slateText, marginTop: 2 },
});
