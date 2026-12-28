import {useFocusEffect} from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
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
import { clearAdminReads, isAdminApiConfigured, request, type Data } from '@/lib/adminNative';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';

interface LogEntry {
  displayKey?: string;
  id: number;
  timestamp: string;
  sourceId: string;
  sourceName: string;
  scanRunId: string | null;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export function LiveScrapingCard({
  onChanged,
  view = 'all',
}: {
  onChanged?: () => void;
  view?: 'all' | 'general' | 'hiredoor';
}) {
  const showGeneral = view !== 'hiredoor';
  const showHireDoor = view !== 'general';
  const [control, setControl] = useState<Data | null>(null);
  const [hireDoor, setHireDoor] = useState<Data | null>(null);
  const [hdCategory, setHdCategory] = useState<'both' | 'Tech' | 'Non-Tech'>('both');
  const [hdMode, setHdMode] = useState<'incremental' | 'full' | 'pages'>('incremental');
  const [hdLimit, setHdLimit] = useState('150');
  const [hdMaxPages, setHdMaxPages] = useState('25');
  const [hdPages, setHdPages] = useState('1,2');
  const [hdBusy, setHdBusy] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [runs, setRuns] = useState<Data[]>([]);
  const [sourceStats, setSourceStats] = useState({ total: 0, enabled: 0, disabled: 0, blocked: 0 });
  const [busy, setBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [rtConnected, setRtConnected] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [logPaused, setLogPaused] = useState(false);
  const [logLevel, setLogLevel] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [logQuery, setLogQuery] = useState('');
  const [clearedAfterId, setClearedAfterId] = useState(0);
  const [terminalOpen, setTerminalOpen] = useState(true);
  const [terminalFull, setTerminalFull] = useState(false);
  const [noticeDialog, setNoticeDialog] = useState<{ title: string; body: string; isError?: boolean } | null>(null);
  const logScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const fullScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const startedAtRef = useRef<number | null>(null);

  const latestRequest = useRef(0);
  const loadAll = useCallback(async (quiet = false) => {
    const requestId = ++latestRequest.current;
    if (!quiet) setBusy(true);
    try {
      const [c, scanData, logData, cat, srcs, hd] = await Promise.all([
        request('scans/control'),
        request('scans'),
        request('scans/logs?limit=120').catch(() => ({ items: null })),
        request('catalog').catch(() => ({ total: 0, items: [] })),
        request('sources').catch(() => ({ items: [] })),
        request('hiredoor/status').catch(() => null),
      ]);
      if (requestId !== latestRequest.current) return;
      setControl(c);
      if (hd) setHireDoor(hd);
      setRuns(Array.isArray(scanData.runs) ? scanData.runs : []);
      if (Array.isArray(logData.items)) {
        const entries: LogEntry[] = logData.items.map((entry: LogEntry) => ({
          ...entry, displayKey: entry.timestamp + '-' + entry.id, id: Date.parse(entry.timestamp),
        }));
        // Scan runs are shared across the Render API and separate Windows worker.
        for (const run of scanData.runs || []) {
          if (!run.finished_at || entries.some((e) => e.scanRunId === run.id)) continue;
          entries.push({
            id: Date.parse(run.finished_at), timestamp: run.finished_at,
            sourceId: run.source_id, sourceName: run.source_id, scanRunId: run.id,
            level: run.status === 'failed' ? 'error' : run.error_count ? 'warn' : 'info',
            message: [run.status, 'Inserted ' + run.jobs_inserted, 'Updated ' + run.jobs_updated].join(' | '),
          });
        }
        entries.sort((a, b) => a.id - b.id);
        setLogs(entries);

      }
      const items = Array.isArray(srcs.items) ? srcs.items : [];
      const catItems = Array.isArray(cat.items) ? cat.items : [];
      setSourceStats({
        total: cat.total || items.length,
        enabled: items.filter((s: Data) => s.enabled).length,
        disabled: items.filter((s: Data) => !s.enabled).length,
        blocked: catItems.filter((s: Data) => !s.available).length,
      });
      setError(logData.items === null ? 'Terminal unavailable. Retrying automatically.' : '');
    } catch (e) {
      if (requestId !== latestRequest.current) return;
      setError(e instanceof Error ? e.message : 'Could not load live scraping status.');
    } finally {
      if (requestId === latestRequest.current) setBusy(false);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    const initial = setTimeout(() => void loadAll(false), 0);
    return () => clearTimeout(initial);
  }, [loadAll]));

  // Adaptive polling: 6s while scanning, 25s while idle; skip when app is backgrounded
  const isRunning =
    (showGeneral && !!control && ['running', 'queued', 'verifying'].includes(String(control.phase))) ||
    (showHireDoor && Boolean(hireDoor?.state?.isActive));
  useFocusEffect(useCallback(() => {
    const resetClock = setTimeout(() => {
      startedAtRef.current = isRunning ? Date.now() : null;
      setElapsed(0);
      if (isRunning) setTerminalOpen(true);
    }, 0);
    const pollTimer = setInterval(() => {
      if (AppState.currentState === 'active') void loadAll(true);
    }, isRunning ? 6000 : 25000);
    const clockTimer = isRunning
      ? setInterval(() => {
          if (startedAtRef.current) setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000));
        }, 1000)
      : null;
    return () => {
      clearTimeout(resetClock);
      clearInterval(pollTimer);
      if (clockTimer) clearInterval(clockTimer);
    };
  }, [isRunning, loadAll]));

