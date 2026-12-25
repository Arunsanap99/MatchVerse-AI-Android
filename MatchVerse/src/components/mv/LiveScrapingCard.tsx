import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  AlertTriangle,
  CheckCircle2,
  Maximize2,
  Minimize2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
  Terminal,
} from 'lucide-react-native';
import { Text, TextInput } from '@/components/mv/Typography';
import { COLORS } from '@/constants/mockData';
import { isAdminApiConfigured, request, type Data } from '@/lib/adminNative';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';

interface LogEntry {
  id: number;
  timestamp: string;
  sourceId: string;
  sourceName: string;
  scanRunId: string | null;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export function LiveScrapingCard({ onChanged }: { onChanged?: () => void }) {
  const [control, setControl] = useState<Data | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [runs, setRuns] = useState<Data[]>([]);
  const [sourceStats, setSourceStats] = useState({ total: 126, enabled: 0, disabled: 0, blocked: 0 });
  const [busy, setBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [rtConnected, setRtConnected] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [logPaused, setLogPaused] = useState(false);
  const [logLevel, setLogLevel] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [logQuery, setLogQuery] = useState('');
  const [clearedAfterId, setClearedAfterId] = useState(0);
  const [terminalFull, setTerminalFull] = useState(false);
  const [noticeDialog, setNoticeDialog] = useState<{ title: string; body: string; isError?: boolean } | null>(null);
  const logScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const fullScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const startedAtRef = useRef<number | null>(null);

  const loadAll = useCallback(async (quiet = false) => {
    if (!quiet) setBusy(true);
    try {
      const [c, scanData, logData, cat, srcs] = await Promise.all([
        request('scans/control'),
        request('scans'),
        request('scans/logs?limit=120').catch(() => ({ items: [] })),
        request('catalog').catch(() => ({ total: 126, items: [] })),
        request('sources').catch(() => ({ items: [] })),
      ]);
      setControl(c);
      setRuns(Array.isArray(scanData.runs) ? scanData.runs : []);
      setLogs(Array.isArray(logData.items) ? logData.items : []);
      const items = Array.isArray(srcs.items) ? srcs.items : [];
      const catItems = Array.isArray(cat.items) ? cat.items : [];
      setSourceStats({
        total: cat.total || items.length || 126,
        enabled: items.filter((s: Data) => s.enabled).length,
        disabled: items.filter((s: Data) => !s.enabled).length,
        blocked: catItems.filter((s: Data) => !s.available).length,
      });
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load live scraping status.');
    } finally {
      if (!quiet) setBusy(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  // Adaptive polling: 6s while scanning, 25s while idle; skip when app is backgrounded
  const isRunning = !!control && ['running', 'queued', 'verifying'].includes(String(control.phase));
  useEffect(() => {
    if (isRunning && !startedAtRef.current) startedAtRef.current = Date.now();
    if (!isRunning) {
      startedAtRef.current = null;
      setElapsed(0);
    }
    const pollTimer = setInterval(() => {
      if (AppState.currentState === 'active') void loadAll(true);
    }, isRunning ? 6000 : 25000);
    const clockTimer = isRunning
      ? setInterval(() => {
          if (startedAtRef.current) setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000));
        }, 1000)
      : null;
    return () => {
      clearInterval(pollTimer);
      if (clockTimer) clearInterval(clockTimer);
    };
  }, [isRunning, loadAll]);

  // Supabase Realtime updates on scan_control & scan_runs
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    const sb = getSupabaseClient();
    const channel = sb
      .channel('mv-admin-live-scraping')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'scan_control' }, (payload) => {
        if (payload.new) setControl(payload.new as Data);
        void loadAll(true);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'scan_runs' }, () => {
        void loadAll(true);
        onChanged?.();
      })
      .subscribe((status) => {
        setRtConnected(status === 'SUBSCRIBED');
      });
    return () => {
      void sb.removeChannel(channel);
    };
  }, [loadAll, onChanged]);

