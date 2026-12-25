import '../src/config/env.ts';
import {MASTER_SOURCE_CATALOG} from '../src/services/ingestion/sourceCatalog.ts';
import {sourceBlocker} from '../src/services/ingestion/control.ts';
import {getSupabaseAdminClient} from '../src/lib/supabase.ts';
import {writeFileSync} from 'node:fs';
const db=getSupabaseAdminClient();
const result=await db.from('job_sources').select('id,enabled,last_scan_at,last_status');
if(result.error)throw Error('Could not load live source registry');
const ids=new Map(result.data.map(x=>[x.id,x]));
const rows=MASTER_SOURCE_CATALOG.map(({id,name})=>{
 const row=ids.get(id);
 return {id,name,enabled:!!row?.enabled,blocker:!row?'Source missing in database':sourceBlocker(id)||(!row.enabled?'Disabled by administrator':null),lastStatus:row?.last_status,lastScan:row?.last_scan_at};
});
if(rows.length!==ids.size||rows.some(x=>!ids.has(x.id)))throw Error('Registry mismatch');
writeFileSync(new URL('../../artifacts/sources-0018.json',import.meta.url),JSON.stringify(rows,null,2));
console.log('registry',rows.length,'enabled',rows.filter(r=>r.enabled).length,'enabled but blocked',rows.filter(r=>r.enabled&&r.blocker).length);
