import { JobModeration } from './JobModeration';
import { getSupabaseClient } from './lib/supabase';
import {Intelligence} from './Intelligence';
import {Content} from './Content';
import {fetchJson} from './lib/api';
import { Support } from './Support';
import { DoorOpen, Sparkles, Megaphone, Mail, ShieldCheck, Wallet, Briefcase, Database, LayoutDashboard, LogOut, Menu, Play, RefreshCw, Users, X } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';

import {
  adminApi,
  type AdminJobRow,
  type AdminOverview,
  type CatalogSourceRow,
  type JobSourceRow,
  type ProfileRow,
  type ScanErrorRow,
  type ScanRunRow,
} from './lib/api';
import { AdminAuthProvider, useAdminAuth } from './providers/AdminAuthProvider';

const Billing = React.lazy(() => import('./Billing').then(({ Billing }) => ({ default: Billing })));

type TabKey = 'overview' | 'sources' | 'hiredoor' | 'jobs' | 'users' | 'support' | 'billing' | 'content' | 'intelligence';

function LoginView() {
  useEffect(()=>{document.title='MatchVerse Admin - Sign In';return ()=>{document.title='MatchVerse Admin'}},[]);
  const [otp,mode]=useState(false),[sent,requested]=useState(false),[code,enter]=useState('');
  const { signIn,verifyCode, isConfigured, authError } = useAdminAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if(otp&&!sent){
 const result=await getSupabaseClient().auth.signInWithOtp({email:email.trim().toLowerCase(),options:{shouldCreateUser:false,emailRedirectTo:window.location.origin}});
 if(result.error)setError(result.error.message);else requested(true);
 return;
 }
 const msg=otp?await verifyCode(email,code):await signIn(email,password);
      if (msg) setError(msg);
    } catch {setError('Unable to reach authentication. Check your connection.')} finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-shell">
      <form className="login-card" onSubmit={handleSubmit}>
        <div className="brand-row" style={{ marginBottom: 8 }}>
          <div className="brand-mark">M</div>
          <span>MatchVerse Admin</span>
        </div>
        <p className="muted" style={{ marginTop: 0, marginBottom: 20 }}>
          Sign in with an administrator account. Role access is verified server-side.
        </p>

        {!isConfigured && (
          <div className="banner banner-warn">
            Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> in{' '}
            <code>admin/.env</code> before signing in.
          </div>
        )}

        {(error || authError) && <div className="banner banner-error">{error || authError}</div>}

        <div className="field">
          <label htmlFor="admin-email">Email</label>
          <input
            autoComplete="username" readOnly={sent} id="admin-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="admin@matchverse.app"
          />
        </div>

        {otp?(sent?<div className="field"><label htmlFor="admin-code">Email verification code</label><input id="admin-code" placeholder="Enter 6-digit code" value={code} onChange={e=>enter(e.target.value.replace(/\D/g,'').slice(0,6))} autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" required/></div>:null):<div className="field">
          <label htmlFor="admin-password">Password</label>
          <input
            autoComplete="current-password" id="admin-password"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter password"
          />
        </div>}

        <button className="btn btn-primary" type="submit" disabled={submitting||!isConfigured}>
          {submitting?'Please wait...':otp?(sent?'Verify code':'Send sign-in code'):'Sign In'}
        </button>
 <button type="button" className="btn btn-ghost" style={{marginTop:12,width:'100%'}} disabled={submitting} onClick={()=>{mode(!otp);requested(false);enter('');setPassword('');setError(null)}}>{otp?'Use password':'Use email code'}</button>
 {sent&&<button type="button" className="btn btn-ghost" disabled={submitting} onClick={()=>{requested(false);enter('')}}>Change email or request a new code</button>}
      </form>
    </div>
  );
}