  async function runAction(key: string, label: string, path: string, method = 'POST', body?: Data) {
    setActionBusy(key);
    if (['all', 'retry', 'hiredoor'].includes(key)) setTerminalFull(true);
    try {
      const res = await request(path, method, body);
      if (path === 'scans/revalidate' && res.summary) {
        setNoticeDialog({
          title: 'Official Links Verified',
          body: `${res.summary.liveOk} verified of ${res.summary.totalChecked} checked · ${res.summary.expiredDead} expired`,
        });
      } else if (path === 'scans/expire') {
        setNoticeDialog({
          title: 'Expiry Sweep Complete',
          body: `${res.expired ?? 0} stale jobs marked expired.`,
        });
      } else if (path === 'hiredoor/discover') {
        setNoticeDialog({
          title: 'HireDoor Public Discovery',
          body: `Discovered: ${res.discovered ?? 0} · Official ATS matched: ${res.matched ?? 0} · Unresolved: ${res.unresolved ?? 0} · Rejected: ${res.rejected ?? 0}`,
        });
      } else if (key !== 'all' && key !== 'retry') {
        setNoticeDialog({ title: 'Action Accepted', body: label });
      }
      await loadAll(true);
      onChanged?.();
    } catch (e) {
      setNoticeDialog({
        title: 'Action Failed',
        body: e instanceof Error ? e.message : 'Check connection and retry.',
        isError: true,
      });
    } finally {
      setActionBusy(null);
    }
  }

  const recent = runs.slice(0, 12);
  const totFetched = recent.reduce((a, r) => a + (Number(r.jobs_fetched) || 0), 0);
  const totInserted = recent.reduce((a, r) => a + (Number(r.jobs_inserted) || 0), 0);
  const totUpdated = recent.reduce((a, r) => a + (Number(r.jobs_updated) || 0), 0);
  const totDupes = recent.reduce((a, r) => a + (Number(r.meta?.duplicates) || 0), 0);
  const totRejected = recent.reduce(
    (a, r) => a + (Number(r.meta?.rejectedUrls) || 0) + (Number(r.meta?.invalidRows) || 0),
    0,
  );
  const progress =
    control && Number(control.total) > 0
      ? Math.min(100, Math.round((Number(control.completed || 0) / Number(control.total)) * 100))
      : 0;
  const failedList: string[] = Array.isArray(control?.failed) ? control.failed : [];

