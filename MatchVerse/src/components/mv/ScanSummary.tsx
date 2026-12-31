import { useCallback, useRef, useState } from 'react';
import { View, Pressable, StyleSheet, AppState, ActivityIndicator } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Activity, Database, CalendarClock, Terminal, DoorOpen, Play, RefreshCw } from 'lucide-react-native';
import { Text } from './Typography';
import { invalidateAdminReads, request, type Data } from '@/lib/adminNative';

export function ScanSummary({ sources, revision }: { sources: boolean; revision?: number }) {
  const [scan, set] = useState<Data>();
  const [error, failed] = useState(false);
  const [triggering, setTriggering] = useState(false);

  const sequence = useRef(0);
  const read = useCallback(async () => {
    const id=++sequence.current;
    try {
      const value = await request('scans/control');
      if (id!==sequence.current) return;
      set(value);
      failed(false);
    } catch {
      if (id===sequence.current) failed(true);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    if (revision) invalidateAdminReads('scans/control');
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!active) return;
      if (AppState.currentState === 'active') await read();
      if (active) timer = setTimeout(poll, 20000);
    }
    timer = setTimeout(poll, 0);
    return () => { active = false; clearTimeout(timer); };
  }, [read, revision]));

  const inProgress = ['running','queued','verifying'].includes(String(scan?.phase));
  const handleScanNow = async () => {
    if (triggering || inProgress) return;
    setTriggering(true);
    try {
      await request('scans/start', 'POST', {});
      await read();
    } catch {
      failed(true);
    } finally {
      setTriggering(false);
    }
  };

  const progress = scan?.total ? Math.min(100, (100 * scan.completed) / scan.total) : 0;
  return (
    <View style={s.panel}>
      <View style={s.row}>
        <View style={s.icon}><Activity size={20} color="#08776c" /></View>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Job scanning</Text>
          <Text style={s.note}>{error ? 'Worker status unavailable' : scan?.leaseActive
            ? scan.workerKind === 'windows' ? 'Windows worker connected' : 'Render worker connected'
            : scan ? 'Worker idle (no active lease)' : 'Checking worker...'}</Text>
        </View>
        <Pressable accessibilityLabel="Refresh scan status" accessibilityRole="button" onPress={() => {invalidateAdminReads('scans/control');void read();}} style={s.refreshBtn}>
          <RefreshCw size={14} color="#174eb8" />
        </Pressable>
        <Text style={[s.badge,(error||scan?.phase==='partial'||!!scan?.verification_warnings)&&{color:'#92400e',backgroundColor:'#fef3c7'}]}>{error ? 'OFFLINE' : String(scan?.phase || 'sync').toUpperCase()+(scan?.verification_warnings?' / WARN':'')}</Text>
      </View>
      {scan && !error && (
        <>
          <View style={s.track}><View style={[s.fill, { width: `${progress}%` }]} /></View>
          <Text style={s.note}>
            {scan.completed} / {scan.total} completed{inProgress && scan.current_source ? '  /  Scanning '+scan.current_source : ''}
          </Text>
          {(scan.recentScanSummary || scan.durableSpillQueue || scan.quotaBlocked) && (
            <>
              <Text style={[s.note, scan.quotaBlocked ? { color: '#92400e', fontWeight: '700' } : undefined]}>
                {scan.recentScanSummary
                  ? `24h: ${Number(scan.recentScanSummary.jobsInserted ?? 0)} inserted · ${Number(scan.recentScanSummary.jobsUpdated ?? 0)} updated · ${Number(scan.recentScanSummary.jobsDuplicates ?? 0)} dup`
                  : ''}
                {scan.durableSpillQueue
                  ? `${scan.recentScanSummary ? ' · ' : ''}Spill: ${Number(scan.durableSpillQueue.pending ?? 0)} pending`
                  : ''}
                {scan.quotaBlocked ? ' · Quota blocked' : ''}
              </Text>
              {scan.recentScanSummary && (
                <Text style={s.note}>
                  {`Unresolved: ${Number(scan.recentScanSummary.jobsUnresolved ?? scan.recentScanSummary.jobsQueuedPending ?? 0)} · Expired: ${Number(scan.recentScanSummary.jobsExpired ?? 0)} · Failed: ${Number(scan.recentScanSummary.failedRuns ?? 0)} · Fetched: ${Number(scan.recentScanSummary.jobsFetched ?? 0)}`}
                </Text>
              )}
            </>
          )}
          {!!scan.failed?.length&&<Pressable disabled={!sources} accessibilityRole={sources?'button':'text'}
            accessibilityLabel="View failed sources" style={s.failed}
            onPress={()=>router.push('/admin/sources?filter=failed' as never)}>
            <Text style={{flex:1,color:'#984611',fontSize:12,fontWeight:'700'}} numberOfLines={2}>Failed: {scan.failed.join(', ')}</Text>
            {sources&&<Text style={{color:'#944513',fontSize:12,fontWeight:'700'}}>View ({scan.failed.length})</Text>}
          </Pressable>}
          <Text style={s.note}>
            {scan.enabled ? `Every ${scan.minutes} min · Next ${new Date(scan.next_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Schedule disabled'}
          </Text>
        </>
      )}
      <View style={s.actionsGrid}>
        <Pressable accessibilityRole="button" disabled={triggering||inProgress} accessibilityLabel="Scan Now" onPress={() => void handleScanNow()}
          android_ripple={{ color: '#1d4ed8' }}
          style={[s.actionBtn, s.primaryBtn]}>
          {triggering ? <ActivityIndicator size="small" color="white" /> : <Play size={14} color="white" />}
          <Text style={s.primaryText}>{triggering ? 'Starting...' : inProgress?'In progress':'Scan Now'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Terminal" onPress={() => router.push('/admin/live' as never)}
          android_ripple={{ color: '#dbeafe' }}
          style={s.actionBtn}>
          <Terminal size={14} color="#174eb8" />
          <Text style={s.actionText}>Terminal</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="HireDoor" onPress={() => router.push('/admin/hiredoor' as never)}
          android_ripple={{ color: '#dbeafe' }}
          style={s.actionBtn}>
          <DoorOpen size={14} color="#174eb8" />
          <Text style={s.actionText}>HireDoor</Text>
        </Pressable>
        {sources && (
          <Pressable accessibilityRole="button" accessibilityLabel="Sources" onPress={() => router.push('/admin/sources' as never)}
            android_ripple={{ color: '#dbeafe' }}
            style={s.actionBtn}>
            <Database size={14} color="#174eb8" />
            <Text style={s.actionText}>Sources</Text>
          </Pressable>
        )}
        <Pressable accessibilityRole="button" accessibilityLabel="Schedule" onPress={() => router.push('/admin/automation' as never)}
          android_ripple={{ color: '#dbeafe' }}
          style={s.actionBtn}>
          <CalendarClock size={14} color="#174eb8" />
          <Text style={s.actionText}>Schedule</Text>
        </Pressable>
      </View>
    </View>
  );
}
const s = StyleSheet.create({
  panel: { backgroundColor: 'white', borderRadius: 18, padding: 14, gap: 10, borderColor: '#cce6ed', borderWidth: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontWeight: '800', fontSize: 16, color: '#103764' },
  icon: { padding: 9, backgroundColor: '#def7f1', borderRadius: 12 },
  refreshBtn: { padding: 7, backgroundColor: '#eaf2ff', borderRadius: 9 },
  note: { color: '#475569', fontSize: 12, lineHeight: 17 },
  badge: { color: '#08695e', fontWeight: '800', backgroundColor: '#def7f1', fontSize: 10, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8 },
  failed:{flexDirection:'row',alignItems:'center',gap:8,backgroundColor:'#fff4df',borderRadius:10,paddingHorizontal:10,minHeight:44},
  track: { backgroundColor: '#e7eff9', borderRadius: 4, height: 6, overflow: 'hidden' },
  fill: { height: 6, backgroundColor: '#0d9488', borderRadius: 4 },
  actionsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 },
  actionBtn: { width: '48%', flexGrow: 1, minHeight: 42, paddingHorizontal: 10, justifyContent: 'center', alignItems: 'center', gap: 6, backgroundColor: '#eaf2ff', borderRadius: 11, flexDirection: 'row' },
  primaryBtn: { backgroundColor: '#2563eb' },
  actionText: { fontWeight: '700', fontSize: 12, color: '#174eb8' },
  primaryText: { fontWeight: '700', fontSize: 12, color: 'white' },
});