const tabFromHash=():TabKey=>{
 const key=location.hash.slice(1);
 return ['overview','sources','hiredoor','jobs','users','support','billing','content','intelligence'].includes(key)?key as TabKey:'overview'
};
function DashboardView() {

  const { adminUser, signOut } = useAdminAuth();
  const [tab, setTab] = useState<TabKey>(tabFromHash);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [accountSearch,searchAccount]=useState('');
  const [accountQuery,applySearch]=useState('');
  const [loadingUsers,loadUsers]=useState(false);
  const [sourceView,chooseSource]=useState('all');
  const [urlConfigSource, setUrlConfigSource] = useState<JobSourceRow | null>(null);
  const [urlConfigText, setUrlConfigText] = useState('');
  useEffect(()=>{
    const changed=()=>{setTab(tabFromHash());setDrawerOpen(false);window.scrollTo(0,0)};
    window.addEventListener('hashchange',changed);
    return ()=>window.removeEventListener('hashchange',changed)
  },[]);
  useEffect(()=>{document.title='MatchVerse Admin - '+tab},[tab]);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [sources, setSources] = useState<JobSourceRow[]>([]);
  const [catalog, setCatalog] = useState<{
    total: number;
    counts: Record<string, number>;
    items: CatalogSourceRow[];
  } | null>(null);
  const [runs, setRuns] = useState<ScanRunRow[]>([]);
  const [scanErrors, setScanErrors] = useState<ScanErrorRow[]>([]);
  const [scanLogs, setScanLogs] = useState<import('./lib/api').ScanLogEntry[]>([]);
  const [logQuery, setLogQuery] = useState('');
  const [logLevel, setLogLevel] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [logPaused, setLogPaused] = useState(false);
  const [hireDoor, setHireDoor] = useState<import('./lib/api').HireDoorStatus | null>(null);
  const [hdCategory, setHdCategory] = useState<'Tech' | 'Non-Tech' | 'both'>('both');
  const [hdMode, setHdMode] = useState<'incremental' | 'full' | 'pages'>('incremental');
  const [hdLimit, setHdLimit] = useState('150');
  const [hdMaxPages, setHdMaxPages] = useState('25');
  const [hdPages, setHdPages] = useState('1,2');
  const [hdBusy, setHdBusy] = useState(false);
  const [turboHire, setTurboHire] = useState<import('./lib/api').TurboHireStatus | null>(null);
  const [thMode, setThMode] = useState<'incremental' | 'full'>('incremental');
  const [thDiscoverInput, setThDiscoverInput] = useState('');
  const [thBusy, setThBusy] = useState(false);
  const [cronSchedules, setCronSchedules] = useState<import('./lib/api').CronScheduleRow[]>([]);
  const [cronExecs, setCronExecs] = useState<import('./lib/api').CronExecutionRow[]>([]);
  const [expiryWorker, setExpiryWorker] = useState<import('./lib/api').ExpiryWorkerStatus | null>(null);
  const [cronBusy, setCronBusy] = useState<string | null>(null);
  const [jobs, setJobs] = useState<AdminJobRow[]>([]);
  const [page, setPage] = useState(0);
  const [usersPage, setUsersPage] = useState(0);
  const [jobFilter, setJobFilter] = useState('');
  const [jobQuery, setJobQuery] = useState('');
  const [events, setEvents] = useState<Awaited<ReturnType<typeof adminApi.events>>['items']>([]);
  const [users, setUsers] = useState<ProfileRow[]>([]);
  const [busySource, setBusySource] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<Record<string, number>>({});
  const [control, update] = useState<import('./lib/api').Control>();
  const [filter, filterBy] = useState('');
  const [vault, openVault] = useState<CatalogSourceRow>();
  const running = !!control && ['queued', 'running', 'verifying'].includes(control.phase);
  const [scanningAll, setScanningAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadSourcesAndScans = useCallback(async () => {
    const [srcRes, scanRes, catRes, logRes, hdRes, thRes, cronRes] = await Promise.all([
      adminApi.getSources(),
      adminApi.getScans(),
      adminApi.getCatalog(),
      adminApi.getScanLogs({ limit: 120 }).catch(() => ({ items: [], lastId: 0 })),
      adminApi.hireDoorStatus().catch(() => null),
      adminApi.turboHireStatus().catch(() => null),
      adminApi.cronList().catch(() => null),
    ]);
    setSources(srcRes.items);
    setRuns(scanRes.runs);
    setScanErrors(scanRes.errors);
    setCatalog(catRes);
    setScanLogs(logRes.items);
    if (hdRes) setHireDoor(hdRes);
    if (thRes) setTurboHire(thRes);
    if (cronRes) {
      setCronSchedules(cronRes.schedules);
      setCronExecs(cronRes.executions);
      if (cronRes.expiryWorker) setExpiryWorker(cronRes.expiryWorker);
    }
  }, []);

  const loadHireDoor = useCallback(async () => {
    const [hdRes, logRes] = await Promise.all([
      adminApi.hireDoorStatus().catch(() => null),
      adminApi.getScanLogs({ limit: 150 }).catch(() => ({ items: [], lastId: 0 })),
    ]);
    if (hdRes) setHireDoor(hdRes);
    setScanLogs(logRes.items);
  }, []);

  const loadJobs = useCallback(async () => {
    const res = await adminApi.getJobs({
      offset: page * 50,
      status: jobFilter || undefined,
      q: jobQuery.trim() || undefined,
    });
    setJobs(res.items);
  }, [jobFilter, jobQuery, page]);

  useEffect(() => {
    setError(null);
    setNotice(null);
    if (tab === 'overview') {
      void adminApi
        .delivery()
        .then((r) => setDelivery(r.counts))
        .catch((e) => setError(e.message));
      adminApi
        .events()
        .then((r) => setEvents(r.items))
        .catch((e) => setError(e.message));
      adminApi
        .getOverview()
        .then(setOverview)
        .catch((err: Error) => setError(err.message));
    } else if (tab === 'sources') {
      loadSourcesAndScans().catch((err: Error) => setError(err.message));
    } else if (tab === 'hiredoor') {
      loadHireDoor().catch((err: Error) => setError(err.message));
    } else if (tab === 'jobs') {
      loadJobs().catch((err: Error) => setError(err.message));
    } else if (tab === 'users') {
      let active=true;
      loadUsers(true);setUsers([]);
      void adminApi.getUsers(usersPage*100,accountQuery).then(res=>{if(active)setUsers(res.items)}).catch(err=>{if(active)setError(err.message)}).finally(()=>{if(active)loadUsers(false)});
      return ()=>{active=false}
    }
  }, [tab, loadSourcesAndScans, loadHireDoor, loadJobs, usersPage,accountQuery]);

  const handleToggleSource = async (src: JobSourceRow) => {
    setError(null);
    setBusySource(src.id);
    try {
      await adminApi.updateSource(src.id, { enabled: !src.enabled });
      await loadSourcesAndScans();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update source.');
    } finally {
      setBusySource(null);
    }
  };

  useEffect(() => {
    if (tab !== 'sources' && tab !== 'hiredoor') return;
    let alive = true;
    let polling=false;
    async function poll() {
      if(polling || document.hidden)return;
      polling=true;
      try {
        if (tab === 'hiredoor') {
          const [hd, logRes] = await Promise.all([
            adminApi.hireDoorStatus().catch(() => null),
            adminApi.getScanLogs({ limit: 150 }).catch(() => ({ items: [], lastId: 0 })),
          ]);
          if (!alive) return;
          if (hd) setHireDoor(hd);
          if (!logPaused) setScanLogs(logRes.items);
          return;
        }
        const [c, hd, th] = await Promise.all([
          adminApi.control(),
          adminApi.hireDoorStatus().catch(() => null),
          adminApi.turboHireStatus().catch(() => null),
        ]);
        if (!alive) return;
        update(c);
        if (hd) setHireDoor(hd);
        if (th) setTurboHire(th);
        const hdActive = Boolean(hd?.state.isActive);
        const thActive = Boolean(th?.state.isActive);
        if(['running','verifying','queued'].includes(c.phase) || hdActive || thActive){
          const [latest, logRes] = await Promise.all([
            adminApi.getScans(),
            adminApi.getScanLogs({ limit: 150 }).catch(() => ({ items: [], lastId: 0 })),
          ]);
          if(!alive)return;
          setRuns(latest.runs);setScanErrors(latest.errors);
          if (!logPaused) setScanLogs(logRes.items);
        }else if(running)await loadSourcesAndScans();
      } catch (e) {
        if (alive) setError((e as Error).message);
      }finally{polling=false;}
    }
    void poll();
    const timer = setInterval(poll, running || hireDoor?.state.isActive || turboHire?.state.isActive ? 2500 : 20000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [tab, running, hireDoor?.state.isActive, turboHire?.state.isActive, logPaused, loadSourcesAndScans]);
  const handleRunScan = async (sourceId?: string) => {
    setError(null);
    setNotice(null);
    if (sourceId) setBusySource(sourceId);
    else setScanningAll(true);
    try {
      update(await adminApi.startScan(sourceId));
      setNotice('Scan accepted by the background worker.');
      await loadSourcesAndScans();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scan failed.');
    } finally {
      setBusySource(null);
      setScanningAll(false);
    }
  };

  const handleExpirySweep = async () => {
    setError(null);
    setNotice(null);
    try {
      const res = await adminApi.runExpirySweep();
      setNotice(`Expiry sweep complete. Marked ${res.expired} job(s) expired.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Expiry sweep failed.');
    }
  };

  const handleJobStatus = async (jobId: string, status: AdminJobRow['status']) => {
    setError(null);
    try {
      await adminApi.updateJobStatus(jobId, status);
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update job status.');
    }
  };

  const navItems: Array<{ key: TabKey; label: string; icon: React.ReactNode }> = [
    { key: 'overview', label: 'Overview', icon: <LayoutDashboard size={17} /> },
    { key: 'sources', label: 'Sources & Scans', icon: <Database size={17} /> },
    { key: 'hiredoor', label: 'HireDoor', icon: <DoorOpen size={17} /> },
    { key: 'jobs', label: 'Jobs & Moderation', icon: <Briefcase size={17} /> },
    {key:'intelligence', label:'Matchy & ranking',icon:<Sparkles size={17}/>},
    { key: 'content', label:'Promotions & Campaigns',icon:<Megaphone size={17}/> },
    { key: 'billing', label: 'Monetization', icon: <Wallet size={17} /> },
    { key: 'support', label: 'Support & Email', icon: <Mail size={17} /> },
    { key: 'users', label: 'Users', icon: <Users size={17} /> },
  ];

  const selectTab = (key: TabKey) => {
    location.hash=key;setTab(key);window.scrollTo(0,0);
    setDrawerOpen(false);
  };

  return (
    <div className="app-shell">
      {drawerOpen&&<button className="drawerDismiss" aria-label="Close menu" onClick={()=>setDrawerOpen(false)}/>}
      <aside className={`sidebar ${drawerOpen ? 'open' : ''}`}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div className="brand-row">
            <div className="brand-mark">M</div>
            <span>MatchVerse</span>
          </div>
          <button
            className="menu-btn"
            style={{ display: drawerOpen ? 'grid' : undefined }}
            onClick={() => setDrawerOpen(false)}
            aria-label="Close navigation"
          >
            <X size={16} />
          </button>
        </div>

        <nav className="nav-list" aria-label="Admin navigation">
          {Object.entries({
            Workspace: ['overview', 'sources', 'hiredoor', 'jobs'],
            Engagement: ['content', 'intelligence', 'billing'],
            Accounts: ['users', 'support'],
          }).map(([group, keys]) => (
            <div className="nav-group" key={group}>
              <h2>{group}</h2>
              {keys.map(key => {
                const item = navItems.find(entry => entry.key === key)!;
                return <button key={key} className={tab === key ? 'nav-item active' : 'nav-item'}
                  aria-current={tab === key ? 'page' : undefined} onClick={() => selectTab(item.key)}>
                  {item.icon}<span>{item.label}</span>
                </button>;
              })}
            </div>
          ))}
        </nav>

        <div style={{ borderTop: '1px solid var(--mv-border)', paddingTop: 14 }}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 2 }}>
            {adminUser?.fullName || 'Administrator'}
          </div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>
            {adminUser?.email}
          </div>
          <button className="btn btn-ghost" style={{ width: '100%' }} onClick={signOut}>
            <LogOut size={14} />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button className="menu-btn" onClick={() => setDrawerOpen(true)} aria-label="Open navigation">
              <Menu size={18} />
            </button>
            <h1 style={{ fontSize: 18, margin: 0 }}>{navItems.find((n) => n.key === tab)?.label}</h1>
          </div>
          <span className="pill pill-green"><ShieldCheck size={14} aria-hidden="true" /> Admin Verified</span>
        </header>

        <main className="content">
          {error && <div className="banner banner-error">{error}</div>}
          {notice && (
            <div
              className="banner"
              style={{ background: 'var(--mv-green-bg)', color: 'var(--mv-green-text)' }}
            >
              {notice}
            </div>
          )}

          {tab === 'overview' && (
            <>
              <div className="kpi-grid">
                <div className="card">
                  <div className="kpi-label">Registered Users</div>
                  <div className="kpi-value">{overview?.totalUsers ?? '—'}</div>
                </div>
                <div className="card">
                  <div className="kpi-label">Published Jobs</div>
                  <div className="kpi-value">{overview?.totalJobs ?? 'Loading...'}</div>
                </div>
                <div className="card">
                  <div className="kpi-label">Companies</div>
                  <div className="kpi-value">{overview?.totalCompanies ?? 'Loading...'}</div>
                </div>
                <div className="card">
                  <div className="kpi-label">Active Sources</div>
                  <div className="kpi-value">{overview?.activeSources ?? 'Loading...'}</div>
                </div>
              </div>

              <div className="card">
                <h2 style={{ fontSize: 15, marginTop: 0, marginBottom: 8 }}>Ingestion Status</h2>
                <p className="muted" style={{ marginTop: 0, marginBottom: 8 }}>
                  Last scan:{' '}
                  {overview?.lastScanAt
                    ? new Date(overview.lastScanAt).toLocaleString()
                    : 'No scans executed yet'}
                </p>
                <span className={`pill ${overview?.serviceRoleConfigured ? 'pill-green' : 'pill-slate'}`}>
                  {overview?.serviceRoleConfigured
                    ? 'Backend Service Role Ready'
                    : 'Configure SUPABASE_SERVICE_ROLE_KEY in backend/.env'}
                </span>
              </div>
            </>
          )}

          {tab==='overview'&&overview?.ai&&<section className="card"><h3>API and AI providers</h3>
<button onClick={async()=>{try{setOverview(await adminApi.getOverview());setError(null)}catch(e){setError((e as Error).message)}}}>Refresh status</button>
<p>Push worker configuration {overview.pushEnabled?'enabled':'disabled'} / {overview.devices??'unknown'} enabled devices</p>
<p>SMTP {overview.email?.state} {overview.email?.reason}</p><p>API uptime {overview.uptimeSeconds}s</p>{overview.ai.map(p=><p key={p.name}>{p.name} ({p.model}) - {p.state} - {p.lastResult} {p.retrySeconds>0&&('Retry in '+p.retrySeconds+'s')}</p>)}</section>}
          {tab === 'overview' && (
            <details className="card">
              <summary>Admin audit log ({events.length})</summary>
              {events.map((e) => (
                <p key={e.id}>
                  {new Date(e.created_at).toLocaleString()} ? {e.actor} ? {e.action} {e.target} ? {e.outcome}
                </p>
              ))}
            </details>
          )}
          {tab === 'hiredoor' && (
            <>
              <div className="kpi-grid">
                <div className="card">
                  <div className="kpi-label">Scraper Status</div>
                  <div className="kpi-value" style={{ fontSize: 18, textTransform: 'uppercase' }}>
                    {hireDoor?.state.status ?? 'idle'}
                  </div>
                </div>
                <div className="card">
                  <div className="kpi-label">Published Jobs</div>
                  <div className="kpi-value">{hireDoor?.publishedJobs ?? '—'}</div>
                </div>
                <div className="card">
                  <div className="kpi-label">Integration</div>
                  <div className="kpi-value" style={{ fontSize: 16 }}>
                    {hireDoor?.unavailable ? 'Unavailable' : hireDoor?.authorized === true ? 'Approved' : 'Required'}
                  </div>
                </div>
                <div className="card">
                  <div className="kpi-label">Credentials</div>
                  <div className="kpi-value" style={{ fontSize: 16 }}>
                    {hireDoor?.unavailable ? 'Disabled' : hireDoor?.credentialsConfigured ? hireDoor.accountMasked || 'Configured' : 'Missing'}
                  </div>
                </div>
              </div>

              {hireDoor && (hireDoor.unavailable || !hireDoor.credentialsConfigured) && (
                <div className="banner banner-warn">
                  {hireDoor.unavailable
                    ? 'HireDoor integration temporarily unavailable. Existing published jobs remain preserved.'
                    : 'Configure HIREDOOR_EMAIL and HIREDOOR_PASSWORD in backend .env to enable authenticated HireDoor scanning.'}
                </div>
              )}

              <div className="card">
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <div>
                    <h2 style={{ fontSize: 15, margin: 0 }}>HireDoor Scraper Controls</h2>
                    <p className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
                      {hireDoor?.unavailable
                        ? `HireDoor integration temporarily unavailable · Published: ${hireDoor.publishedJobs}`
                        : hireDoor?.credentialsConfigured
                          ? `Account: ${hireDoor.accountMasked} · Published: ${hireDoor.publishedJobs}${hireDoor.dailySchedulerEnabled ? ' · Daily sync ON' : ''}`
                          : 'Configure HIREDOOR_EMAIL & HIREDOOR_PASSWORD in backend .env'}
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <button
                      className="btn btn-ghost"
                      onClick={() => void loadHireDoor().catch((e) => setError((e as Error).message))}
                    >
                      <RefreshCw size={14} /> Refresh
                    </button>
                    <button className="btn btn-ghost" onClick={() => selectTab('sources')}>
                      <Database size={14} /> Sources & Scans
                    </button>
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
                  <select aria-label="HireDoor vertical" value={hdCategory} onChange={(e) => setHdCategory(e.target.value as 'Tech' | 'Non-Tech' | 'both')} style={{ minHeight: 34, fontSize: 12.5 }}>
                    <option value="both">Tech + Non-Tech</option>
                    <option value="Tech">Tech only</option>
                    <option value="Non-Tech">Non-Tech only</option>
                  </select>
                  <select aria-label="HireDoor scan mode" value={hdMode} onChange={(e) => setHdMode(e.target.value as 'incremental' | 'full' | 'pages')} style={{ minHeight: 34, fontSize: 12.5 }}>
                    <option value="incremental">Incremental</option>
                    <option value="full">Full scan</option>
                    <option value="pages">Specific pages</option>
                  </select>
                  {hdMode === 'pages' ? (
                    <input aria-label="Pages" placeholder="Pages e.g. 1,2,3" value={hdPages} onChange={(e) => setHdPages(e.target.value)} style={{ width: 130, minHeight: 34, fontSize: 12.5 }} />
                  ) : (
                    <>
                      <input aria-label="Max jobs" title="Max jobs per vertical (1-500)" type="number" min={1} max={500} value={hdLimit} onChange={(e) => setHdLimit(e.target.value)} style={{ width: 84, minHeight: 34, fontSize: 12.5 }} />
                      <input aria-label="Max pages" title="Max pages per vertical (1-100)" type="number" min={1} max={100} value={hdMaxPages} onChange={(e) => setHdMaxPages(e.target.value)} style={{ width: 76, minHeight: 34, fontSize: 12.5 }} />
                    </>
                  )}
                  <button
                    className="btn btn-primary"
                    disabled={hdBusy || Boolean(hireDoor?.unavailable) || Boolean(hireDoor?.state.isActive) || hireDoor?.authorized !== true || !hireDoor?.credentialsConfigured}
                    onClick={async () => {
                      setHdBusy(true); setError(null);
                      try {
                        const pages = hdPages.split(/[,;\s]+/).map((p) => Number.parseInt(p, 10)).filter((p) => p > 0);
                        await adminApi.hireDoorStart({
                          category: hdCategory,
                          mode: hdMode,
                          limit: Math.min(500, Math.max(1, Number.parseInt(hdLimit, 10) || 150)),
                          maxPages: Math.min(100, Math.max(1, Number.parseInt(hdMaxPages, 10) || 25)),
                          ...(hdMode === 'pages' ? { pages } : {}),
                        });
                        setHireDoor(await adminApi.hireDoorStatus());
                        setNotice('HireDoor scan started. Watch live logs below.');
                      } catch (e) { setError((e as Error).message); }
                      finally { setHdBusy(false); }
                    }}
                  >
                    <Play size={14} /> Start HireDoor
                  </button>
                  <button
                    className="btn btn-ghost"
                    disabled={hdBusy || Boolean(hireDoor?.unavailable) || !hireDoor?.state.isActive}
                    onClick={async () => {
                      setHdBusy(true); setError(null);
                      try { await adminApi.hireDoorStop(); setHireDoor(await adminApi.hireDoorStatus()); }
                      catch (e) { setError((e as Error).message); }
                      finally { setHdBusy(false); }
                    }}
                  >
                    Stop
                  </button>
                  <button
                    className="btn btn-ghost"
                    disabled={hdBusy || Boolean(hireDoor?.unavailable) || Boolean(hireDoor?.state.isActive) || !hireDoor?.state.canResume || hireDoor?.authorized !== true}
                    onClick={async () => {
                      setHdBusy(true); setError(null);
                      try { await adminApi.hireDoorResume(); setHireDoor(await adminApi.hireDoorStatus()); setNotice('Resumed HireDoor scan.'); }
                      catch (e) { setError((e as Error).message); }
                      finally { setHdBusy(false); }
                    }}
                  >
                    Resume{hireDoor?.state.remainingCount ? ` (${hireDoor.state.remainingCount})` : ''}
                  </button>
                </div>
                {hireDoor?.state && (
                  <div style={{ fontSize: 12 }}>
                    <div style={{ height: 6, background: '#e2e8f0', borderRadius: 999, overflow: 'hidden', marginBottom: 6 }}>
                      <div
                        style={{
                          height: '100%',
                          background: hireDoor.state.status === 'failed' ? '#ef4444' : '#10b981',
                          width: `${hireDoor.state.totalToScrape > 0 ? Math.min(100, Math.round((hireDoor.state.processedCount / hireDoor.state.totalToScrape) * 100)) : 0}%`,
                          transition: 'width 0.3s ease',
                        }}
                      />
                    </div>
                    <div className="muted">
                      {hireDoor.state.currentStep} · Pages: {hireDoor.state.totalPagesScanned}/{hireDoor.state.maxPages} ·
                      Jobs: {hireDoor.state.processedCount}/{hireDoor.state.totalToScrape} ·
                      Saved: {hireDoor.state.savedCount} · Updated: {hireDoor.state.updatedCount} ·
                      Dup: {hireDoor.state.duplicateCount} · No apply URL: {hireDoor.state.skippedNoApplyCount} ·
                      Errors: {hireDoor.state.errorsCount}
                      {hireDoor.state.jobsPerMinute > 0 ? ` · ${hireDoor.state.jobsPerMinute} jobs/min` : ''}
                    </div>
                    {hireDoor.state.lastError && (
                      <div className="banner banner-error" style={{ marginTop: 10 }}>
                        {hireDoor.state.lastError}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
                  <h2 style={{ fontSize: 15, margin: 0 }}>HireDoor Logs</h2>
                  <button className="btn btn-ghost" onClick={() => setLogPaused((p) => !p)}>
                    {logPaused ? 'Resume logs' : 'Pause logs'}
                  </button>
                </div>
                <div
                  style={{
                    background: '#0f172a',
                    color: '#e2e8f0',
                    borderRadius: 10,
                    padding: 12,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontSize: 12,
                    maxHeight: 280,
                    overflowY: 'auto',
                  }}
                >
                  {(() => {
                    const hdLogs = scanLogs.filter(
                      (entry) => entry.sourceId === 'hiredoor' || entry.sourceName.toLowerCase().includes('hiredoor'),
                    );
                    if (!hdLogs.length) {
                      return <div style={{ color: '#94a3b8' }}>No HireDoor logs in the current server session yet.</div>;
                    }
                    return hdLogs.slice(-100).map((entry) => (
                      <div
                        key={entry.id}
                        style={{
                          color: entry.level === 'error' ? '#fca5a5' : entry.level === 'warn' ? '#fcd34d' : '#a7f3d0',
                          lineHeight: 1.55,
                        }}
                      >
                        [{new Date(entry.timestamp).toLocaleTimeString()}] {entry.message}
                      </div>
                    ));
                  })()}
                </div>
              </div>
            </>
          )}

          {tab === 'jobs' && (
            <button
              onClick={() =>
                adminApi
                  .verify()
                  .then(({ summary: s }) => {
                    setNotice(s.liveOk + ' verified of ' + s.totalChecked);
                    return loadJobs();
                  })
                  .catch((e) => setError(e.message))
              }
            >
              Revalidate published jobs
            </button>
          )}
          {tab === 'overview' && (
            <section className="card">
              <h3>Push delivery - latest 1,000</h3>
              {Object.keys(delivery).length ? (
                Object.entries(delivery).map(([k, v]) => (
                  <p key={k}>
                    {k} {v}
                  </p>
                ))
              ) : (
                <p>No push activity yet.</p>
              )}
            </section>
          )}
          {tab === 'sources' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="kpi-grid">
                <div className="card">
                  <div className="kpi-label">Registered Sources</div>
                  <div className="kpi-value">{catalog?.total ?? sources.length}</div>
                </div>
                <div className="card">
                  <div className="kpi-label">Enabled / Disabled</div>
                  <div className="kpi-value">
                    {sources.filter((s) => s.enabled).length} / {sources.filter((s) => !s.enabled).length}
                  </div>
                </div>
                <div className="card">
                  <div className="kpi-label">Auth / Restricted</div>
                  <div className="kpi-value">
                    {catalog?.items.filter((x) => !x.available).length ?? 0}
                  </div>
                </div>
                <div className="card">
                  <div className="kpi-label">Latest Run Totals</div>
                  <div className="kpi-value" style={{ fontSize: 16 }}>
                    {runs.slice(0, 12).reduce((a, r) => a + r.jobs_inserted, 0)} ins ·{' '}
                    {runs.slice(0, 12).reduce((a, r) => a + r.jobs_updated, 0)} upd
                  </div>
                </div>
              </div>

              <div className="card">
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <h2 style={{ fontSize: 15, margin: 0 }}>Source Discovery</h2>
                    <p className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
                      Source eligibility is enforced server-side. Eligible feeds run automatically on schedule.
                    </p>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                    <button
                      className="btn btn-ghost"
                      onClick={() => selectTab('hiredoor')}
                    >
                      <DoorOpen size={14} /> Open HireDoor
                    </button>
                    <button
                      className="btn btn-ghost"
                      disabled={!catalog?.items.find((x) => x.id === 'linkedin')?.available}
                      title={catalog?.items.find((x) => x.id === 'linkedin')?.blocker || 'Run LinkedIn discovery'}
                      onClick={() =>
                        adminApi
                          .linkedinDiscover('Software Engineer', 'India')
                          .then((r) =>
                            setNotice(
                              `LinkedIn: ${r.discovered} discovered · ${r.matched} matched · ${r.unresolved} unresolved`,
                            ),
                          )
                          .catch((e) => setError((e as Error).message))
                      }
                    >
                      LinkedIn Discovery
                    </button>
                  </div>
                </div>
              </div>

              <div className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <h2 style={{ fontSize: 15, margin: 0 }}>TurboHire ATS Scraper</h2>
                    <p className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
                      Status: {turboHire?.enabled ? 'Active' : 'Inactive'} · Companies: {turboHire?.companiesDiscovered ?? 0} ({turboHire?.companiesEnabled ?? 0} enabled) · Published jobs: {turboHire?.publishedJobs ?? 0}
                    </p>
                  </div>
                  <span style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', color: turboHire?.state.isActive ? '#059669' : turboHire?.state.status === 'failed' ? '#dc2626' : '#64748b' }}>
                    {turboHire?.state.status ?? 'idle'}
                  </span>
                </div>

                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12, marginBottom: 10 }} className="muted">
                  <span>Jobs extracted (last run): <strong>{turboHire?.state.jobsExtracted ?? 0}</strong></span>
                  <span>Successful scans: <strong>{turboHire?.successfulScans ?? 0}</strong></span>
                  <span>Failed scans: <strong>{turboHire?.failedScans ?? 0}</strong></span>
                  <span>Last scan: <strong>{turboHire?.lastScanAt ? new Date(turboHire.lastScanAt).toLocaleString() : 'Never'}</strong></span>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
                  <select aria-label="TurboHire scan mode" value={thMode} onChange={(e) => setThMode(e.target.value as 'incremental' | 'full')} style={{ minHeight: 34, fontSize: 12.5 }}>
                    <option value="incremental">Incremental</option>
                    <option value="full">Full rescan</option>
                  </select>
                  <button
                    className="btn btn-primary"
                    disabled={thBusy || Boolean(turboHire?.state.isActive)}
                    onClick={async () => {
                      setThBusy(true); setError(null);
                      try {
                        await adminApi.turboHireStart({ mode: thMode, enrichDescriptions: true });
                        setTurboHire(await adminApi.turboHireStatus());
                        setNotice('TurboHire scan started. Watch live logs below.');
                      } catch (e) { setError((e as Error).message); }
                      finally { setThBusy(false); }
                    }}
                  >
                    Scan TurboHire
                  </button>
                  <button
                    className="btn btn-ghost"
                    disabled={thBusy || !turboHire?.state.isActive}
                    onClick={async () => {
                      setThBusy(true);
                      try { await adminApi.turboHireStop(); setTurboHire(await adminApi.turboHireStatus()); }
                      catch (e) { setError((e as Error).message); }
                      finally { setThBusy(false); }
                    }}
                  >
                    Stop
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
                  <input
                    aria-label="TurboHire portal URL or orgId"
                    placeholder="Discover portal URL or orgId (e.g. https://company.turbohire.co/dashboardv2?orgId=...)"
                    value={thDiscoverInput}
                    onChange={(e) => setThDiscoverInput(e.target.value)}
                    style={{ flex: 1, minWidth: 260, minHeight: 34, fontSize: 12.5, padding: '0 10px' }}
                  />
                  <button
                    className="btn btn-ghost"
                    disabled={thBusy || !thDiscoverInput.trim()}
                    onClick={async () => {
                      setThBusy(true); setError(null);
                      try {
                        const res = await adminApi.turboHireDiscover(thDiscoverInput.trim());
                        setThDiscoverInput('');
                        setTurboHire(await adminApi.turboHireStatus());
                        setNotice(`Discovered TurboHire portal: ${res.portal.companyName}`);
                      } catch (e) { setError((e as Error).message); }
                      finally { setThBusy(false); }
                    }}
                  >
                    Discover &amp; Add Portal
                  </button>
                </div>

                {turboHire?.portals && turboHire.portals.length > 0 && (
                  <div style={{ fontSize: 12, marginBottom: 8 }}>
                    {turboHire.portals.map((p) => (
                      <div key={p.orgId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '6px 0', borderTop: '1px solid #e2e8f0' }}>
                        <div>
                          <strong>{p.companyName}</strong>{' '}
                          <span className="muted">({p.subdomain}.turbohire.co · {p.lastJobCount ?? 0} jobs · {p.lastStatus ?? 'pending'})</span>
                        </div>
                        <button
                          className="btn btn-ghost"
                          style={{ fontSize: 11.5, padding: '2px 8px' }}
                          disabled={thBusy}
                          onClick={async () => {
                            setThBusy(true);
                            try {
                              await adminApi.turboHireTogglePortal(p.orgId, !p.enabled);
                              setTurboHire(await adminApi.turboHireStatus());
                            } catch (e) { setError((e as Error).message); }
                            finally { setThBusy(false); }
                          }}
                        >
                          {p.enabled ? 'Disable' : 'Enable'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {turboHire?.state && (
                  <div className="muted" style={{ fontSize: 12, marginBottom: turboHire.recentErrors?.length ? 8 : 0 }}>
                    {turboHire.state.currentStep} · Portals: {turboHire.state.portalsScanned}/{turboHire.state.portalsTotal} ·
                    Saved: {turboHire.state.savedCount} · Updated: {turboHire.state.updatedCount} ·
                    Dup: {turboHire.state.duplicateCount} · Expired: {turboHire.state.expiredCount} ·
                    Errors: {turboHire.state.errorsCount}
                  </div>
                )}

                {turboHire?.recentErrors && turboHire.recentErrors.length > 0 && (
                  <details style={{ fontSize: 12 }}>
                    <summary style={{ cursor: 'pointer', color: '#dc2626' }}>
                      Error logs ({turboHire.recentErrors.length})
                    </summary>
                    <div style={{ marginTop: 6, maxHeight: 140, overflowY: 'auto' }}>
                      {turboHire.recentErrors.slice(0, 10).map((err, i) => (
                        <div key={`${err.timestamp}-${i}`} className="muted" style={{ padding: '2px 0' }}>
                          {new Date(err.timestamp).toLocaleString()} {err.companyName ? `[${err.companyName}] ` : ''}{err.message}
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>

              <div className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <div>
                    <h2 style={{ fontSize: 15, margin: 0 }}>Centralized Cron Scheduler (IST)</h2>
                    <p className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
                      Supabase-locked schedules prevent duplicate runs across server &amp; worker instances.
                      {expiryWorker
                        ? ` · 5-min UTC expiry worker: ${expiryWorker.active ? 'ON' : 'OFF'} (last: ${expiryWorker.lastRunAt ? new Date(expiryWorker.lastRunAt).toLocaleTimeString() : 'pending'}, expired: ${expiryWorker.totalExpiredCount}${expiryWorker.lastError ? `, err: ${expiryWorker.lastError}` : ''})`
                        : ''}
                    </p>
                  </div>
                  <button
                    className="btn btn-ghost"
                    onClick={() =>
                      adminApi.cronList().then((r) => { setCronSchedules(r.schedules); setCronExecs(r.executions); }).catch((e) => setError((e as Error).message))
                    }
                  >
                    <RefreshCw size={14} /> Refresh
                  </button>
                </div>
                {cronSchedules.length === 0 ? (
                  <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                    No cron schedules loaded yet. Apply migration <code>0014_cron_schedules.sql</code> in Supabase SQL Editor.
                  </p>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Schedule</th>
                          <th>Timing (IST)</th>
                          <th>Next Run</th>
                          <th>Last Status</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {cronSchedules.map((cs) => (
                          <tr key={cs.id}>
                            <td>
                              <div style={{ fontWeight: 600 }}>{cs.name}</div>
                              <div className="muted" style={{ fontSize: 11.5 }}>{cs.last_summary || cs.description}</div>
                            </td>
                            <td style={{ fontSize: 12 }}>
                              {cs.schedule_kind === 'daily_ist'
                                ? `${String(cs.hour_ist ?? 0).padStart(2, '0')}:${String(cs.minute_ist ?? 0).padStart(2, '0')} IST`
                                : `Every ${cs.interval_minutes ?? 180}m`}
                            </td>
                            <td style={{ fontSize: 12 }}>
                              {new Date(cs.next_run_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true })}
                            </td>
                            <td>
                              <span className={`badge ${cs.last_status === 'completed' ? 'badge-ok' : cs.last_status === 'failed' ? 'badge-err' : 'badge-warn'}`}>
                                {cs.last_status}
                              </span>
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                <button
                                  className="btn btn-ghost"
                                  style={{ padding: '4px 8px', fontSize: 12 }}
                                  disabled={cronBusy === cs.id}
                                  onClick={async () => {
                                    setCronBusy(cs.id); setError(null);
                                    try {
                                      await adminApi.cronUpdate(cs.id, { enabled: !cs.enabled });
                                      const r = await adminApi.cronList();
                                      setCronSchedules(r.schedules); setCronExecs(r.executions);
                                    } catch (e) { setError((e as Error).message); }
                                    finally { setCronBusy(null); }
                                  }}
                                >
                                  {cs.enabled ? 'Disable' : 'Enable'}
                                </button>
                                <button
                                  className="btn btn-primary"
                                  style={{ padding: '4px 8px', fontSize: 12 }}
                                  disabled={cronBusy === cs.id || cs.last_status === 'running'}
                                  onClick={async () => {
                                    setCronBusy(cs.id); setError(null);
                                    try {
                                      const res = await adminApi.cronRunNow(cs.id);
                                      setNotice(res.message);
                                      const r = await adminApi.cronList();
                                      setCronSchedules(r.schedules); setCronExecs(r.executions);
                                    } catch (e) { setError((e as Error).message); }
                                    finally { setCronBusy(null); }
                                  }}
                                >
                                  Run Now
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {cronExecs.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>Recent Executions ({cronExecs.length})</div>
                    <div style={{ maxHeight: 160, overflowY: 'auto', fontSize: 11.5 }}>
                      {cronExecs.slice(0, 12).map((ex) => (
                        <div key={ex.id} className="muted" style={{ padding: '3px 0', borderBottom: '1px solid rgba(148,163,184,0.15)' }}>
                          <strong>{ex.schedule_id}</strong> ({ex.trigger_type}) · {ex.status} · proc {ex.jobs_processed} / ins {ex.jobs_inserted} / upd {ex.jobs_updated} / exp {ex.jobs_expired} · {ex.summary || ''}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <h2 style={{ fontSize: 15, margin: 0 }}>Live Terminal Scraping Logs ({scanLogs.length})</h2>
                  <button
                    className="btn btn-ghost"
                    onClick={() =>
                      adminApi
                        .getScanLogs({ limit: 150 })
                        .then((r) => setScanLogs(r.items))
                        .catch((e) => setError((e as Error).message))
                    }
                  >
                    <RefreshCw size={14} /> Refresh Logs
                  </button>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
                  <input
                    placeholder="Search logs, sources or errors"
                    aria-label="Filter terminal logs"
                    value={logQuery}
                    onChange={(e) => setLogQuery(e.target.value)}
                    style={{ flex: '1 1 200px', minHeight: 34, fontSize: 12.5 }}
                  />
                  <select
                    aria-label="Log level filter"
                    value={logLevel}
                    onChange={(e) => setLogLevel(e.target.value as 'all' | 'info' | 'warn' | 'error')}
                    style={{ minHeight: 34, fontSize: 12.5 }}
                  >
                    <option value="all">All levels</option>
                    <option value="info">Info</option>
                    <option value="warn">Warn</option>
                    <option value="error">Error</option>
                  </select>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ height: 34, fontSize: 12 }}
                    onClick={() => setLogPaused((p) => !p)}
                  >
                    {logPaused ? 'Resume' : 'Pause'}
                  </button>
                </div>
                <div
                  style={{
                    background: '#0f172a',
                    color: '#e2e8f0',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontSize: 12,
                    padding: 12,
                    borderRadius: 10,
                    maxHeight: 280,
                    overflowY: 'auto',
                    lineHeight: 1.55,
                  }}
                >
                  {(() => {
                    const q = logQuery.trim().toLowerCase();
                    const filtered = scanLogs.filter(
                      (l) =>
                        (logLevel === 'all' || l.level === logLevel) &&
                        (!q || `${l.sourceName} ${l.sourceId} ${l.message}`.toLowerCase().includes(q)),
                    );
                    if (filtered.length === 0) {
                      return (
                        <div style={{ color: '#94a3b8' }}>
                          {scanLogs.length === 0
                            ? 'No live scan logs in current server session yet. Start a scan to stream real-time logs.'
                            : 'No log lines match the current filter.'}
                        </div>
                      );
                    }
                    return filtered.map((l) => (
                      <div
                        key={l.id}
                        style={{
                          color: l.level === 'error' ? '#fca5a5' : l.level === 'warn' ? '#fcd34d' : '#a7f3d0',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                        }}
                      >
                        [{new Date(l.timestamp).toTimeString().slice(0, 8)}] [{l.sourceName}]
                        {l.scanRunId ? ` [scan:${l.scanRunId.slice(0, 8)}]` : ''} {l.message}
                      </div>
                    ));
                  })()}
                </div>
              </div>

              <div className="card">
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 10,
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 12,
                  }}
                >
                  <h2 style={{ fontSize: 15, margin: 0 }}>Job Sources ({sources.length})</h2>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn btn-ghost" onClick={handleExpirySweep}>
                      <RefreshCw size={14} />
                      <span>Expire Stale</span>
                    </button>
                    <button
                      className="btn btn-primary"
                      style={{ width: 'auto', height: 36, fontSize: 13 }}
                      disabled={scanningAll || running}
                      onClick={() => handleRunScan()}
                    >
                      <Play size={14} />
                      <span>{scanningAll ? 'Scanning...' : 'Scan All Enabled'}</span>
                    </button>
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    gap: 12,
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    paddingBottom: 14,
                  }}
                >
                  <input
                    placeholder="Search scraping sources" aria-label="Search sources"
                    value={filter}
                    onChange={(e) => filterBy(e.target.value)}
                  />
                  <select aria-label="Source availability" value={sourceView} onChange={e=>chooseSource(e.target.value)}><option value="all">All sources ({sources.length})</option><option value="ready">Ready to scan</option><option value="blocked">Unavailable</option><option value="disabled">Disabled</option></select>
                  {control && (
                    <>
                      <strong>
                        {control.phase} {control.completed}/{control.total} {control.current_source}
                      </strong>
                      <progress max={control.total || 1} value={control.completed} />
                      {running && (
                        <button
                          disabled={control.stop_requested}
                          onClick={() =>
                            adminApi
                              .command('stop')
                              .then(update)
                              .catch((e) => setError(e.message))
                          }
                        >
                          Stop after current source
                        </button>
                      )}
                      {!!control.failed.length && !running && (
                        <button
                          onClick={() =>
                            adminApi
                              .command('retry')
                              .then(update)
                              .catch((e) => setError(e.message))
                          }
                        >
                          Retry failed ({control.failed.length})
                        </button>
                      )}
                      <form
                        key={control.minutes + String(control.enabled)}
                        onSubmit={(e) => {
                          e.preventDefault();
                          const data = new FormData(e.currentTarget);
                          adminApi
                            .schedule(data.has('auto'), Number(data.get('minutes')))
                            .then(update)
                            .catch((e) => setError(e.message));
                        }}
                      >
                        <label>
                          <input type="checkbox" name="auto" defaultChecked={control.enabled} /> Auto scan
                          every{' '}
                        </label>
                        <input
                          type="number"
                          style={{ width: 80 }}
                          name="minutes"
                          min="15"
                          max="1440"
                          placeholder="180"
                          defaultValue={control.minutes}
                        />{' '}
                        minutes <button>Save schedule</button>
                      </form>
                      {control.enabled && (
                        <small>Next run {new Date(control.next_at).toLocaleString()}</small>
                      )}
                    </>
                  )}
                </div>
                {vault && (
                  <form
                    key={vault.id}
                    className="card"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const data = new FormData(e.currentTarget);
                      try {
                        await adminApi.credentials(
                          vault.id,
                          Object.fromEntries([...data].map(([k, v]) => [k, String(v)])),
                        );
                        setNotice('Credentials saved.');
                        openVault(undefined);
                        await loadSourcesAndScans();
                      } catch (e) {
                        setError((e as Error).message);
                      }
                    }}
                  >
                    <strong>Store credentials for {vault.name}</strong>
                    {vault.envKeys?.map((k) => (
                      <label key={k}>
                        {k}
                        <input
                          type={k.endsWith('_EMAIL')?'email':'password'}
                          placeholder={k.endsWith('_EMAIL') ? 'Enter account email' : 'Enter rotated secret value'}
                          autoComplete={k.endsWith('_EMAIL')?'off':'new-password'}
                          name={k}
                          required
                        />
                      </label>
                    ))}
                    <button>Store encrypted</button>
                    <button type="button" onClick={() => openVault(undefined)}>
                      Cancel
                    </button>
                  </form>
                )}
                {urlConfigSource && (
                  <form
                    className="card"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      try {
                        await adminApi.updateSource(urlConfigSource.id, {
                          config: {
                            urls: urlConfigText
                              .split('\n')
                              .map((s) => s.trim())
                              .filter(Boolean),
                            maxPages: 5,
                          },
                        });
                        setUrlConfigSource(null);
                        setNotice('Source URLs updated.');
                        await loadSourcesAndScans();
                      } catch (err) {
                        setError((err as Error).message);
                      }
                    }}
                  >
                    <strong>Configure URLs for {urlConfigSource.name}</strong>
                    <textarea
                      rows={4}
                      placeholder="One HTTPS URL per line"
                      value={urlConfigText}
                      onChange={(e) => setUrlConfigText(e.target.value)}
                      style={{ width: '100%', marginTop: 8 }}
                    />
                    <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                      <button type="submit">Save URLs</button>
                      <button type="button" onClick={() => setUrlConfigSource(null)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
                {sources.length === 0 ? (
                  <p className="muted">No sources loaded yet.</p>
                ) : (
                  <div className="table-wrap">
                    <table className="records">
                      <thead>
                        <tr>
                          <th>Source</th>
                          <th>Kind</th>
                          <th>Status</th>
                          <th>Last Scan</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sources
                          .filter(s=>{const available=!!catalog?.items.find(x=>x.id===s.id)?.available;return sourceView==='all'||(sourceView==='disabled'?!s.enabled:sourceView==='ready'?available&&s.enabled:!available)})
                          .filter((s) => (s.id + ' ' + s.name).toLowerCase().includes(filter.toLowerCase()))
                          .map((src) => {
                            const catItem = catalog?.items.find((x) => x.id === src.id);
                            const isAvailable = !!catItem?.available;
                            return (
                            <tr key={src.id}>
                              <td data-label="Source">
                                <div style={{ fontWeight: 600 }}>{src.name}</div>
                                <div className="muted" style={{ fontSize: 11.5 }}>
                                  {src.id}
                                </div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4, alignItems: 'center' }}>
                                  {catItem?.envKeys?.length ? (
                                    <button
                                      className="btn btn-ghost"
                                      onClick={() => openVault(catItem)}
                                    >
                                      Credentials{catItem.envConfigured ? ' (set)' : ''}
                                    </button>
                                  ) : null}
                                  {src.id === 'company_careers_jsonld' && (
                                    <button
                                      className="btn btn-ghost"
                                      onClick={() => {
                                        setUrlConfigSource(src);
                                        setUrlConfigText(
                                          Array.isArray(src.config?.urls) ? src.config.urls.join('\n') : '',
                                        );
                                      }}
                                    >
                                      Configure URLs
                                    </button>
                                  )}
                                </div>
                              </td>
                              <td data-label="Kind">
                                <span className="pill pill-slate">{src.kind}</span>
                              </td>
                              <td data-label="Status">
                                <span
                                  className={`pill ${
                                    !isAvailable ? 'pill-slate' : src.enabled ? 'pill-green' : 'pill-slate'
                                  }`}
                                  title={!isAvailable ? catItem?.blocker || 'Unavailable' : undefined}
                                >
                                  {!isAvailable ? 'Restricted' : src.enabled ? 'Active' : 'Disabled'}
                                </span>
                              </td>
                              <td data-label="Last Scan" className="muted">
                                {src.last_scan_at
                                  ? `${new Date(src.last_scan_at).toLocaleString()} (${src.last_status ?? 'ok'})`
                                  : 'Never'}
                              </td>
                              <td data-label="Actions">
                                <div style={{ display: 'flex', gap: 6 }}>
                                  <button
                                    className="btn btn-ghost"
                                    disabled={
                                      busySource === src.id ||
                                      (!src.enabled &&
                                        !catalog?.items.find((x) => x.id === src.id)?.available)
                                    }
                                    onClick={() => handleToggleSource(src)}
                                  >
                                    {src.enabled ? 'Disable' : 'Enable'}
                                  </button>
                                  <button
                                    className="btn btn-ghost"
                                    disabled={
                                      running ||
                                      !src.enabled ||
                                      !catalog?.items.find((x) => x.id === src.id)?.available ||
                                      busySource === src.id
                                    }
                                    onClick={() => handleRunScan(src.id)}
                                  >
                                    {busySource === src.id ? 'Running...' : 'Scan'}
                                  </button>
                                </div>
                              </td>
                            </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {catalog && (
                <div className="card">
                  <h2 style={{ fontSize: 15, marginTop: 0, marginBottom: 8 }}>
                    Master Source Catalog ({catalog.total} deduplicated)
                  </h2>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {Object.entries(catalog.counts).map(([status, count]) => (
                      <span
                        key={status}
                        className={`pill ${status === 'implemented_verified' ? 'pill-green' : 'pill-slate'}`}
                      >
                        {status}: {count}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="card">
                <h2 style={{ fontSize: 15, marginTop: 0, marginBottom: 10 }}>Recent Scan Runs</h2>
                {runs.length === 0 ? (
                  <p className="muted">No scan runs recorded yet.</p>
                ) : (
                  <div className="table-wrap">
                    <table className="records">
                      <thead>
                        <tr>
                          <th>Source</th>
                          <th>Status</th>
                          <th>Pages / feeds</th><th>Raw rows</th><th>Fetched</th>
                          <th>Inserted</th>
                          <th>Updated</th>
                          <th>Duplicates</th><th>Rejected URLs</th><th>Invalid rows</th><th>Expired</th><th>Duration</th><th>Errors</th>
                          <th>Started</th>
                        </tr>
                      </thead>
                      <tbody>
                        {runs.map((r) => (
                          <tr key={r.id}>
                            <td data-label="Source">{r.source_id || 'all'}</td>
                            <td data-label="Status">
                              <span
                                className={`pill ${r.status === 'completed' ? 'pill-green' : 'pill-slate'}`}
                              >
                                {r.status}
                              </span>
                            </td>
                            <td data-label="Pages / feeds">{r.meta?.pages??'-'}</td><td data-label="Raw rows">{r.meta?.rawRows??'-'}</td><td data-label="Fetched">{r.jobs_fetched}</td>
                            <td data-label="Inserted">{r.jobs_inserted}</td>
                            <td data-label="Updated">{r.jobs_updated}</td>
                            <td data-label="Duplicates">{r.meta?.duplicates??'-'}</td><td data-label="Rejected URLs">{r.meta?.rejectedUrls??'-'}</td><td data-label="Invalid rows">{r.meta?.invalidRows??'-'}</td><td data-label="Expired">{r.jobs_expired}</td><td data-label="Duration">{Math.max(0,Math.round(((r.finished_at?Date.parse(r.finished_at):Date.now())-Date.parse(r.started_at))/1000))}s</td><td data-label="Errors">{r.error_count}</td>
                            <td data-label="Started" className="muted">{new Date(r.started_at).toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {scanErrors.length > 0 && (
                  <div style={{ marginTop: 14 }}>
                    <h3 style={{ fontSize: 13, marginBottom: 6 }}>Recent Errors</h3>
                    {scanErrors.slice(0, 5).map((e) => (
                      <div key={e.id} className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                        <strong>{e.source_id}:</strong> {e.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'hiredoor' && (
            <>
              <div className="kpi-grid">
                <div className="card">
                  <div className="kpi-label">Scraper Status</div>
                  <div className="kpi-value" style={{ fontSize: 18, textTransform: 'uppercase' }}>
                    {hireDoor?.state.status ?? 'idle'}
                  </div>
                </div>
                <div className="card">
                  <div className="kpi-label">Published Jobs</div>
                  <div className="kpi-value">{hireDoor?.publishedJobs ?? '—'}</div>
                </div>
                <div className="card">
                  <div className="kpi-label">Integration</div>
                  <div className="kpi-value" style={{ fontSize: 16 }}>
                    {hireDoor?.unavailable ? 'Unavailable' : hireDoor?.authorized === true ? 'Approved' : 'Required'}
                  </div>
                </div>
                <div className="card">
                  <div className="kpi-label">Credentials</div>
                  <div className="kpi-value" style={{ fontSize: 16 }}>
                    {hireDoor?.unavailable ? 'Disabled' : hireDoor?.credentialsConfigured ? hireDoor.accountMasked || 'Configured' : 'Missing'}
                  </div>
                </div>
              </div>

              {hireDoor && (hireDoor.unavailable || !hireDoor.credentialsConfigured) && (
                <div className="banner banner-warn">
                  {hireDoor.unavailable
                    ? 'HireDoor integration temporarily unavailable. Existing published jobs remain preserved.'
                    : 'Configure HIREDOOR_EMAIL and HIREDOOR_PASSWORD in backend .env to enable authenticated HireDoor scanning.'}
                </div>
              )}

              <div className="card">
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <div>
                    <h2 style={{ fontSize: 15, margin: 0 }}>HireDoor Scraper Controls</h2>
                    <p className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
                      {hireDoor?.unavailable
                        ? `HireDoor integration temporarily unavailable · Published: ${hireDoor.publishedJobs}`
                        : hireDoor?.credentialsConfigured
                          ? `Account: ${hireDoor.accountMasked} · Published: ${hireDoor.publishedJobs}${hireDoor.dailySchedulerEnabled ? ' · Daily sync ON' : ''}`
                          : 'Configure HIREDOOR_EMAIL & HIREDOOR_PASSWORD in backend .env'}
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <button
                      className="btn btn-ghost"
                      onClick={() => void loadHireDoor().catch((e) => setError((e as Error).message))}
                    >
                      <RefreshCw size={14} /> Refresh
                    </button>
                    <button className="btn btn-ghost" onClick={() => selectTab('sources')}>
                      <Database size={14} /> Sources & Scans
                    </button>
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
                  <select aria-label="HireDoor vertical" value={hdCategory} onChange={(e) => setHdCategory(e.target.value as 'Tech' | 'Non-Tech' | 'both')} style={{ minHeight: 34, fontSize: 12.5 }}>
                    <option value="both">Tech + Non-Tech</option>
                    <option value="Tech">Tech only</option>
                    <option value="Non-Tech">Non-Tech only</option>
                  </select>
                  <select aria-label="HireDoor scan mode" value={hdMode} onChange={(e) => setHdMode(e.target.value as 'incremental' | 'full' | 'pages')} style={{ minHeight: 34, fontSize: 12.5 }}>
                    <option value="incremental">Incremental</option>
                    <option value="full">Full scan</option>
                    <option value="pages">Specific pages</option>
                  </select>
                  {hdMode === 'pages' ? (
                    <input aria-label="Pages" placeholder="Pages e.g. 1,2,3" value={hdPages} onChange={(e) => setHdPages(e.target.value)} style={{ width: 130, minHeight: 34, fontSize: 12.5 }} />
                  ) : (
                    <>
                      <input aria-label="Max jobs" title="Max jobs per vertical (1-500)" type="number" min={1} max={500} value={hdLimit} onChange={(e) => setHdLimit(e.target.value)} style={{ width: 84, minHeight: 34, fontSize: 12.5 }} />
                      <input aria-label="Max pages" title="Max pages per vertical (1-100)" type="number" min={1} max={100} value={hdMaxPages} onChange={(e) => setHdMaxPages(e.target.value)} style={{ width: 76, minHeight: 34, fontSize: 12.5 }} />
                    </>
                  )}
                  <button
                    className="btn btn-primary"
                    disabled={hdBusy || Boolean(hireDoor?.unavailable) || Boolean(hireDoor?.state.isActive) || hireDoor?.authorized !== true || !hireDoor?.credentialsConfigured}
                    onClick={async () => {
                      setHdBusy(true); setError(null);
                      try {
                        const pages = hdPages.split(/[,;\s]+/).map((p) => Number.parseInt(p, 10)).filter((p) => p > 0);
                        await adminApi.hireDoorStart({
                          category: hdCategory,
                          mode: hdMode,
                          limit: Math.min(500, Math.max(1, Number.parseInt(hdLimit, 10) || 150)),
                          maxPages: Math.min(100, Math.max(1, Number.parseInt(hdMaxPages, 10) || 25)),
                          ...(hdMode === 'pages' ? { pages } : {}),
                        });
                        setHireDoor(await adminApi.hireDoorStatus());
                        setNotice('HireDoor scan started. Watch live logs below.');
                      } catch (e) { setError((e as Error).message); }
                      finally { setHdBusy(false); }
                    }}
                  >
                    <Play size={14} /> Start HireDoor
                  </button>
                  <button
                    className="btn btn-ghost"
                    disabled={hdBusy || Boolean(hireDoor?.unavailable) || !hireDoor?.state.isActive}
                    onClick={async () => {
                      setHdBusy(true); setError(null);
                      try { await adminApi.hireDoorStop(); setHireDoor(await adminApi.hireDoorStatus()); }
                      catch (e) { setError((e as Error).message); }
                      finally { setHdBusy(false); }
                    }}
                  >
                    Stop
                  </button>
                  <button
                    className="btn btn-ghost"
                    disabled={hdBusy || Boolean(hireDoor?.unavailable) || Boolean(hireDoor?.state.isActive) || !hireDoor?.state.canResume || hireDoor?.authorized !== true}
                    onClick={async () => {
                      setHdBusy(true); setError(null);
                      try { await adminApi.hireDoorResume(); setHireDoor(await adminApi.hireDoorStatus()); setNotice('Resumed HireDoor scan.'); }
                      catch (e) { setError((e as Error).message); }
                      finally { setHdBusy(false); }
                    }}
                  >
                    Resume{hireDoor?.state.remainingCount ? ` (${hireDoor.state.remainingCount})` : ''}
                  </button>
                </div>
                {hireDoor?.state && (
                  <div style={{ fontSize: 12 }}>
                    <div style={{ height: 6, background: '#e2e8f0', borderRadius: 999, overflow: 'hidden', marginBottom: 6 }}>
                      <div
                        style={{
                          height: '100%',
                          background: hireDoor.state.status === 'failed' ? '#ef4444' : '#10b981',
                          width: `${hireDoor.state.totalToScrape > 0 ? Math.min(100, Math.round((hireDoor.state.processedCount / hireDoor.state.totalToScrape) * 100)) : 0}%`,
                          transition: 'width 0.3s ease',
                        }}
                      />
                    </div>
                    <div className="muted">
                      {hireDoor.state.currentStep} · Pages: {hireDoor.state.totalPagesScanned}/{hireDoor.state.maxPages} ·
                      Jobs: {hireDoor.state.processedCount}/{hireDoor.state.totalToScrape} ·
                      Saved: {hireDoor.state.savedCount} · Updated: {hireDoor.state.updatedCount} ·
                      Dup: {hireDoor.state.duplicateCount} · No apply URL: {hireDoor.state.skippedNoApplyCount} ·
                      Errors: {hireDoor.state.errorsCount}
                      {hireDoor.state.jobsPerMinute > 0 ? ` · ${hireDoor.state.jobsPerMinute} jobs/min` : ''}
                    </div>
                    {hireDoor.state.lastError && (
                      <div className="banner banner-error" style={{ marginTop: 10 }}>
                        {hireDoor.state.lastError}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
                  <h2 style={{ fontSize: 15, margin: 0 }}>HireDoor Logs</h2>
                  <button className="btn btn-ghost" onClick={() => setLogPaused((p) => !p)}>
                    {logPaused ? 'Resume logs' : 'Pause logs'}
                  </button>
                </div>
                <div
                  style={{
                    background: '#0f172a',
                    color: '#e2e8f0',
                    borderRadius: 10,
                    padding: 12,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontSize: 12,
                    maxHeight: 280,
                    overflowY: 'auto',
                  }}
                >
                  {(() => {
                    const hdLogs = scanLogs.filter(
                      (entry) => entry.sourceId === 'hiredoor' || entry.sourceName.toLowerCase().includes('hiredoor'),
                    );
                    if (!hdLogs.length) {
                      return <div style={{ color: '#94a3b8' }}>No HireDoor logs in the current server session yet.</div>;
                    }
                    return hdLogs.slice(-100).map((entry) => (
                      <div
                        key={entry.id}
                        style={{
                          color: entry.level === 'error' ? '#fca5a5' : entry.level === 'warn' ? '#fcd34d' : '#a7f3d0',
                          lineHeight: 1.55,
                        }}
                      >
                        [{new Date(entry.timestamp).toLocaleTimeString()}] {entry.message}
                      </div>
                    ));
                  })()}
                </div>
              </div>
            </>
          )}

          {tab === 'jobs' && (
            <div className="card">
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
                <input
                  style={{
                    height: 36,
                    padding: '0 10px',
                    borderRadius: 8,
                    border: '1px solid var(--mv-border)',
                    minWidth: 220,
                  }}
                  placeholder="Search jobs by title or company"
                  value={jobQuery}
                  onChange={(e) => {
                    setPage(0);
                    setJobQuery(e.target.value);
                  }}
                />
                <select
                  style={{
                    height: 36,
                    padding: '0 10px',
                    borderRadius: 8,
                    border: '1px solid var(--mv-border)',
                  }}
                  value={jobFilter}
                  onChange={(e) => {
                    setPage(0);
                    setJobFilter(e.target.value);
                  }}
                >
                  <option value="">All statuses</option>
                  <option value="published">Published</option>
                  <option value="draft">Draft</option><option value="hidden">Hidden</option>
                  <option value="expired">Expired</option>
                </select>
                <button className="btn btn-ghost" onClick={loadJobs}>
                  Filter
                </button>
              </div>
              <button disabled={!page} onClick={() => setPage(page - 1)}>
                Previous
              </button>{' '}
              Page {page + 1}{' '}
              <button disabled={jobs.length < 50} onClick={() => setPage(page + 1)}>
                Next
              </button>
              {jobs.length === 0 ? (
                <p className="muted">No jobs found. Trigger a scan under Sources &amp; Scans.</p>
              ) : (
                <div className="table-wrap">
                  <table className="records">
                    <thead>
                      <tr>
                        <th>Title</th>
                        <th>Company</th>
                        <th>Sources</th>
                        <th>Status</th>
                        <th>Moderate</th>
                      </tr>
                    </thead>
                    <tbody>
                      {jobs.map((job) => (
                        <tr key={job.id}>
                          <td data-label="Title"><details><summary>Edit details</summary><form onSubmit={async e=>{e.preventDefault();const f=new FormData(e.currentTarget);try{await fetchJson('/api/v1/admin/content/jobs/'+job.id,{method:'PUT',body:{salary_text:f.get('salary'),location:f.get('location')}});setNotice('Job updated');await loadJobs()}catch(e){setError((e as Error).message)}}}><label>Location<input name="location" placeholder="e.g. Bengaluru, India" defaultValue={job.location||''}/></label><label>Pay as listed<input name="salary" placeholder="e.g. ₹8L - ₹12L/yr" defaultValue={job.salary_text||''}/></label><button>Save job</button></form></details>
                            <div style={{ fontWeight: 600 }}>{job.title}</div>
                            <div className="muted" style={{ fontSize: 11.5 }}>
                              {job.remote ? 'Remote' : job.location || 'Unspecified'}
                            </div>
                          </td>
                          <td data-label="Company">{job.company_name}</td>
                          <td data-label="Sources">
                            <span className="pill pill-blue">
                              {Array.isArray(job.sources) ? job.sources.length : 1} source(s)
                            </span>
                          </td>
                          <td data-label="Status">
                            <span
                              className={`pill ${job.status === 'published' ? 'pill-green' : 'pill-slate'}`}
                            >
                              {job.status}
                            </span>
                          </td>
                          <td data-label="Moderate">
                            <JobModeration key={job.status} title={job.title} status={job.status} apply={status => handleJobStatus(job.id, status)} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {tab==='content'&&<Content/>}{tab==='intelligence'&&<Intelligence/>}
          {tab === 'billing' && (
            <React.Suspense fallback={<div className="card">Loading billing settings...</div>}>
              <Billing />
            </React.Suspense>
          )}
          {tab === 'support' && <Support />}
          {tab === 'users' && (
            <div className="card">
              <h2 style={{ fontSize: 15, marginTop: 0, marginBottom: 12 }}>Registered Accounts</h2>
              <form className="accountSearch" onSubmit={e=>{e.preventDefault();setUsersPage(0);applySearch(accountSearch.trim())}}>
              <input aria-label="Search accounts" type="search" placeholder="Search users by name or email" value={accountSearch} maxLength={90} onChange={e=>searchAccount(e.target.value)}/>
              <button className="btn btn-primary">Search</button><button type="button" className="btn btn-ghost" onClick={()=>{searchAccount('');applySearch('');setUsersPage(0)}}>Clear</button></form>
              <button disabled={loadingUsers||!usersPage} onClick={() => setUsersPage(usersPage - 1)}>
                Previous
              </button>{' '}
              Page {usersPage + 1}{' '}
              <button disabled={loadingUsers||users.length < 100} onClick={() => setUsersPage(usersPage + 1)}>
                Next
              </button>
              {users.length === 0 ? (
                <p className="muted">{loadingUsers?'Loading accounts...':'No matching accounts.'}</p>
              ) : (
                <div className="table-wrap">
                  <table className="records">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Email</th>
                        <th>Role</th>
                        <th>Created</th>
                      </tr>
                    </thead>
                    <tbody>
                      {users.map((u) => (
                        <tr key={u.id}>
                          <td data-label="Name">{u.full_name || '—'}</td>
                          <td data-label="Email">{u.email || '—'}</td>
                          <td data-label="Role">
                            <span className={`pill ${u.role === 'admin' ? 'pill-blue' : 'pill-slate'}`}>
                              {u.role}
                            </span>
                            {u.role === 'candidate' &&
                              [true, false].map((v) => (
                                <button
                                  key={String(v)}
                                  onClick={() => {
                                    if (
                                      confirm(
                                        (v ? 'Suspend for 30 days' : 'Restore access') +
                                          ' ? ' +
                                          u.email +
                                          '?',
                                      )
                                    )
                                      void adminApi
                                        .access(u.id, v)
                                        .then(() => setNotice('Access updated'))
                                        .catch((e) => setError(e.message));
                                  }}
                                >
                                  {v ? 'Suspend' : 'Restore'}
                                </button>
                              ))}
                            <span></span>
                          </td>
                          <td data-label="Created" className="muted">{new Date(u.created_at).toLocaleDateString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function AppRouter() {
  const { loading, adminUser } = useAdminAuth();

  if (loading) {
    return (
      <div className="login-shell">
        <div className="muted">Verifying session...</div>
      </div>
    );
  }

  return adminUser ? <DashboardView /> : <LoginView />;
}

export default function App() {
  return (
    <AdminAuthProvider>
      <AppRouter />
    </AdminAuthProvider>
  );
}