  return (
    <View style={st.wrap}>
      {/* Live Status Header */}
      <View style={st.heroCard}>
        <View style={st.heroTop}>
          <View style={{ flex: 1 }}>
            <View style={st.badgeRow}>
              {(() => {
                const online = isAdminApiConfigured && !error;
                const badge = !online ? 'OFFLINE' : rtConnected ? 'REALTIME LIVE' : 'SYNCING';
                const dotColor = !online ? '#ef4444' : rtConnected ? '#14b8a6' : '#f59e0b';
                return (
                  <>
                    <View style={[st.dot, { backgroundColor: dotColor }]} />
                    <Text style={st.badgeTxt}>{badge}</Text>
                  </>
                );
              })()}
              {isRunning && !error && (
                <Text style={st.timerTxt}>· {elapsed}s elapsed</Text>
              )}
            </View>
            <Text style={st.heroTitle}>
              Pipeline: {String(control?.phase || 'loading').toUpperCase()}
            </Text>
            <Text style={st.heroSub}>
              {control?.current_source
                ? `Scanning ${control.current_source} (${control.completed}/${control.total})`
                : control?.enabled
                  ? `Auto every ${control.minutes} min · Next ${new Date(control.next_at).toLocaleTimeString()}`
                  : 'Scheduled scanning disabled'}
            </Text>
          </View>
          <Pressable
            accessibilityLabel="Refresh live scraping"
            style={st.iconBtn}
            onPress={() => void loadAll(false)}
          >
            <RefreshCw size={18} color="white" />
          </Pressable>
        </View>

        <View style={st.progressTrack}>
          <View style={[st.progressFill, { width: `${progress}%` as `${number}%` }]} />
        </View>
        <Text style={st.progressLbl}>
          {isRunning
            ? `${control?.completed ?? 0} / ${control?.total ?? 0} sources scanned (${progress}%)`
            : `Idle · ${sourceStats.enabled} enabled / ${sourceStats.total} registered`}
          {failedList.length ? ` · ${failedList.length} failed` : ''}
        </Text>

        {/* Action Buttons */}
        <View style={st.btnRow}>
          {isRunning ? (
            <Pressable
              disabled={!!actionBusy || !!control?.stop_requested}
              style={[st.actionBtn, st.dangerBtn]}
              onPress={() => void runAction('stop', 'Stopping after current source', 'scans/stop')}
            >
              <Square size={14} color="white" />
              <Text style={st.actionTxt}>
                {control?.stop_requested ? 'Stopping…' : 'Emergency Stop'}
              </Text>
            </Pressable>
          ) : (
            <Pressable
              disabled={!!actionBusy}
              style={[st.actionBtn, st.primaryBtn]}
              onPress={() => void runAction('all', 'Scan started for all enabled sources', 'scans/start', 'POST', {})}
            >
              <Play size={14} color="white" />
              <Text style={st.actionTxt}>
                {actionBusy === 'all' ? 'Starting…' : 'Scan All Enabled'}
              </Text>
            </Pressable>
          )}
          {!isRunning && failedList.length > 0 && (
            <Pressable
              disabled={!!actionBusy}
              style={[st.actionBtn, st.warnBtn]}
              onPress={() => void runAction('retry', 'Retrying failed sources', 'scans/retry')}
            >
              <RotateCcw size={14} color="#0f172a" />
              <Text style={[st.actionTxt, { color: '#0f172a' }]}>Retry ({failedList.length})</Text>
            </Pressable>
          )}
        </View>

        <View style={st.btnRow}>
          <Pressable
            disabled={!!actionBusy || isRunning}
            style={[st.actionBtn, st.ghostBtn]}
            onPress={() => void runAction('expire', 'Expiry sweep', 'scans/expire')}
          >
            <AlertTriangle size={13} color="#e2e8f0" />
            <Text style={[st.actionTxt, { fontSize: 12 }]}>Expiry Sweep</Text>
          </Pressable>
          <Pressable
            disabled={!!actionBusy || isRunning}
            style={[st.actionBtn, st.ghostBtn]}
            onPress={() => void runAction('verify', 'Verify official links', 'scans/revalidate')}
          >
            <CheckCircle2 size={13} color="#14b8a6" />
            <Text style={[st.actionTxt, { fontSize: 12 }]}>Verify Links</Text>
          </Pressable>
        </View>

        <View style={st.btnRow}>
          <Pressable
            disabled={!!actionBusy}
            style={[st.actionBtn, st.ghostBtn]}
            onPress={() =>
              void runAction('hiredoor', 'HireDoor public discovery', 'hiredoor/discover', 'POST', {})
            }
          >
            <Text style={[st.actionTxt, { fontSize: 12, color: '#99f6e4' }]}>
              {actionBusy === 'hiredoor' ? 'Scanning…' : 'HireDoor Public'}
            </Text>
          </Pressable>
          <Pressable
            disabled={!!actionBusy}
            style={[st.actionBtn, st.ghostBtn]}
            onPress={() =>
              void runAction('linkedin', 'LinkedIn discovery check', 'linkedin/discover', 'POST', {
                keywords: 'Software Engineer',
                location: 'India',
              })
            }
          >
            <Text style={[st.actionTxt, { fontSize: 12, color: '#fcd34d' }]}>
              {actionBusy === 'linkedin' ? 'Checking…' : 'LinkedIn Status'}
            </Text>
          </Pressable>
        </View>
      </View>

      {!!error && (
        <View style={st.errBox}>
          <ShieldAlert size={16} color="#991b1b" />
          <Text style={st.errTxt}>{error}</Text>
        </View>
      )}

      {/* Registry KPI Grid (clean 2x2) */}
      <View style={st.kpiGrid}>
        <Kpi label="Registered" value={sourceStats.total} color={COLORS.navy} />
        <Kpi label="Enabled" value={sourceStats.enabled} color={COLORS.greenText} />
        <Kpi label="Disabled" value={sourceStats.disabled} color={COLORS.slateText} />
        <Kpi label="Auth / Blocked" value={sourceStats.blocked} color={COLORS.amberText} />
      </View>

      {/* Latest Run Totals (clean 2-row balanced grid) */}
      <View style={st.kpiGrid}>
        <Kpi label="Fetched" value={totFetched} color={COLORS.blue} />
        <Kpi label="Inserted" value={totInserted} color={COLORS.teal} />
        <Kpi label="Updated" value={totUpdated} color={COLORS.navy} />
      </View>
      <View style={st.kpiGrid}>
        <Kpi label="Duplicates" value={totDupes} color={COLORS.slateText} />
        <Kpi label="Rejected" value={totRejected} color={totRejected > 0 ? COLORS.redText : COLORS.greenText} />
      </View>

      {/* Live Terminal Console */}
      <View style={st.termCard}>
        <View style={st.termHeader}>
          <Terminal size={15} color="#14b8a6" />
          <Text style={st.termTitle}>Live Terminal ({logs.filter((e) => e.id > clearedAfterId).length})</Text>
          {busy && <ActivityIndicator size="small" color="#14b8a6" />}
          <Pressable
            accessibilityLabel="Open full-screen terminal"
            style={st.termChip}
            onPress={() => setTerminalFull(true)}
          >
            <Maximize2 size={12} color="#99f6e4" />
          </Pressable>
          <Pressable
            accessibilityLabel={logPaused ? 'Resume auto-scroll' : 'Pause auto-scroll'}
            style={st.termChip}
            onPress={() => setLogPaused((p) => !p)}
          >
            <Text style={st.termChipTxt}>{logPaused ? 'Resume' : 'Pause'}</Text>
          </Pressable>
          <Pressable
            accessibilityLabel="Clear terminal display"
            style={st.termChip}
            onPress={() => setClearedAfterId(logs[logs.length - 1]?.id ?? clearedAfterId)}
          >
            <Text style={st.termChipTxt}>Clear</Text>
          </Pressable>
        </View>
        <View style={st.termControls}>
          <TextInput
            style={st.termSearch}
            value={logQuery}
            onChangeText={setLogQuery}
            placeholder="Search logs, sources or errors"
            placeholderTextColor="#64748b"
          />
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
              <Pressable
                key={lvl}
                style={[st.termChip, logLevel === lvl && { backgroundColor: COLORS.teal }]}
                onPress={() => setLogLevel(lvl)}
              >
                <Text style={[st.termChipTxt, logLevel === lvl && { color: COLORS.navy }]}>
                  {lvl.toUpperCase()}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
        <ScrollView
          ref={logScrollRef}
          style={st.termBody}
          nestedScrollEnabled
          onContentSizeChange={() => {
            if (!logPaused) logScrollRef.current?.scrollToEnd({ animated: false });
          }}
        >
          {(() => {
            const q = logQuery.trim().toLowerCase();
            const filtered = logs.filter(
              (e) =>
                e.id > clearedAfterId &&
                (logLevel === 'all' || e.level === logLevel) &&
                (!q || `${e.sourceName} ${e.sourceId} ${e.message}`.toLowerCase().includes(q)),
            );
            if (filtered.length === 0) {
              return (
                <Text style={st.termMuted}>
                  {logs.length === 0
                    ? 'No logs in current server session yet. Tap "Scan All Enabled" to stream real-time logs.'
                    : 'No log lines match the current filter.'}
                </Text>
              );
            }
            return filtered.slice(-80).map((entry) => (
              <Text
                key={entry.id}
                selectable
                style={[
                  st.termLine,
                  {
                    color:
                      entry.level === 'error'
                        ? '#fca5a5'
                        : entry.level === 'warn'
                          ? '#fcd34d'
                          : '#a7f3d0',
                  },
                ]}
              >
                [{new Date(entry.timestamp).toTimeString().slice(0, 8)}] [{entry.sourceName}]
                {entry.scanRunId ? ` [scan:${entry.scanRunId.slice(0, 8)}]` : ''} {entry.message}
              </Text>
            ));
          })()}
        </ScrollView>
      </View>

      {/* Full-Screen Live Terminal Modal */}
      <Modal visible={terminalFull} animationType="slide" onRequestClose={() => setTerminalFull(false)}>
        <SafeAreaView style={st.fullWrap}>
          <View style={st.fullBar}>
            <Terminal size={18} color="#14b8a6" />
            <View style={{ flex: 1 }}>
              <Text style={st.fullTitle}>
                Live Scraping Terminal · {String(control?.phase || 'idle').toUpperCase()}
              </Text>
              <Text style={st.fullSub}>
                {control?.current_source
                  ? `${control.current_source} (${control.completed}/${control.total}) · ${elapsed}s`
                  : `${sourceStats.enabled}/${sourceStats.total} sources · Fetched ${totFetched} · Inserted ${totInserted} · Dupes ${totDupes}`}
              </Text>
            </View>
            {isRunning && (
              <Pressable
                disabled={!!actionBusy || !!control?.stop_requested}
                style={[st.termChip, { backgroundColor: COLORS.redText }]}
                onPress={() => void runAction('stop', 'Stopping after current source', 'scans/stop')}
              >
                <Text style={[st.termChipTxt, { color: 'white' }]}>
                  {control?.stop_requested ? 'Stopping…' : 'Stop'}
                </Text>
              </Pressable>
            )}
            <Pressable
              accessibilityLabel="Minimize terminal"
              style={st.termChip}
              onPress={() => setTerminalFull(false)}
            >
              <Minimize2 size={14} color="#99f6e4" />
            </Pressable>
          </View>
          <View style={st.progressTrack}>
            <View style={[st.progressFill, { width: `${progress}%` as `${number}%` }]} />
          </View>
          <View style={st.termControls}>
            <TextInput
              style={st.termSearch}
              value={logQuery}
              onChangeText={setLogQuery}
              placeholder="Search logs, sources or errors"
              placeholderTextColor="#64748b"
            />
            <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
                <Pressable
                  key={lvl}
                  style={[st.termChip, logLevel === lvl && { backgroundColor: COLORS.teal }]}
                  onPress={() => setLogLevel(lvl)}
                >
                  <Text style={[st.termChipTxt, logLevel === lvl && { color: COLORS.navy }]}>
                    {lvl.toUpperCase()}
                  </Text>
                </Pressable>
              ))}
              <Pressable style={st.termChip} onPress={() => setLogPaused((p) => !p)}>
                <Text style={st.termChipTxt}>{logPaused ? 'Resume' : 'Pause'}</Text>
              </Pressable>
              <Pressable
                style={st.termChip}
                onPress={() => setClearedAfterId(logs[logs.length - 1]?.id ?? clearedAfterId)}
              >
                <Text style={st.termChipTxt}>Clear</Text>
              </Pressable>
            </View>
          </View>
          <ScrollView
            ref={fullScrollRef}
            style={{ flex: 1, paddingHorizontal: 12, paddingVertical: 10 }}
            onContentSizeChange={() => {
              if (!logPaused) fullScrollRef.current?.scrollToEnd({ animated: false });
            }}
          >
            {logs
              .filter(
                (e) =>
                  e.id > clearedAfterId &&
                  (logLevel === 'all' || e.level === logLevel) &&
                  (!logQuery.trim() ||
                    `${e.sourceName} ${e.sourceId} ${e.message}`
                      .toLowerCase()
                      .includes(logQuery.trim().toLowerCase())),
              )
              .slice(-200)
              .map((entry) => (
                <Text
                  key={entry.id}
                  selectable
                  style={[
                    st.termLine,
                    {
                      color:
                        entry.level === 'error'
                          ? '#fca5a5'
                          : entry.level === 'warn'
                            ? '#fcd34d'
                            : '#a7f3d0',
                    },
                  ]}
                >
                  [{new Date(entry.timestamp).toTimeString().slice(0, 8)}] [{entry.sourceName}]
                  {entry.scanRunId ? ` [scan:${entry.scanRunId.slice(0, 8)}]` : ''} {entry.message}
                </Text>
              ))}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* Branded Status Dialog */}
      <Modal transparent visible={!!noticeDialog} animationType="fade" onRequestClose={() => setNoticeDialog(null)}>
        <View style={st.modalOverlay}>
          <View style={st.modalCard}>
            <Text style={[st.modalTitle, noticeDialog?.isError && { color: COLORS.redText }]}>
              {noticeDialog?.title}
            </Text>
            <Text style={st.modalBody}>{noticeDialog?.body}</Text>
            <Pressable style={st.modalBtn} onPress={() => setNoticeDialog(null)}>
              <Text style={st.modalBtnTxt}>OK</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function Kpi({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <View style={st.kpi}>
      <Text style={[st.kpiVal, { color }]}>{value}</Text>
      <Text style={st.kpiLbl}>{label}</Text>
    </View>
  );
}

