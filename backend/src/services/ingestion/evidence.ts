import {getSupabaseAdminClient} from '../../lib/supabase.js';
import {MASTER_SOURCE_CATALOG, type CatalogSource} from './sourceCatalog.js';
import {credentialBlocker} from './control.js';
import {supportedSource} from './runner.js';

export type Evidence = { source_id:string; status:string; finished_at:string|null; jobs_fetched:number; jobs_inserted:number; jobs_updated:number; error_count:number; meta?: {invalidRows?:number; rejectedUrls?:number; excludedExpired?:number} };
export function classify(s:CatalogSource, stored:Set<string>, run?:Evidence, now=Date.now()) {
  if(s.id==='hiredoor'&&process.env.HIREDOOR_AUTOMATION_APPROVED!=='true')return 'authorization required';
  if(s.integrationStatus==='restricted_or_partner'||s.permitsAutomatedFetch==='no'||s.permitsAutomatedFetch==='verify'||
    (s.permitsAutomatedFetch==='conditional'&&!s.requiresKey)||
    (s.id==='company_careers_jsonld'&&credentialBlocker(s.id,stored))||
    (s.id==='jsearch'&&!supportedSource(s.id)))return 'authorization required';
  if(s.requiresKey&&!stored.has(s.id)&&(!s.envKeys?.length||!s.envKeys.every(k=>process.env[k]?.trim())))return 'missing API credentials';
  if(!supportedSource(s.id))return 'missing adapter';
  if(run?.source_id===s.id && run.status==='completed' && run.error_count===0 && run.finished_at &&
    Date.parse(run.finished_at)<=now && Date.parse(run.finished_at)>now-7*86400000 &&
    run.jobs_fetched > (run.meta?.invalidRows??0)+(run.meta?.rejectedUrls??0)+(run.meta?.excludedExpired??0))
    return 'operational';
  return 'temporarily unavailable';
}
export async function sourceEvidence(since=new Date(Date.now()-7*86400000).toISOString()) {
  const db=getSupabaseAdminClient()!;
  const latest=new Map<string,Evidence>();
  const history:Evidence[]=[];
  for(let offset=0;;offset+=500){
    const result=await db.from('scan_runs')
      .select('source_id,status,finished_at,jobs_fetched,jobs_inserted,jobs_updated,error_count,meta')
      .gte('started_at',since).not('finished_at','is',null).order('finished_at',{ascending:false}).order('id').range(offset,offset+499);
    if(result.error)throw result.error;
    for(const row of result.data){
      if(!latest.has(row.source_id))latest.set(row.source_id,row);
      history.push(row);
    }
    if(result.data.length<500)break;
  }
  return {latest,history};
}
export async function catalog(since?:string){
  const [credentials,{latest,history}]=await Promise.all([getSupabaseAdminClient()!.from('source_credentials').select('source_id'),sourceEvidence(since)]);
  if(credentials.error)throw credentials.error;
  const stored=new Set<string>(credentials.data.map(x=>x.source_id));
  const counts:Record<string,number>={};
  const items=MASTER_SOURCE_CATALOG.map(s=>{
    const evidence=latest.get(s.id);
    const classification=classify(s,stored,evidence);
    counts[classification]=(counts[classification]||0)+1;
    const blocker=credentialBlocker(s.id,stored);
    return {...s,classification,available:!blocker,blocker,
      envConfigured:stored.has(s.id)||(!s.requiresKey||!!s.envKeys?.length&&s.envKeys.every(k=>!!process.env[k]?.trim())),
      fetched:evidence?.jobs_fetched,inserted:evidence?.jobs_inserted,errors:evidence?.error_count,verifiedAt:evidence?.finished_at};
  });
  return {items,counts,history};
}
