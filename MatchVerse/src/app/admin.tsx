import { watchAdminChanges } from '@/lib/adminWatch';
import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { ScanSummary } from '@/components/mv/ScanSummary';
import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  View,

} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { ArrowLeft, RefreshCw, ChevronRight, ShieldCheck, ChartColumn, FileText, Activity, Briefcase, Database, Terminal, DoorOpen, Clock, Users, KeyRound, LifeBuoy, Brain, Bell, Building2, Megaphone, CreditCard, Layers, Ticket, Lock, History, Settings, X } from 'lucide-react-native';
import { Text, TextInput } from '@/components/mv/Typography';
import { SalaryLabel } from '@/components/mv/SalaryLabel';
import { LiveScrapingCard } from '@/components/mv/LiveScrapingCard';
import { RazorpayTestCheckoutCard } from '@/components/mv/RazorpayTestCheckoutCard';
import { useAuth } from '@/providers/AuthProvider';
import { isVerifiedAdmin } from '@/lib/adminAccess';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import {
  sections,
  isAdminApiConfigured,
  request,
  loadSection,
  clearAdminReads, invalidateAdminReads,
  execute,
  visible,
  type Action,
  type Row,
  type Section,
} from '@/lib/adminNative';
const icons = { overview: ChartColumn, reports: FileText, health: Activity, jobs: Briefcase,
  sources: Database, live: Terminal, hiredoor: DoorOpen, automation: Clock, users: Users, roles: KeyRound,
  tickets: LifeBuoy, ai: Brain, notifications: Bell, content: Building2, promotions: Megaphone,
  payments: CreditCard, subscriptions: Layers, coupons: Ticket,
  security: Lock, audit: History, settings: Settings };