const st = StyleSheet.create({
  wrap: { gap: 12 },
  heroCard: {
    backgroundColor: COLORS.navy,
    borderRadius: 18,
    padding: 16,
    gap: 10,
  },
  heroTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  badgeTxt: { color: '#99f6e4', fontSize: 11, fontWeight: '700', letterSpacing: 0.6 },
  timerTxt: { color: '#cbd5e1', fontSize: 11, fontWeight: '600' },
  heroTitle: { color: COLORS.white, fontSize: 19, fontWeight: '700' },
  heroSub: { color: '#cbd5e1', fontSize: 12.5, marginTop: 2 },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: COLORS.navyMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressTrack: {
    height: 8,
    borderRadius: 8,
    backgroundColor: COLORS.navyMuted,
    overflow: 'hidden',
    marginTop: 4,
  },
  progressFill: { height: 8, borderRadius: 8, backgroundColor: COLORS.teal },
  progressLbl: { color: '#94a3b8', fontSize: 11.5 },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 11,
    minHeight: 40,
  },
  primaryBtn: { backgroundColor: COLORS.blue, flex: 1 },
  dangerBtn: { backgroundColor: COLORS.redText, flex: 1 },
  warnBtn: { backgroundColor: COLORS.amberBg },
  ghostBtn: { backgroundColor: COLORS.navyMuted, flex: 1 },
  actionTxt: { color: COLORS.white, fontWeight: '700', fontSize: 13 },
  errBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    backgroundColor: COLORS.redBg,
    borderRadius: 12,
  },
  errTxt: { color: COLORS.redText, fontSize: 12.5, flex: 1 },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  kpi: {
    flexGrow: 1,
    minWidth: 64,
    backgroundColor: COLORS.white,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
  },
  kpiVal: { fontSize: 17, fontWeight: '800' },
  kpiLbl: { fontSize: 10.5, color: COLORS.slateText, marginTop: 2, fontWeight: '600' },
  termCard: {
    backgroundColor: COLORS.navy,
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.navyMuted,
  },
  termHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: COLORS.navyMuted,
  },
  termTitle: { color: '#e2e8f0', fontSize: 12.5, fontWeight: '700', flex: 1 },
  termChip: {
    backgroundColor: '#1e293b',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  termChipTxt: { color: '#cbd5e1', fontSize: 10.5, fontWeight: '700' },
  termControls: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
    backgroundColor: '#0b1220',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.navyMuted,
  },
  termSearch: {
    backgroundColor: '#1e293b',
    color: '#e2e8f0',
    fontSize: 12,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  termBody: { maxHeight: 220, padding: 10 },
  termMuted: { color: '#94a3b8', fontSize: 11.5, lineHeight: 18 },
  termLine: {
    fontFamily: 'monospace',
    fontSize: 11,
    lineHeight: 16.5,
    marginBottom: 2,
  },
  fullWrap: { flex: 1, backgroundColor: '#09111f' },
  fullBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: COLORS.navy,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.navyMuted,
  },
  fullTitle: { color: 'white', fontSize: 14, fontWeight: '800' },
  fullSub: { color: '#94a3b8', fontSize: 11.5, marginTop: 2 },
  modalOverlay: {
    flex: 1,
    backgroundColor: '#0f172a88',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    backgroundColor: COLORS.white,
    borderRadius: 18,
    padding: 20,
    gap: 12,
  },
  modalTitle: { color: COLORS.navy, fontSize: 17, fontWeight: '800' },
  modalBody: { color: COLORS.slateText, fontSize: 14, lineHeight: 20 },
  modalBtn: {
    backgroundColor: COLORS.blue,
    borderRadius: 11,
    paddingVertical: 11,
    alignItems: 'center',
    marginTop: 4,
  },
  modalBtnTxt: { color: 'white', fontWeight: '700', fontSize: 14 },
});
