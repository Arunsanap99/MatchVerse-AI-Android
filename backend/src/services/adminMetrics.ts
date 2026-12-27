import {getSupabaseAdminClient} from '../lib/supabase.js';

export async function adminMetrics(since:string):Promise<Record<string,any>>{
  const db=getSupabaseAdminClient();
  if(!db)throw Error('Admin database unavailable');
  for(let attempt=0;attempt<2;attempt++){
    const result=await db.rpc('mv_admin_metrics',{p_since:since}).abortSignal(AbortSignal.timeout(attempt?6500:11000));
    if(!result.error && typeof result.data?.totalJobs==='number')return result.data;
    if(result.status>0 && result.status<500 && result.error?.code!=='57014')break;
  }
  throw Error('Unable to read live metrics');
}
