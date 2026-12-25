import '../src/config/env.ts';
import {verifier} from '../src/services/ingestion/urlVerifier.ts';
import {getSupabaseAdminClient} from '../src/lib/supabase.ts';
import {writeFileSync} from 'node:fs';
const check=verifier(),db=getSupabaseAdminClient(),rows=[];let cursor='';
while(true){
let q=db.from('jobs').select('id,source_id,company_name,title,apply_url,expires_at').eq('status','published').order('id').limit(400);
if(cursor)q=q.gt('id',cursor);
const {data,error}=await q;if(error)throw Error(error.code);
if(!data.length)break;rows.push(...data);cursor=data.at(-1).id;
}
const report=await Promise.all(rows.map(async r=>({...r,state:await check(r)})));
const by={};for(const r of report){by[r.state]=(by[r.state]||0)+1}
console.log('checked',report.length,by,'paytm',report.find(x=>x.apply_url?.includes('54bf71dc'))?.state);
writeFileSync('../artifacts/jobs31.json',JSON.stringify(report));