  // Supabase Realtime updates on scan_control & scan_runs
  useFocusEffect(useCallback(() => {
    if (!isSupabaseConfigured) return;
    const sb = getSupabaseClient();
    const channel = sb
      .channel('mv-admin-live-scraping')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'scan_control' }, (payload) => {
        if (payload.new) setControl((prev) => ({ ...prev, ...(payload.new as Data) }));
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
  }, [loadAll, onChanged]));

  const actionLock = useRef(false);
  async function runAction(key: string, label: string, path: string, method = 'POST', body?: Data) {
    if (actionLock.current) return;
    actionLock.current = true;
    setActionBusy(key);
    if (['all', 'retry'].includes(key)) setTerminalOpen(true);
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
      } else if (key !== 'all' && key !== 'retry' && key !== 'stop') {
        setNoticeDialog({ title: 'Action Accepted', body: label });
      }
      if (['all','retry','stop'].includes(key) && res.phase) setControl(res);
      void loadAll(true);
      onChanged?.();
    } catch (e) {
      setNoticeDialog({
        title: 'Action Failed',
        body: e instanceof Error ? e.message : 'Check connection and retry.',
        isError: true,
      });
    } finally {
      actionLock.current = false;
      setActionBusy(null);
    }
  }

  const recent = runs.filter((r) => r.finished_at).slice(0, 12);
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

  if (showGeneral && !control) return (
    <View style={st.heroCard}>
      <Text style={st.heroTitle}>Job scanning</Text>
      {error ? (
        <Pressable accessibilityRole="button" style={[st.actionBtn,st.ghostBtn]} onPress={() => { clearAdminReads(); void loadAll(false); }}>
          <Text style={st.actionTxt}>{error} Tap to retry.</Text>
        </Pressable>
      ) : (
        <View style={st.btnRow}><ActivityIndicator color="#5eead4" /><Text style={st.heroSub}>Checking worker and schedule...</Text></View>
      )}
    </View>
  );
  if (!showGeneral && !hireDoor) return (
    <View style={st.heroCard}>
      <Text style={st.heroTitle}>HireDoor</Text>
      {error ? (
        <Pressable accessibilityRole="button" style={[st.actionBtn,st.ghostBtn]} onPress={() => { clearAdminReads(); void loadAll(false); }}>
          <Text style={st.actionTxt}>{error} Tap to retry.</Text>
        </Pressable>
      ) : (
        <View style={st.btnRow}><ActivityIndicator color="#5eead4" /><Text style={st.heroSub}>Checking HireDoor status...</Text></View>
      )}
    </View>
  );
  const scopedLogs =
    view === 'hiredoor'
      ? logs.filter((e) => e.sourceId === 'hiredoor' || e.sourceName.toLowerCase().includes('hiredoor'))
      : logs;
  return (
    <View style={st.wrap}>
      {/* Live Status Header */}
      {showGeneral && control && <View style={st.heroCard}>
        <View style={st.heroTop}>
          <View style={{ flex: 1 }}>
            <View style={st.badgeRow}>
              {(() => {
                const online = isAdminApiConfigured && !error;
                const badge = !online ? 'OFFLINE' : rtConnected ? 'LIVE' : 'AUTO REFRESH';
                const dotColor = !online ? '#ef4444' : '#14b8a6';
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
              Scan {String(control.phase).toLowerCase()}{Number(control.verification_warnings)>0?' with warnings':''}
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

        <Text style={st.heroSub} accessibilityLiveRegion="polite">
          {control?.worker && control.leaseActive
            ? (control.workerKind === 'windows' ? 'Windows worker connected' : 'Worker lease active')
            : control?.phase === 'queued' ? 'Queued for worker' : 'No active worker lease'}
        </Text>
        <View style={st.progressTrack}>
          <View style={[st.progressFill, { width: `${progress}%` as `${number}%` }]} />
        </View>
        <Text style={st.progressLbl}>
          {isRunning
            ? `${control?.completed ?? 0} / ${control?.total ?? 0} sources scanned (${progress}%)`
            : `Idle · ${sourceStats.enabled} enabled / ${sourceStats.total} registered`}
          {Number(control.verification_warnings)>0?' / '+control.verification_warnings+' verification warnings':''}
          {control.phase==='partial'&&!failedList.length&&control.completed===control.total?' / Check verification logs':''}
          {failedList.length ? ' / Failed: '+failedList.join(', ') : ''}
        </Text>

        {!!recent.length && <>
          <Text style={st.heroSub}>Latest {recent.length} finished runs</Text>
          <View style={st.btnRow}>
            {([['Fetched',totFetched],['Inserted',totInserted],['Updated',totUpdated]] as const).map(([title,n])=>(
              <View key={title} style={{flex:1,backgroundColor:'#174780',borderRadius:10,padding:9}}>
                <Text adjustsFontSizeToFit numberOfLines={1} style={{fontSize:16,fontWeight:'700',color:title==='Inserted'?'#99f6e4':'white'}}>{n.toLocaleString('en-IN')}</Text>
                <Text style={{fontSize:11,color:'#dbeafe'}}>{title}</Text>
              </View>
            ))}
          </View>
        </>}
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
              disabled={!!actionBusy || !control}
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
            accessibilityRole="button"
            onPress={() => void runAction('verify', 'Verify official links', 'scans/revalidate')}
          >
            <CheckCircle2 size={13} color="#14b8a6" />
            <Text style={[st.actionTxt, { fontSize: 12 }]}>{actionBusy === 'verify' ? 'Verifying...' : 'Verify Links'}</Text>
          </Pressable>
        </View>
      </View>}

      {/* HireDoor Chromium Scraper Controls */}
      {showHireDoor && hireDoor && (
        <View style={st.heroCard}>
          <View style={st.heroTop}>
            <View style={{ flex: 1 }}>
              <Text style={st.heroTitle}>HireDoor</Text>
              <Text style={st.heroSub}>
                {hireDoor.unavailable || hireDoor.authorized !== true
                  ? `HireDoor integration temporarily unavailable · ${hireDoor.publishedJobs ?? 0} published`
                  : hireDoor.credentialsConfigured
                    ? `${hireDoor.accountMasked} · ${hireDoor.publishedJobs ?? 0} published`
                    : 'HireDoor integration temporarily unavailable'}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={[st.badgeTxt, { color: hireDoor.state?.isActive ? '#5eead4' : '#cbd5e1' }]}>
                {String(hireDoor.state?.status || 'idle').toUpperCase()}
              </Text>
              {!showGeneral && (
                <Pressable
                  accessibilityLabel="Refresh HireDoor status"
                  style={st.iconBtn}
                  onPress={() => void loadAll(false)}
                >
                  <RefreshCw size={16} color="white" />
                </Pressable>
              )}
            </View>
          </View>
          {(hireDoor.state?.isActive || (hireDoor.authorized && hireDoor.credentialsConfigured)) && <>
          <View style={st.btnRow}>
            {([['both', 'Both'], ['Tech', 'Tech'], ['Non-Tech', 'Non-Tech']] as const).map(([val, lbl]) => (
              <Pressable
                key={val}
                style={[st.termChip, hdCategory === val && { backgroundColor: COLORS.teal }]}
                onPress={() => setHdCategory(val)}
              >
                <Text style={[st.termChipTxt, hdCategory === val && { color: COLORS.navy }]}>{lbl}</Text>
              </Pressable>
            ))}
            {([['incremental', 'Incremental'], ['full', 'Full'], ['pages', 'Pages']] as const).map(([val, lbl]) => (
              <Pressable
                key={val}
                style={[st.termChip, hdMode === val && { backgroundColor: COLORS.blue }]}
                onPress={() => setHdMode(val)}
              >
                <Text style={[st.termChipTxt, hdMode === val && { color: COLORS.white }]}>{lbl}</Text>
              </Pressable>
            ))}
          </View>
          <View style={st.btnRow}>
            {hdMode === 'pages' ? (
              <TextInput
                style={[st.termSearch, { flex: 1 }]}
                value={hdPages}
                onChangeText={setHdPages}
                placeholder="Pages e.g. 1,2,3"
                placeholderTextColor="#64748b"
              />
            ) : (
              <>
                <TextInput
                  style={[st.termSearch, { flex: 1 }]}
                  value={hdLimit}
                  onChangeText={setHdLimit}
                  keyboardType="number-pad"
                  placeholder="Max jobs (1-500)"
                  placeholderTextColor="#64748b"
                />
                <TextInput
                  style={[st.termSearch, { flex: 1 }]}
                  value={hdMaxPages}
                  onChangeText={setHdMaxPages}
                  keyboardType="number-pad"
                  placeholder="Max pages (1-100)"
                  placeholderTextColor="#64748b"
                />
              </>
            )}
          </View>
          <View style={st.progressTrack}>
            <View
              style={[
                st.progressFill,
                {
                  width: `${
                    Number(hireDoor.state?.totalToScrape) > 0
                      ? Math.min(100, Math.round((Number(hireDoor.state.processedCount || 0) / Number(hireDoor.state.totalToScrape)) * 100))
                      : 0
                  }%` as `${number}%`,
                },
              ]}
            />
          </View>
          <Text style={st.progressLbl}>
            {String(hireDoor.state?.currentStep || 'Idle')} · Pages {hireDoor.state?.totalPagesScanned ?? 0}/{hireDoor.state?.maxPages ?? 25} · Jobs {hireDoor.state?.processedCount ?? 0}/{hireDoor.state?.totalToScrape ?? 0} · Saved {hireDoor.state?.savedCount ?? 0} · Dup {hireDoor.state?.duplicateCount ?? 0} · Err {hireDoor.state?.errorsCount ?? 0}
            {Number(hireDoor.state?.jobsPerMinute) > 0 ? ` · ${hireDoor.state.jobsPerMinute}/min` : ''}
          </Text>
          <View style={st.btnRow}>
            {hireDoor.state?.isActive ? (
              <Pressable
                disabled={hdBusy || Boolean(hireDoor.unavailable)}
                style={[st.actionBtn, st.dangerBtn, Boolean(hireDoor.unavailable) && { opacity: 0.5 }]}
                onPress={async () => {
                  setHdBusy(true);
                  try { await request('hiredoor/stop', 'POST'); void loadAll(true); }
                  catch (e) { setNoticeDialog({ title: 'Stop Failed', body: e instanceof Error ? e.message : 'Try again.', isError: true }); }
                  finally { setHdBusy(false); }
                }}
              >
                <Square size={14} color="white" />
                <Text style={st.actionTxt}>Stop HireDoor</Text>
              </Pressable>
            ) : (
              <Pressable
                disabled={hdBusy || Boolean(hireDoor.unavailable) || !hireDoor.authorized || !hireDoor.credentialsConfigured}
                style={[st.actionBtn, st.primaryBtn, (Boolean(hireDoor.unavailable) || !hireDoor.authorized || !hireDoor.credentialsConfigured) && { opacity: 0.5 }]}
                onPress={async () => {
                  setHdBusy(true); setTerminalOpen(true);
                  try {
                    const pages = hdPages.split(/[,;\s]+/).map((p) => Number.parseInt(p, 10)).filter((p) => p > 0);
                    await request('hiredoor/start', 'POST', {
                      category: hdCategory,
                      mode: hdMode,
                      limit: Math.min(500, Math.max(1, Number.parseInt(hdLimit, 10) || 150)),
                      maxPages: Math.min(100, Math.max(1, Number.parseInt(hdMaxPages, 10) || 25)),
                      ...(hdMode === 'pages' ? { pages } : {}),
                    });
                    void loadAll(true);
                  } catch (e) {
                    setNoticeDialog({ title: 'HireDoor Start Failed', body: e instanceof Error ? e.message : 'Try again.', isError: true });
                  } finally { setHdBusy(false); }
                }}
              >
                <Play size={14} color="white" />
                <Text style={st.actionTxt}>Start HireDoor</Text>
              </Pressable>
            )}
            {!hireDoor.unavailable && hireDoor.authorized && !hireDoor.state?.isActive && hireDoor.state?.canResume && (
              <Pressable
                disabled={hdBusy}
                style={[st.actionBtn, st.warnBtn]}
                onPress={async () => {
                  setHdBusy(true); setTerminalOpen(true);
                  try { await request('hiredoor/resume', 'POST'); void loadAll(true); }
                  catch (e) { setNoticeDialog({ title: 'Resume Failed', body: e instanceof Error ? e.message : 'Try again.', isError: true }); }
                  finally { setHdBusy(false); }
                }}
              >
                <RotateCcw size={14} color="#0f172a" />
                <Text style={[st.actionTxt, { color: '#0f172a' }]}>Resume ({hireDoor.state.remainingCount ?? 0})</Text>
              </Pressable>
            )}
          </View>
          </>}
        </View>
      )}

      {!!error && (
        <View style={st.errBox}>
          <ShieldAlert size={16} color="#991b1b" />
          <Text style={st.errTxt}>{error}</Text>
        </View>
      )}

      {/* Compact Live Terminal (180-220dp) — auto-opens when scanning starts, never auto-fullscreen */}
      {!terminalOpen && (
        <Pressable accessibilityRole="button" style={[st.actionBtn, st.ghostBtn,{backgroundColor:'#e0efff'}]} onPress={() => setTerminalOpen(true)}>
          <Terminal size={15} color="#08776c" />
          <Text style={[st.actionTxt, { color: '#174eb8' }]}>Show live terminal</Text>
        </Pressable>
      )}
      {terminalOpen && (
      <View style={st.termCard}>
        <View style={st.termHeader}>
          <Text numberOfLines={1} style={st.termTitle}>
            {view === 'hiredoor' ? 'HireDoor Logs' : 'Logs'} ({scopedLogs.filter((e) => e.id > clearedAfterId).length})
          </Text>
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
          <Pressable
            accessibilityLabel="Minimize terminal"
            style={st.termChip}
            onPress={() => setTerminalOpen(false)}
          >
            <Minimize2 size={12} color="#cbd5e1" />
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
            const filtered = scopedLogs.filter(
              (e) =>
                e.id > clearedAfterId &&
                (logLevel === 'all' || e.level === logLevel) &&
                (!q || `${e.sourceName} ${e.sourceId} ${e.message}`.toLowerCase().includes(q)),
            );
            if (filtered.length === 0) {
              return (
                <Text style={st.termMuted}>
                  {scopedLogs.length === 0
                    ? view === 'hiredoor'
                      ? 'No HireDoor logs in current server session yet.'
                      : 'No logs in current server session yet. Tap "Scan All Enabled" to stream real-time logs.'
                    : 'No log lines match the current filter.'}
                </Text>
              );
            }
            return filtered.slice(-80).map((entry) => (
              <Text
                key={entry.displayKey ?? entry.scanRunId ?? entry.id}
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
      )}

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
                  : `${sourceStats.enabled}/${sourceStats.total} sources · Fetched ${totFetched} · Inserted ${totInserted} · Dupes ${totDupes} | Updated ${totUpdated} | Rejected ${totRejected}`}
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
            {scopedLogs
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
                  key={entry.displayKey ?? entry.scanRunId ?? entry.id}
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

const st = StyleSheet.create({
  wrap: { gap: 12 },
  heroCard: {
    backgroundColor: '#103764',
    borderRadius: 18,
    padding: 16,
    gap: 10,
  },
  heroTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  badgeRow: { flexWrap: 'wrap', flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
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
    minHeight: 46,
  },
  primaryBtn: { backgroundColor: COLORS.blue, flex: 1 },
  dangerBtn: { backgroundColor: COLORS.redText, flex: 1 },
  warnBtn: { backgroundColor: COLORS.amberBg },
  ghostBtn: { backgroundColor: '#164579', flexGrow: 1, minWidth: 110 },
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
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 6,
    backgroundColor: COLORS.navyMuted,
  },
  termTitle: { minWidth: 42, color: '#e2e8f0', fontSize: 12.5, fontWeight: '700', flex: 1 },
  termChip: {
    minHeight: 36, minWidth: 34, justifyContent:'center', alignItems:'center',
    backgroundColor: '#283951',
    paddingHorizontal: 6,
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
  termBody: { height: 180, padding: 10 },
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