const searchTerms:Partial<Record<Section,string>>={
  promotions:'offers campaigns banners home',subscriptions:'plans membership grants trials',automation:'schedule cron frequency',live:'terminal scan worker logs',hiredoor:'hiredoor scraper tech non-tech pages jobs',settings:'feature controls maintenance limits',audit:'events history errors',health:'diagnostics smtp database',tickets:'help replies',ai:'resume articles providers',payments:'sandbox checkout razorpay',
};
function matchesTool(t:typeof sections[number],q:string){
  return [t[1],t[3],searchTerms[t[0]]].join(' ').toLowerCase().includes(q.trim().toLowerCase());
}
const visibilityStops = ['draft','hidden','published','expired'] as const;
function VisibilityControl({item,review}:{item:Row;review:(action:Action)=>void}){
  const [position,choose]=useState(Math.max(0,visibilityStops.findIndex(v=>v===item.status)));
  const width=useRef(1);
  const at=(x:number)=>choose(Math.max(0,Math.min(3,Math.round(3*x/width.current))));
  const fraction=(['0%','33.33%','66.67%','100%'] as const)[position];
  const action=item.actions.find(a=>a.route.endsWith('/status')&&a.body?.status===visibilityStops[position]);
  return <View style={{gap:4}}>
    <Text style={s.title}>Job visibility</Text>
    <View accessible accessibilityRole="adjustable" accessibilityLabel="Job visibility" accessibilityValue={{min:0,max:3,now:position,text:visibilityStops[position]}}
      accessibilityActions={[{name:'increment'},{name:'decrement'}]} onAccessibilityAction={e=>choose(n=>Math.max(0,Math.min(3,n+(e.nativeEvent.actionName==='increment'?1:-1))))}
      onLayout={e=>{width.current=Math.max(1,e.nativeEvent.layout.width)}}
      onStartShouldSetResponder={()=>true} onResponderGrant={e=>at(e.nativeEvent.locationX)} onResponderMove={e=>at(e.nativeEvent.locationX)}
      style={{height:44,justifyContent:'center'}}>
      <View pointerEvents="none" style={{height:6,borderRadius:3,backgroundColor:'#cbd5e1',justifyContent:'center',marginHorizontal:9}}>
        <View style={{width:fraction,height:6,backgroundColor:'#08776c',borderRadius:3}}/>
        <View style={{position:'absolute',left:fraction,marginLeft:-9,width:18,height:18,borderRadius:9,backgroundColor:'#08776c'}}/>
      </View>
    </View>
    <View style={s.row}>{visibilityStops.map((v,i)=>button(v,()=>choose(i),i===position))}</View>
    {action&&button('Review: '+action.label,()=>review(action),true)}
  </View>;
}
const filters: Record<string, string[]> = {
  audit:['success','failed'],
  users:['candidate','admin'],
  jobs: ['published', 'hidden', 'draft', 'expired','pay listed'],
  sources: ['enabled','operational', 'ready', 'failed', 'disabled', 'blocked'],
  tickets: ['open', 'in_progress', 'resolved'],
};
const choices:Record<string,string[]>={
  cadence:['monthly','yearly','promotional'],access:['free','disabled'],audience:['test','selected','public'],
  eligibility:['any','first'],discount:['percent','fixed'],placement:['plans','home','profile','matches'],
};
const button = (text: string, press: () => void, selected = false) => (
  <Pressable key={text} accessibilityRole="button" style={[s.button, selected && s.selected]} onPress={press}>
    <Text style={{ color: selected ? 'white' : '#0c6658', fontWeight: '600' }}>{text}</Text>
  </Pressable>
);
function useAccess() {
  const id = useAuth().user?.id;
  const [verified, set] = useState('');
  const [error, fail] = useState('');
  useFocusEffect(
    useCallback(() => {
      let active = true;
      fail('');
      set('');
      if (!id) fail('Sign in to access the Admin dashboard.');
      if (id)
        void isVerifiedAdmin(id)
          .then((ok) => {
            if (active) {
              if (ok) set(id);
              else fail('A verified administrator account is required.');
            }
          })
          .catch(() => {
            if (active) fail('Could not verify account. Check your connection.');
          });
      return () => {
        active = false;
        set('');
      };
    }, [id]),
  );
  return { verified: !!id && id === verified, error };
}
export default function NativeAdmin() {
  const { section, filter } = useLocalSearchParams<{ section?: string;filter?:string }>();
  const item = sections.find((t) => t[0] === section);
  const { verified, error } = useAccess();
  return (
    <SafeAreaView style={s.safe}>
      <View style={s.bar}>
        <Pressable
          accessibilityLabel="Go back"
          hitSlop={12}
          onPress={() =>
            router.canGoBack() ? router.back() : router.replace(section ? ('/admin' as never) : '/profile')
          }
        >
          <ArrowLeft color="#0f172a" />
        </Pressable>
        <Text style={[s.title, { flex: 1 }]}>{item?.[1] || 'Admin dashboard'}</Text>
        {item ? React.createElement(icons[item[0]],{size:21,color:'#08776c'}) : <ShieldCheck color="#0d9488" />}
      </View>
      {!verified ? (
        error ? (
          <Text style={s.error}>{error}</Text>
        ) : (
          <ActivityIndicator />
        )
      ) : section && !item ? (
        <Text style={s.error}>Unknown section</Text>
      ) : (
        <Panel key={(section||'main')+'-'+(filter||'')} section={item?.[0]} initialFilter={filter} />
      )}
    </SafeAreaView>
  );
}
function openMetric(key:string){
  const suffix=key==='jobs'?'?filter=published':key==='sources'?'?filter=enabled':'';
  router.push(('/admin/'+key+suffix) as never);
}
function Panel({ section, initialFilter }: { section?: Section;initialFilter?:string }) {
  const [expanded, expand] = useState('');
  const [details, showDetails] = useState(false);
  const [scanRevision, updateScan] = useState(0);
  const [updatedAt,stamp]=useState('');
  const [showSecondary,toggleSecondary]=useState(false);
  const [actionRow, showActions] = useState('');
  const [query, search] = useState(''),
    [term, apply] = useState(''),
    [page, go] = useState(0),
    [days, period] = useState(7),
    [filter, choose] = useState(section&&initialFilter&&filters[section]?.includes(initialFilter)?initialFilter:'');
  const [data, set] = useState<Awaited<ReturnType<typeof loadSection>>>(),
    [overview, setOverview] = useState<Record<string, any> | null>(null),
    [rtLive, setRtLive] = useState(false),
    [error, fail] = useState(''),
    [busy, wait] = useState(true),
    [pulling, setPulling] = useState(false);
  const [action, edit] = useState<Action>(),
    [values, form] = useState<Record<string, string>>({}),
    [pendingConfirm, setPendingConfirm] = useState<{ a: Action; subject: string; v: Record<string, string> } | null>(null),
    [statusDialog, setStatusDialog] = useState<{ title: string; body: string; loading?: boolean; isError?: boolean } | null>(null),
    [saving, save] = useState(false);
  const serial = useRef(0),
    lock = useRef(false);
  const refresh = useCallback(
    async (quiet = false) => {
      const n = ++serial.current;
      if (!quiet) {
        wait(true);
      }
      try {
        const result = section
          ? await loadSection(section, page, term, days, filter)
          : { access: await request('permissions'), rows: [], more: false };
        if (!section) {
          if (!visible(result.access.permissions,'overview')) setOverview(null);
          else request('overview')
            .then((o) => {
              if (n === serial.current) setOverview(o);
            })
            .catch(() => { if (n === serial.current) fail('Could not refresh statistics. Pull down to retry.'); });
        }
        if (n === serial.current) {
          set(result);
          stamp(new Date().toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit',second:'2-digit'}));
          fail('');
        }
      } catch (e) {
        if (n === serial.current) {
          if (!quiet) { set(undefined);setOverview(null); }
          fail(e instanceof Error ? e.message : 'Could not load data');
        }
      } finally {
        if (n === serial.current) wait(false);
      }
    },
    [section, page, term, days, filter],
  );
  useFocusEffect(useCallback(() => {
    const initial=setTimeout(()=>void refresh(),0);
    const timer = setInterval(() => {
      if (lock.current || AppState.currentState !== 'active') return;
      if (section==='sources') invalidateAdminReads('sources','catalog');
      void refresh(true);
    }, section==='live'||section==='hiredoor'||section==='automation' ? 15000 : 45000);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
      serial.current++;
    };
  }, [refresh, section]));

  // Auto-reconnect when disconnected (if HTTPS endpoint is configured)
  useFocusEffect(useCallback(() => {
    if (!error || !isAdminApiConfigured) return;
    const retry = setInterval(() => {
      if (!lock.current && AppState.currentState==='active') void refresh(true);
    }, 15000);
    return () => clearInterval(retry);
  }, [error, refresh]));

  useFocusEffect(useCallback(() => {
    const sb=isSupabaseConfigured ? getSupabaseClient() : null;
    let pending: ReturnType<typeof setTimeout> | undefined;
    let current=true;
    const invalidate=(...keys:string[])=>{
      invalidateAdminReads(...keys);
      if (pending || !current) return;
      pending=setTimeout(()=>{
        pending=undefined;
        if (current && !lock.current && AppState.currentState==='active') {
          void refresh(true);
        }
      },500);
    };
    const channel=sb?.channel('mv-admin-realtime-'+(section||'hub'));
    let subscribedTables=0;
    const listen=(table:string,...paths:string[])=>{
      subscribedTables++;
      channel?.on('postgres_changes',{event:'*',schema:'public',table},()=>invalidate(...paths));
    };
    if (!section || ['overview','reports'].includes(section)) {
      listen('job_applications','overview','reports');
      listen('application_events','overview','reports');
    }
    if (!section || ['tickets','overview','reports'].includes(section)) {
      listen('support_tickets','support','overview','reports');
      listen('support_replies','support','overview','reports');
    }
    if (section && ['promotions','coupons','subscriptions','settings'].includes(section)) listen('mv_config_signal','configuration');
    if (section==='notifications') listen('notifications','content','delivery');
    if (!section || ['promotions','notifications','content','overview'].includes(section)) listen('promotions','content','overview');
    if (!section || ['subscriptions','coupons','payments','overview'].includes(section)) listen('billing_items','billing','transactions','overview');
    if(subscribedTables) channel?.subscribe(status=>{if(current)setRtLive(status==='SUBSCRIBED')});
    const foreground=AppState.addEventListener('change',state=>{if(state==='active'){if(!section)updateScan(v=>v+1);clearAdminReads();invalidate('overview','scans/control')}});
    return ()=>{current=false;clearTimeout(pending);foreground.remove();if(channel)void sb?.removeChannel(channel)};
  },[section,refresh]));
  const owner=data?.access.role==='super_admin';
  useFocusEffect(useCallback(()=>{
    if(!owner||!isAdminApiConfigured)return;
    return watchAdminChanges(()=>{
      if(lock.current)return;
      if(!section)updateScan(v=>v+1);
      void refresh(true);
    });
  },[owner,refresh,section]));
  const refreshScans = useCallback(() => void refresh(true), [refresh]);
  const remote = section === 'users' || section === 'jobs';
  const rows = useMemo(
    () =>
      data?.rows.filter(r=>section!=='audit'||!filter||(filter==='failed'?Number(r.outcome)>=400:Number(r.outcome)<400)).filter(r=>showSecondary||!r.secondary||!!query.trim()).filter(
        (r) => remote || (r.title + ' ' + r.info + ' ' + (r.status || '')+' '+(r.searchKey||'')).toLowerCase().includes(query.trim().toLowerCase()),
      ) || [],
    [data,query,remote,showSecondary,section,filter],
  );

  function confirm(a: Action, subject: string, v: Record<string, string>) {
    setPendingConfirm({ a, subject, v });
  }
  async function runConfirmed() {
    if (!pendingConfirm || lock.current) return;
    const { a, v } = pendingConfirm;
    setPendingConfirm(null);
    lock.current = true;
    save(true);
    try {
      const normalized = { ...v };
      for (const k of Object.keys(normalized)) {
        if (k.endsWith('_at') && normalized[k]) {
          const parsed = new Date(normalized[k].trim());
          if (!Number.isNaN(parsed.getTime())) normalized[k] = parsed.toISOString();
        }
      }
      const submitted = a.body?.id === 'auto'
        ? { ...a, body: { ...a.body, id: (await request('request-id')).id } }
        : a;
      const result = await execute(submitted, normalized);
      edit(undefined);
      form({});
      if (a.route === 'email/verify') setStatusDialog({ title: 'SMTP Status', body: String(result.state) });
      else if (result.summary)
        setStatusDialog({
          title: 'Official Links Verified',
          body: String(result.summary.liveOk) + ' verified of ' + result.summary.totalChecked,
        });
      else setStatusDialog({ title: 'Action Completed', body: a.label });
      await refresh(true);
    } catch (e) {
      setStatusDialog({
        title: 'Request Failed',
        body: e instanceof Error ? e.message : 'Refresh to check status.',
        isError: true,
      });
    } finally {
      save(false);
      lock.current = false;
    }
  }
  function open(a: Action, r: Row) {
    if(a.method==='GET'&&a.route.endsWith('/details')){
      const loading = { title: r.title, body: 'Loading job details...', loading: true };
      setStatusDialog(loading);
      void request(a.route).then(j=>{
        const body=[j.company_name,j.companies?.industry,j.location,j.remote?'Remote':null,j.employment_type,
          'Pay: '+(j.salary_text||'Not disclosed'),'Experience: '+(j.experience_level||[j.min_years,j.max_years].filter(x=>x!=null).join(' - ')||'Not disclosed'),
          'Skills: '+(j.skills?.join(', ')||'Not disclosed'),
          'Posted: '+(j.posted_at?new Date(j.posted_at).toLocaleDateString():'Not disclosed'),
          'Deadline: '+(j.expires_at?new Date(j.expires_at).toLocaleDateString():'Not disclosed'),
          j.source_id,j.apply_url,j.description_text||'No description disclosed'].filter(Boolean).join('\n');
        setStatusDialog(current => current === loading ? {title:r.title,body} : current);
      }).catch(()=>setStatusDialog(current => current === loading ? {title:'Details unavailable',body:'Please try again.',isError:true} : current));
      return;
    }
    if (a.fields) {
      edit({ ...a, label: a.label+' - '+r.title, body: { ...a.body } });
      form(Object.fromEntries(a.fields.map((k) => [k, String(a.body?.[k] ?? '')])));
    } else confirm(a, r.title, {});
  }
  const common = (
    <>
      {(!section || ['sources','jobs','users','tickets','audit','content','subscriptions','coupons','promotions','roles','ai','automation','settings'].includes(section)) && <View style={s.row}>
        <TextInput
          style={[s.input, { flex: 1 }]}
          value={query}
          placeholder={
            section === 'users'
              ? 'Search users by name or email...'
              : section === 'jobs'
                ? 'Search jobs by title or company...'
                : section === 'sources'
                  ? 'Search job sources...'
                  : section === 'tickets'
                    ? 'Search support tickets...'
                    : section === 'audit'
                      ? 'Search audit events...'
                      : section ? 'Search '+sections.find(t=>t[0]===section)?.[1].toLowerCase()+'...' : 'Search admin sections...'
          }
          returnKeyType="search"
          onChangeText={(v) => {
            search(v);
            if (!v) {
              apply('');
              go(0);
            }
          }}
          onSubmitEditing={() => {
            apply(query.trim());
            go(0);
          }}
        />
        {!!query && <Pressable accessibilityLabel="Clear search" accessibilityRole="button" style={s.clear} onPress={() => {search('');apply('');go(0);}}><X size={17} color="#39587a" /></Pressable>}
        {remote &&
          button(
            'Find',
            () => {
              apply(query.trim());
              go(0);
            },
            true,
          )}
        {!section&&<Pressable accessibilityLabel="Refresh" accessibilityRole="button" style={s.button} onPress={() => { clearAdminReads(); updateScan(v=>v+1); void refresh(); }}>
          <RefreshCw size={19} color="#096c62" />
        </Pressable>}
      </View>}
      {!!error && (
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      )}

    </>
  );
  if (!section)
    return (
      <ScrollView
        contentContainerStyle={s.list}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => { clearAdminReads();updateScan(v=>v+1);setPulling(true);void refresh(true).finally(()=>setPulling(false)); }} colors={['#096c62']} />}
      >
        {!query && <View style={s.hero}>
          <View style={[s.row, { justifyContent: 'space-between' }]}>
            <Text style={{ color: 'white', fontSize: 20, fontWeight: '700' }}>MatchVerse</Text>
            {(() => {
              const apiOk = isAdminApiConfigured && !error && !!data;
              const status = !apiOk
                ? error || !isAdminApiConfigured
                  ? 'OFFLINE'
                  : 'SYNC'
                : rtLive
                  ? 'LIVE'
                  : 'ONLINE';
              const dotColor =
                status === 'LIVE' || status === 'ONLINE' ? '#14b8a6' : status === 'OFFLINE' ? '#ef4444' : '#f59e0b';
              return (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#11447a', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 }}>
                  <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: dotColor }} />
                  <Text style={{ color: '#e2e8f0', fontSize: 11, fontWeight: '700' }}>{status}</Text>
                </View>
              );
            })()}
          </View>
          <View style={[s.row, { justifyContent: 'space-between' }]}>
            <Text style={{ color: '#a5f3e5', fontSize: 12, textTransform: 'capitalize' }}>
              {data?.access.role?.replace(/_/g, ' ') || (error?'Connection unavailable':'Checking permissions')}
            </Text>
            {!!overview?.updatedAt && (
              <Text style={{ color: '#cbd5e1', fontSize: 11 }}>
                Updated {new Date(overview.updatedAt).toLocaleTimeString('en-IN', { hour12: true })}
              </Text>
            )}
          </View>
          {overview && data && visible(data.access.permissions,'overview') && (
            <View style={{ gap: 8, marginTop: 8 }}>
              {[
                [
                  ['Published jobs', overview.totalJobs, 'jobs'],
                  ['Users', overview.totalUsers, 'users'],
                ],
                [
                  ['Active sources', overview.activeSources, 'sources'],
                  ['Companies', overview.totalCompanies, 'content'],
                ],
              ].map((pair, rIdx) => (
                <View key={rIdx} style={{ flexDirection: 'row', gap: 8 }}>
                  {pair.map(([label, value, key]) => {
                    const allowed = data && visible(data.access.permissions, sections.find((t) => t[0] === key)![2]);
                    return (
                      <Pressable
                        key={String(key)}
                        disabled={!allowed}
                        accessibilityRole={allowed ? 'button' : 'text'}
                        accessibilityLabel={label + ' ' + String(value ?? 'Unavailable')}
                        android_ripple={allowed ? { color: '#205fa5' } : undefined}
                        onPress={() => openMetric(String(key))}
                        style={s.stat}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                          <Text style={{ color: 'white', fontSize: 20, fontWeight: '700' }}>
                            {typeof value === 'number' ? value.toLocaleString('en-IN') : '-'}
                          </Text>
                          {!!allowed && <ChevronRight size={14} color="#91e3dc" />}
                        </View>
                        <Text style={{ color: '#d5e9ff', fontSize: 12 }} numberOfLines={1}>{label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              ))}
              <Pressable accessibilityRole="button" accessibilityState={{expanded:details}} onPress={()=>showDetails(v=>!v)} style={s.detailToggle}>
                <Text style={{color:'#b2f5ec',fontSize:13,fontWeight:'600'}}>{details?'Hide details':'More statistics'}</Text>
                <ChevronRight size={16} color="#b2f5ec" style={{transform:[{rotate:details?'270deg':'90deg'}]}} />
              </Pressable>
              {details && <>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                {[
                  ['Today', overview.jobsToday],
                  ['Remote', overview.remoteJobs],
                  ['Intern', overview.internJobs],
                  ['Hidden', overview.hiddenJobs],
                  ['Expired', overview.expiredJobs],
                  ['Tech', overview.techJobs],
                  ['Non-Tech', overview.nonTechJobs],
                  ['Apps', overview.applicationsCount],
                  ['Resumes', overview.resumesCount],
                  ['Scans OK', overview.completedScans],
                  ['Failed', overview.failedScans],
                ]
                  .filter(([, val]) => typeof val === 'number')
                  .map(([label, val]) => (
                    <View
                      key={String(label)}
                      style={{
                        backgroundColor: 'rgba(255,255,255,0.12)',
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 8,
                      }}
                    >
                      <Text style={{ color: '#e2e8f0', fontSize: 11, fontWeight: '600' }}>
                        {String(label)}: {Number(val).toLocaleString('en-IN')}
                      </Text>
                    </View>
                  ))}
              </View>
              <Text style={{ color: '#cbd5e1', fontSize: 11 }}>
                {overview.nextCron?.next_run_at
                  ? `Next cron: ${overview.nextCron.name} (${new Date(overview.nextCron.next_run_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true })})`
                  : overview.lastScanAt
                    ? `Last scan: ${new Date(overview.lastScanAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true })}`
                    : 'No scans recorded yet'}
              </Text>
              </>}
            </View>
          )}
        </View>}
        {!query && data && visible(data.access.permissions, 'scans') && <ScanSummary revision={scanRevision} sources={visible(data.access.permissions, 'sources')} />}
        {common}
        {data && !!query.trim() && !sections.some((t) => visible(data.access.permissions, t[2]) && matchesTool(t,query)) ? <Text style={s.note}>No matching admin tools.</Text> : null}
        {data &&
          [...new Set(sections.map((t) => t[3]))].sort((a,b)=>Number(a==='System')-Number(b==='System')).map((group) => {
            const list = sections.filter(
              (t) =>
                t[3] === group &&
                visible(data.access.permissions, t[2]) &&
                matchesTool(t,query),
            );
            if (!list.length) return null;
            const searching=!!query.trim();
            const openGroup=expanded===group || searching;
            const Icon=icons[list[0][0]];
            return (
              <View key={group} style={s.group}>
                {!searching && <Pressable accessibilityRole="button" accessibilityLabel={group}
                  accessibilityState={{expanded:openGroup}} style={s.groupHead}
                  onPress={()=>expand(openGroup?'':group)}>
                  <View style={[s.glyph,openGroup && {backgroundColor:'#daf7f0'}]}>
                    <Icon size={18} color={openGroup?'#077669':'#225bb8'} />
                  </View>
                  <View style={{flex:1,gap:3}}>
                    <Text style={s.sectionGroupTitle}>{group}</Text>
                    {!openGroup&&<Text numberOfLines={1} style={s.subtle}>{list.map(t=>t[1]).join('  /  ')}</Text>}
                  </View>
                  <ChevronRight size={17} color="#627c98" style={{transform:[{rotate:openGroup?'90deg':'0deg'}]}} />
                </Pressable>}
                {openGroup && list.map(([key,label])=>(
                  <Pressable key={key} accessibilityRole="button" accessibilityLabel={label}
                    android_ripple={{color:'#e0f2fe'}} style={[s.tool,searching&&{paddingLeft:16}]}
                    onPress={()=>router.push(('/admin/'+key) as never)}>
                    <Text style={{flex:1,color:'#174b88',fontWeight:'600'}}>{label}</Text>
                    <ChevronRight size={15} color="#6886a6" />
                  </Pressable>
                ))}
              </View>
            );
          })}
      </ScrollView>
    );
  return (
    <>
      <FlatList
        initialNumToRender={8} maxToRenderPerBatch={8} windowSize={7}
        data={rows}
        contentContainerStyle={s.list}
        keyboardShouldPersistTaps="handled"
        keyExtractor={(r, i) => r.title + i}
        refreshControl={
          <RefreshControl
            refreshing={pulling}
            onRefresh={() => {
              clearAdminReads();
              setPulling(true);
              void refresh(true).finally(() => setPulling(false));
            }}
            colors={['#096c62']}
          />
        }
        ListHeaderComponent={
          <View style={{ gap: 10 }}>
            {section!=='live'&&section!=='hiredoor'&&<>
              <View style={s.syncLine}>
                <View style={[s.dot,error?{backgroundColor:'#bc3c43'}:busy?{backgroundColor:'#d97706'}:null]} />
                <Text style={{flex:1,color:'#45617e',fontSize:12}}>{error?'Refresh failed':busy?'Refreshing...':updatedAt?'Updated '+updatedAt:'Loading...'}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Refresh section" hitSlop={6}
                  disabled={busy||pulling} style={s.reload}
                  onPress={()=>{clearAdminReads();void refresh()}}>
                  {busy&&!pulling?<ActivityIndicator size="small" color="#225bb8"/>:<RefreshCw size={16} color="#225bb8"/>}
                </Pressable>
              </View>
              {common}
            </>}
            {section === 'live' && (
              <LiveScrapingCard view="general" onChanged={refreshScans} />
            )}
            {section === 'hiredoor' && (
              <LiveScrapingCard view="hiredoor" onChanged={refreshScans} />
            )}
            {section==='payments'&&button(showSecondary?'Close sandbox':'Open payment sandbox',()=>toggleSecondary(v=>!v))}
            {section==='payments' && showSecondary && (
              <RazorpayTestCheckoutCard />
            )}
            {(section === 'live' || section === 'hiredoor') && !!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
            {data?.rows.some(r=>r.secondary)&&!query.trim()&&button((showSecondary?'Hide ':'Show ')+(section==='users'?'demo accounts':section==='audit'?'session checks':'archived and legacy items'),()=>toggleSecondary(v=>!v))}
            {section === 'sources' && <>
              <Text style={s.title}>{rows.length} {rows.length === 1 ? 'source' : 'sources'}</Text>
              <Text style={s.note}>Operational: successful scan in the last 7 days. Ready: enabled and configured.</Text>
            </>}
            {filters[section] && (
              <View style={s.row}>
                {['', ...filters[section]].map((f) =>
                  button(
                    f ? f[0].toUpperCase() + f.slice(1).replaceAll('_',' ') : 'All',
                    () => {
                      choose(f);
                      go(0);
                    },
                    filter === f,
                  ),
                )}
              </View>
            )}
            {section === 'reports' && (
              <View style={s.row}>
                {[1, 7, 30, 90].map((n) => button(n + 'd', () => period(n), days === n))}
                {!!rows.length && !busy && !error &&
                  button(
                    'Share CSV',
                    () =>
                      void Share.share({
                        message:
                          'Metric,Count,Period\n' +
                          rows.map((r) => r.title + ',' + r.info.replace(' · ', ',')).join('\n'),
                      }),
                  )}
              </View>
            )}
          </View>
        }
        ListEmptyComponent={!busy && !error ? <Text style={s.note}>No matching records.</Text> : undefined}
        renderItem={({ item, index }) => {
          const destination=item.destination;
          if(section==='overview'||section==='reports'){
            const Icon=destination?icons[destination]:section==='reports'?ChartColumn:Activity;
            const value=section==='reports'?item.metric:item.info;
            const numeric=value!=null&&/^\d+$/.test(String(value));
            return <Pressable style={s.metricCard} disabled={!destination}
              accessibilityRole={destination?'button':'text'} accessibilityLabel={destination?'Open '+item.title:item.title}
              onPress={()=>destination&&openMetric(destination)}>
              <View style={s.glyph}><Icon color="#08776c" size={18}/></View>
              <View style={{flex:1,gap:3}}>
                <Text style={{fontSize:14,fontWeight:'700',color:'#153738'}}>{item.title}</Text>
                {!!item.period&&<Text style={s.subtle}>{item.period==='Current'?'Current total':'Last '+item.period.replace(/^1 days$/,'1 day')}</Text>}
                {!numeric&&<Text style={s.note}>{value??'Unavailable'}</Text>}
              </View>
              {numeric&&<Text style={s.metricValue}>{Number(value).toLocaleString('en-IN')}</Text>}
              {!!destination&&<ChevronRight size={16} color="#6582a6"/>}
            </Pressable>;
          }
          if(section==='settings'&&item.actions.length===1&&item.actions[0].label==='Configure'){
            return <Pressable accessibilityRole="button" accessibilityLabel={'Configure '+item.title}
              style={s.metricCard} onPress={()=>open(item.actions[0],item)}>
              <View style={{flex:1,gap:4}}><Text style={s.sectionGroupTitle}>{item.title}</Text><Text style={s.subtle}>{item.info}</Text></View>
              <Text style={s.status}>Configure</Text><ChevronRight size={16} color="#5587a9"/>
            </Pressable>;
          }
          const moderation=section==='jobs'&&item.actions.some(a=>a.route.endsWith('/status'));
          const actions=moderation?item.actions.filter(a=>!a.route.endsWith('/status')):item.actions;
          return (
          <View style={s.card}>
            <View style={s.row}>
              <Text style={[s.title,{flexGrow:1,flexShrink:1,fontSize:16}]}>{item.title}</Text>
              {!!item.status&&<Text style={[s.status,item.outcome===undefined&&!['operational','published'].includes(item.status)&&s.neutral,Number(item.outcome)>=400&&s.failure]}>{item.status}</Text>}
            </View>
            {!!item.info&&<Text selectable style={s.note}>{item.info}</Text>}
            {!!item.detail&&<Pressable accessibilityRole="button" accessibilityLabel="Event details" hitSlop={6}
              onPress={()=>showActions(v=>v===item.title+index?'':item.title+index)}>
              <Text selectable={actionRow===item.title+index} style={s.linkText}>{actionRow===item.title+index?item.detail:'Event details'}</Text>
            </Pressable>}
            {item.pay!==undefined&&<SalaryLabel value={item.pay}/>}
            {moderation&&<VisibilityControl key={String(item.actions.find(a=>a.route.endsWith('/status'))?.route)+item.status} item={item} review={a=>open(a,item)}/>}
            {!!actions.length && (
              <View style={s.row}>
                {actions.slice(0,actionRow===item.title+index||actions.length<=3?undefined:2)
                  .map(a=>button(a.label,()=>open(a,item),a.route==='configuration'&&/^(Draft |Publish |Resume$)/.test(a.label)))}
                {actions.length>3 && button(actionRow===item.title+index?'Less':'More actions',
                  ()=>showActions(v=>v===item.title+index?'':item.title+index))}
              </View>
            )}
          </View>
        );}}
        ListFooterComponent={
          <View style={s.row}>
            {page > 0 && button('Previous', () => go(page - 1))}
            {data?.more && button('Next page', () => go(page + 1))}
          </View>
        }
      />
      <Modal
        transparent
        visible={!!action && !pendingConfirm && !statusDialog}
        animationType="slide"
        onRequestClose={() => {
          if (!saving) edit(undefined);
        }}
      >
        <KeyboardAvoidingView
          behavior="padding"
          style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: '#0f172a88' }}
        >
          <ScrollView
            style={{
              maxHeight: '88%',
              backgroundColor: 'white',
              borderTopLeftRadius: 22,
              borderTopRightRadius: 22,
            }}
            contentContainerStyle={s.list}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={s.title}>{action?.label}</Text>
            {action?.fields?.filter(k=>(k!=='targets'||values.audience==='selected')&&
              (action.kind!=='configuration'||values.audience!=='public'||!['plan','coupon','price','original','trialDays','cadence'].includes(k))).map((k) => (
              <View key={k} style={{ gap: 6 }}>
                <Text style={s.note}>
                  {({identifier:'ID (optional, defaults to name)',targets:'Selected account IDs (comma separated)',price:'Test price in paise',original:'Original price in paise',dailyLimit:'Daily requests (0 = unlimited)',trialDays:'Trial days',perUser:'Limit per account',intervalMinutes:'Minimum minutes between scheduled scans',plan:'Plan ID',minimum:action.kind==='configuration'?'Minimum in paise':'Minimum version code'} as Record<string,string>)[k]||k.replace(/_/g,' ')}
                  {k === 'intervalMinutes' && ' (0 uses the global schedule, or enter 30 to 10080)'}
                  {k.endsWith('_at')
                    ? ' (Pick preset or YYYY-MM-DD HH:mm)'
                    : k === 'priority' && section === 'tickets'
                      ? ' (normal, high, urgent)'
                      : ''}
                </Text>
                {k.endsWith('_at') && (
                  <View style={s.row}>
                    {button('Choose date and time',()=>{
                      const initial=new Date(values[k]||Date.now());
                      DateTimePickerAndroid.open({mode:'date',value:Number.isNaN(initial.getTime())?new Date():initial,onChange:(event,date)=>{
                        if(event.type!=='set'||!date)return;
                        DateTimePickerAndroid.open({mode:'time',value:date,onChange:(event,time)=>{
                          if(event.type!=='set'||!time)return;
                          date.setHours(time.getHours(),time.getMinutes(),0,0);
                          form(old=>({...old,[k]:date.toISOString()}));
                        }});
                      }});
                    })}
                    {[
                      ['Now', 0],
                      ['+7d', 7],
                      ['+30d', 30],
                      ['+90d', 90],
                      ['+1yr', 365],
                    ].map(([lbl, d]) => (
                      <Pressable
                        key={String(lbl)}
                        style={s.chipBtn}
                        onPress={() => {
                          const iso = new Date(Date.now() + Number(d) * 86_400_000).toISOString();
                          form((old) => ({ ...old, [k]: iso }));
                        }}
                      >
                        <Text style={{ color: '#0c6658', fontSize: 12, fontWeight: '700' }}>{lbl}</Text>
                      </Pressable>
                    ))}
                  </View>
                )}
                {choices[k]?<View style={s.row}>{choices[k].filter(v=>v!=='public'||!action.body?.key?.startsWith('coupon:')).map(v=>button(v==='disabled'&&action.body?.key==='feature:maintenance'?'Pause supported features':v==='public'?'Everyone':v==='test'?'Testers':v==='selected'?'Selected accounts':v,()=>form(old=>({...old,[k]:v,...(k==='audience'&&v==='public'?action.body?.key?.startsWith('plan:')?{price:'0',original:'0',trialDays:'0'}:action.body?.key?.startsWith('offer:')?{plan:'free',coupon:''}:{}:{})})),values[k]===v))}</View>:<TextInput
                  style={s.input}
                  accessibilityLabel={k}
                  placeholder={
                    k.endsWith('_at')
                      ? 'YYYY-MM-DDTHH:mm:ssZ'
                      : k === 'priority' && section === 'tickets'
                        ? 'normal, high, or urgent'
                        : k === 'email'
                          ? 'Enter email address'
                          : k === 'applyUrl' || k === 'destination' || k === 'url'
                            ? 'https://...'
                            : 'Enter ' + k.replace(/_/g, ' ')
                  }
                  keyboardType={/^(minutes|intervalMinutes|hour_ist|minute_ist|interval_minutes|duration|price|original|value|dailyLimit|perUser|total|trialDays|amount_minor|discount_percent|trial_days|minimum)$/.test(k) ? "number-pad" : "default"}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry={action.secret}
                  multiline={!action.secret && ['body', 'answer', 'descriptionText', 'notes'].includes(k)}
                  value={values[k]}
                  onChangeText={(v) => form((old) => ({ ...old, [k]: v }))}
                />}
              </View>
            ))}
            {action?.kind==='configuration'&&<View style={s.card}>
              <Text style={s.title}>{values.name||'Preview'}</Text>
              {!!values.badge&&<Text style={{color:'#08776c'}}>{values.badge}</Text>}
              {!!values.description&&<Text style={s.note}>{values.description}</Text>}
              {values.price!==undefined&&values.audience!=='public'&&<Text style={s.note}>INR {(Number(values.price)/100).toFixed(2)} / {values.cadence}</Text>}
              {!!values.benefits&&<Text style={s.note}>{values.benefits}</Text>}
              <Text style={s.note}>{values.audience==='public'?'Everyone':'Preview audience'}{values.placement?' / '+values.placement:''}. Save a draft, then publish.</Text>
            </View>}
            {saving ? (
              <ActivityIndicator />
            ) : (
              <View style={s.row}>
                {button('Cancel', () => {
                  edit(undefined);
                  form({});
                })}
                <Pressable accessibilityRole="button" style={[s.button,s.selected]} onPress={()=>action&&confirm(action,action.label,values)}><Text style={{color:"white"}}>Review</Text></Pressable>
              </View>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
      <Modal transparent visible={!!pendingConfirm} animationType="fade" onRequestClose={() => setPendingConfirm(null)}>
        <View style={{ flex: 1, backgroundColor: '#0f172a88', justifyContent: 'center', padding: 24 }}>
          <View style={[s.card,{maxHeight:'90%'}]}>
            <Text style={s.title}>{pendingConfirm?.a.label}?</Text>
            <ScrollView>
            {pendingConfirm?.a.secret ? <Text style={s.note}>Save encrypted credentials on the server?</Text>
              : pendingConfirm?.a.route==='configuration' && pendingConfirm.a.body?.state==='published' ? (
                <View style={s.reviewField}>
                  <Text style={s.reviewLabel}>{pendingConfirm.a.body.audience==='public'?'Visible to all signed-in users':'Limited audience'}</Text>
                  <Text style={s.note}>{[pendingConfirm.subject,pendingConfirm.a.body.payload?.description,pendingConfirm.a.body.payload?.placement].filter(Boolean).join('\n')}</Text>
                </View>
              ) : pendingConfirm && Object.keys(pendingConfirm.v).length ? Object.entries(pendingConfirm.v).map(([key,value])=>(
                <View key={key} style={s.reviewField}>
                  <Text style={s.reviewLabel}>{key.replace(/_/g,' ').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/^./,c=>c.toUpperCase())}</Text>
                  <Text selectable style={s.note}>{value || 'Not set'}</Text>
                </View>
              )) : <Text style={s.note}>{pendingConfirm?.subject}</Text>}
            </ScrollView>
            <View style={s.row}>
              {button('Cancel', () => setPendingConfirm(null))}
              <Pressable accessibilityRole="button" disabled={saving} style={[s.button, s.selected, /^(suspend|delete|revoke|remove|expire|purge|disable|hide)\b/i.test(pendingConfirm?.a.label || '') && {backgroundColor:'#b42335'}]} onPress={runConfirmed}>
                <Text style={{ color: 'white', fontWeight: '700' }}>Confirm</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
      <Modal transparent visible={!!statusDialog} animationType="fade" onRequestClose={() => setStatusDialog(null)}>
        <View style={{ flex: 1, backgroundColor: '#0f172a88', justifyContent: 'center', padding: 24 }}>
          <View style={s.card}>
            <Text style={[s.title, statusDialog?.isError && { color: '#991b1b' }]}>{statusDialog?.title}</Text>
            {statusDialog?.loading && <ActivityIndicator color="#225bb8"/>}
            <ScrollView style={{maxHeight:350}}><Text selectable style={s.note}>{statusDialog?.body}</Text></ScrollView>
            {button(statusDialog?.loading ? 'Cancel' : 'OK', () => setStatusDialog(null), true)}
          </View>
        </View>
      </Modal>
    </>
  );
}
const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f1f5f1' },
  clear: { height:44, width:36, alignItems:'center', justifyContent:'center' },
  glyph: { borderRadius:11, backgroundColor:'#e3f1e9', padding:8 },
  stat: { flex: 1, borderRadius: 14, backgroundColor: '#255052', paddingVertical: 10, paddingHorizontal: 12, gap: 2 },
  reviewField: { paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: '#e5edf8' },
  reviewLabel: { color: '#08796f', fontSize: 12, fontWeight: '700', marginBottom: 3 },
  sectionGroupTitle: { color: '#0f172a', fontSize: 15, fontWeight: '700', letterSpacing: 0.2 },
  bar: { flexDirection: 'row', padding: 16, gap: 12, alignItems: 'center', backgroundColor: 'white',borderBottomWidth:1,borderBottomColor:'#c9dacf' },
  list: { padding: 16, paddingBottom: 44, gap: 14 },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 9 },
  group: {backgroundColor:'white',borderRadius:12,borderWidth:1,borderColor:'#d5e2da',overflow:'hidden'},
  groupHead: {flexDirection:'row',alignItems:'center',gap:12,paddingHorizontal:14,minHeight:68},
  tool: {flexDirection:'row',alignItems:'center',gap:10,minHeight:48,paddingLeft:60,paddingRight:16,borderTopWidth:1,borderTopColor:'#e5ece7'},
  detailToggle: {flexDirection:'row',justifyContent:'center',alignItems:'center',gap:6,minHeight:40},
  hero: { padding: 14, paddingBottom: 4, gap: 3, borderRadius: 14, backgroundColor: '#153738' },
  title: { color: '#0f172a', fontSize: 17, fontWeight: '700' },
  number: { fontSize: 24, color: '#096c62', fontWeight: '700' },
  card: { backgroundColor: 'white', borderRadius: 12, padding: 16, gap: 10, borderWidth:1, borderColor:'#d5e2da' },
  metricCard:{backgroundColor:'white',borderRadius:16,borderColor:'#d5e2da',borderWidth:1,padding:14,flexDirection:'row',alignItems:'center',gap:10,minHeight:68},
  metricValue:{fontSize:20,fontWeight:'700',color:'#0c6658',maxWidth:'45%'},
  subtle:{fontSize:12,color:'#52685e'},
  syncLine:{flexDirection:'row',alignItems:'center',gap:7,paddingLeft:4},
  dot:{width:7,height:7,borderRadius:4,backgroundColor:'#0d9488'},
  reload:{width:38,height:36,alignItems:'center',justifyContent:'center',borderRadius:12,backgroundColor:'#e0eee6'},
  failure:{color:'#a5303e',backgroundColor:'#fff0ee'},
  linkText:{fontSize:13,color:'#09695c',fontWeight:'600',paddingVertical:6},
  status:{fontSize:11,fontWeight:'700',textTransform:'capitalize',borderRadius:9,paddingHorizontal:9,paddingVertical:5,backgroundColor:'#def7f1',color:'#08695e'},
  neutral:{backgroundColor:'#eef3fa',color:'#415675'},
  note: { color: '#475569', fontSize:13, lineHeight: 20 },
  input: {
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    backgroundColor: 'white',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    color: '#0f172a',
  },
  button: {
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#e3efe9',
    minHeight: 44,
    justifyContent: 'center',
  },
  selected: { backgroundColor: '#096c62' },
  chipBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#eff7f1',
    borderWidth: 1,
    borderColor: '#b8d6c6',
  },
  error: { padding: 14, color: '#991b1b', backgroundColor: '#fee2e2', borderRadius: 12 },
});
