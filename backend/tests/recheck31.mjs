import '../src/config/env.ts';
import {verifier} from '../src/services/ingestion/urlVerifier.ts';
import {getSupabaseAdminClient} from '../src/lib/supabase.ts';
import {writeFileSync} from 'node:fs';
const check=verifier(),db=getSupabaseAdminClient(),rows=[];rows.push(...JSON.parse((await import('node:fs')).readFileSync('../artifacts/jobs31.json','utf8')).filter(r=>r.state==='dead'));
const report=await Promise.all(rows.map(async r=>({...r,state:await check(r)})));
const by={};for(const r of report){by[r.state]=(by[r.state]||0)+1}
console.log('checked',report.length,by,'paytm',report.find(x=>x.apply_url?.includes('54bf71dc'))?.state);
const changed=[];for(const r of report.filter(r=>r.state==='dead')){
const {data,error}=await db.from('jobs').update({status:'expired'}).eq('id',r.id).eq('status','published').eq('apply_url',r.apply_url).eq('title',r.title).select('id');
if(error)throw Error(error.code);changed.push(...data)}
writeFileSync('../artifacts/expired31.json',JSON.stringify(changed));console.log('expired',changed.length)