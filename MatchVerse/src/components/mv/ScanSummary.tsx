import { useEffect, useState } from 'react';
import { View, Pressable, StyleSheet, AppState } from 'react-native';
import { router } from 'expo-router';
import { Activity, Database, CalendarClock, Terminal } from 'lucide-react-native';
import { Text } from './Typography';
import { request, type Data } from '@/lib/adminNative';

export function ScanSummary({ sources }: { sources: boolean }) {
  const [scan, set] = useState<Data>();
  const [error, failed] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      if (!active) return;
      try {
        if (AppState.currentState === 'active') {
          const value = await request('scans/control');
          if (active) { set(value); failed(false); }
        }
      } catch { if (active) failed(true); }
      finally { if (active) timer = setTimeout(read, 20000); }
    }
    timer = setTimeout(read, 0);
    return () => { active = false; clearTimeout(timer); };
  }, []);
  const progress = scan?.total ? Math.min(100, 100 * scan.completed / scan.total) : 0;
  return (
    <View style={s.panel}>
      <View style={s.row}>
        <View style={s.icon}><Activity size={21} color="#08776c" /></View>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Job scanning</Text>
          <Text style={s.note}>{error ? 'Status unavailable' : scan?.leaseActive
            ? scan.workerKind === 'windows' ? 'Windows worker connected' : 'Worker connected'
            : scan ? 'No active worker lease' : 'Checking worker'}</Text>
        </View>
        <Text style={s.badge}>{error ? 'OFFLINE' : String(scan?.phase || 'syncing').toUpperCase()}</Text>
      </View>
      {scan && !error && <>
        <View style={s.track}><View style={[s.fill, {width: `${progress}%`}]} /></View>
        <Text style={s.note}>{scan.completed} of {scan.total} processed   |   {scan.failed?.length || 0} failed{scan.current_source ? '   |   ' + scan.current_source : ''}</Text>
        <Text style={s.note}>{scan.enabled ? 'Every ' + scan.minutes + ' min   |   Next ' + new Date(scan.next_at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) : 'Schedule disabled'}</Text>
      </>}
      <View style={[s.row,{flexWrap:'wrap'}]}>
        {([['live','Terminal',Terminal],['sources','Sources',Database],['automation','Schedule',CalendarClock]] as const).map(([key,label,Icon]) =>
          key === 'sources' && !sources ? null : (
            <Pressable key={key} accessibilityRole="button" accessibilityLabel={label}
              onPress={() => router.push(('/admin/' + key) as never)}
              style={({pressed}) => [s.link, key === 'live' && {backgroundColor:'#2563eb'}, pressed && {opacity:0.7}]}>
              <Icon size={14} color={key === 'live' ? 'white' : '#174eb8'} />
              <Text style={{fontWeight:'700',fontSize:11,color:key === 'live' ? 'white' : '#174eb8'}}>{label}</Text>
            </Pressable>
          ))}
      </View>
    </View>
  );
}
const s = StyleSheet.create({
  panel: { backgroundColor:'white', borderRadius:20, padding:15, gap:10, borderColor:'#cce6ed', borderWidth:1 },
  row: {flexDirection:'row',alignItems:'center',gap:8},
  title: {fontWeight:'800',fontSize:17,color:'#103764'},
  icon: {padding:9, backgroundColor:'#def7f1',borderRadius:12},
  note: {color:'#475569',fontSize:12,lineHeight:17},
  badge: {color:'#08695e',fontWeight:'800',backgroundColor:'#def7f1',fontSize:10,padding:7,borderRadius:9},
  track: {backgroundColor:'#e7eff9',borderRadius:4,height:6,overflow:'hidden'},
  fill: {height:6,backgroundColor:'#0d9488',borderRadius:4},
  link: {flexGrow:1,minWidth:68,paddingHorizontal:5,minHeight:44,justifyContent:'center',alignItems:'center',gap:3,backgroundColor:'#eaf2ff',borderRadius:12,flexDirection:'row'},
});
