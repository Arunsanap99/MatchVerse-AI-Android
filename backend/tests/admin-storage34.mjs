import '../dist/config/runtime.js';
import {getSupabaseAdminClient} from '../dist/lib/supabase.js';
const db=getSupabaseAdminClient();
const tables=['profiles','jobs','companies','resumes','saved_jobs','job_applications','job_sources','scan_runs','scan_errors','scan_control','support_tickets','user_devices','admin_events','matchy_knowledge','match_preferences','matchy_feedback','billing_items','billing_subscriptions','billing_revenue','email_queue','push_queue','promotions','hiring_announcements','campaign_totals','mv_public_config','mv_releases','mv_test_events','mv_test_orders'];
for(const table of tables){
 const result=await db.from(table).select('*',{count:'exact',head:true});
 console.log(table,result.error||result.count===null?('UNAVAILABLE '+result.status):result.count)
}
const last=await db.from('scan_runs').select('jobs_fetched,jobs_inserted,jobs_updated,jobs_expired,error_count,status,meta').order('started_at',{ascending:false}).limit(12);
if(!last.error){
 const totals={};for(const k of ['jobs_fetched','jobs_inserted','jobs_updated','jobs_expired','error_count','duplicates','invalidRows','rejectedUrls'])totals[k]=last.data.reduce((sum,r)=>sum+Number(r[k]??r.meta?.[k]??0),0);
 console.log('last12',JSON.stringify(totals))
}
const flag=await db.from('billing_settings').select('monetization_enabled').single();console.log('monetization_enabled',flag.data?.monetization_enabled);
const valid=await db.from('resumes').select('id',{count:'exact',head:true}).eq('parsed_data->>validated','true');
console.log('validated resumes',valid.error?.code||valid.count);
const present=await db.from('jobs').select('id',{count:'exact',head:true}).eq('status','published');console.log('published',present.count)
