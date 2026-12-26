// Run from backend with node --env-file=.env tests/source-audit46.mjs <ISO start>.
import {getSupabaseAdminClient} from '../dist/lib/supabase.js';
import {catalog} from '../dist/services/ingestion/evidence.js';
import {supportedSource} from '../dist/services/ingestion/runner.js';
import {boards} from '../dist/services/ingestion/urlVerifier.js';
import {writeFile} from 'node:fs/promises';
const since=new Date(process.argv[2]).toISOString();
const end=new Date().toISOString();
const db=getSupabaseAdminClient();
const {items,history}=await catalog(since);
const registry=await db.from('job_sources').select('id,enabled');
if(registry.error)throw registry.error;
const enabled=new Map(registry.data.map(row=>[row.id,row.enabled]));
if(enabled.size!==126||new Set(items.map(row=>row.id)).size!==126||items.some(x=>!enabled.has(x.id)))throw Error('Registry mismatch');
const count=async(table,filter=q=>q)=>{
 const r=await filter(db.from(table).select('id',{count:'exact',head:true}).gte('created_at',since).lt('created_at',end));
 if(r.error)throw r.error;
 return r.count;
};
const [companies,jobs,notifications]=await Promise.all([count('companies'),count('jobs'),count('notifications',q=>q.eq('kind','job_match'))]);
const statusCounts={'operational':0,'missing adapter':0,'missing API credentials':0,'authorization required':0,'temporarily unavailable':0};
let scanned=0,inserted=0,fetched=0;
const table=items.map(s=>{
 const runs=history.filter(r=>r.source_id===s.id&&Date.parse(r.finished_at)<Date.parse(end));
 const latest=runs[0];
 const added=runs.reduce((n,r)=>n+r.jobs_inserted,0);
 if(latest)scanned++;
 inserted+=added;
 fetched+=runs.reduce((n,r)=>n+r.jobs_fetched,0);
 statusCounts[s.classification]++;
 const note=latest?latest.status+' / '+latest.error_count+' errors / '+latest.finished_at:
   s.classification==='missing API credentials'?'No usable credential set. '+(supportedSource(s.id)?'Adapter present.':'Adapter not enabled.') :
   s.permitsAutomatedFetch==='verify'&&s.integrationStatus!=='restricted_or_partner'?'Provider terms need verification.':
   s.classification==='authorization required'&&s.permitsAutomatedFetch==='conditional'?'Employer grant required. '+s.accessNote :
   s.classification==='authorization required' ? s.accessNote : s.blocker||'No completed live scan in window.';
 return [s.id,s.name,s.kind,enabled.get(s.id)?'yes':'no',s.classification,supportedSource(s.id)?'yes':'no',boards.filter(b=>b[0]===s.id).length,latest?.jobs_fetched??'-',latest?.jobs_updated??'-',added,note];
});
const summary={since,end,registered:items.length,enabled:[...enabled.values()].filter(Boolean).length,scanned,statusCounts,companies,jobs,notifications,fetched,inserted};
console.log(summary);
console.log('Unverified enabled sources',items.filter(x=>enabled.get(x.id)&&x.classification!=='operational').map(x=>x.id));
if(process.env.SAVE_AUDIT==='true'){
 if(scanned!==summary.enabled||jobs!==inserted)throw Error('Reconcile run and database totals before export');
 const output=['# MatchVerse source audit', '', 'Window from '+since+' to '+end+'. '+scanned+' providers tested. '+companies+' new company rows and '+inserted+' jobs inserted. '+notifications+' new job match notifications recorded.','',
 'Operational requires a completed, error-free run with eligible results during this window. Duplicate-only scans can qualify. Disabled and gated entries were checked against the database, adapter registry and access settings without contacting restricted endpoints. Adapter presence does not establish authorization. Board counts refer to approved ATS tenants. Fetched and updated refer to the latest run. Inserted includes all completed attempts in this window.', '',
 '| ID | Platform | Type | Enabled | Classification | Adapter | Boards | Fetched | Updated | Inserted | Evidence or blocker |',
 '|---|---|---|---|---|---|---:|---:|---:|---:|---|',
 ...table.map(row=>'| '+row.map(cell=>String(cell).replaceAll('|','/')).join(' | ')+' |')];
 await writeFile('../SOURCE_AUDIT_0046.md',output.join('\n')+'\n');
}
