import '../src/config/env.ts';
import {createClient} from '@supabase/supabase-js';
import {randomUUID} from 'node:crypto';
import {getSupabaseAdminClient} from '../src/lib/supabase.ts';
import {createNotificationAndPush} from '../src/services/notifications/pushSender.ts';
import assert from 'node:assert/strict';
if(process.env.APPROVED_TEMPORARY_USERS!=='yes')throw Error('Approval required');
const admin=getSupabaseAdminClient();const db=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_PUBLISHABLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const email='mv-'+randomUUID()+'@example.com',password=randomUUID()+'Aa7!';
const {data:{user}}=await admin.auth.admin.createUser({email,password,email_confirm:true});assert(user);
let channel;const key=randomUUID();let received=false;
try{
const session=await db.auth.signInWithPassword({email,password});assert(session.data.session);
await db.realtime.setAuth(session.data.session.access_token);
channel=db.channel('unread-'+user.id+'-'+randomUUID());
const wait=ms=>new Promise(r=>setTimeout(r,ms));
channel.on('system',{},x=>console.log('system',x.extension,x.status)).on('postgres_changes',{schema:'public',table:'notifications',event:'*',filter:'user_id=eq.'+user.id},event=>{if(event.new?.dedup_key===key){console.log('event',event.eventType);received=true}});
await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('subscribe timeout')),25000);channel.subscribe(status=>{console.log(status);if(status==='SUBSCRIBED'){clearTimeout(timer);resolve()}})});
await wait(4000);
const note={userId:user.id,kind:'system',title:'Temporary delivery test',body:'Isolated test user',dedupKey:key};
assert((await createNotificationAndPush(note)).stored);
assert((await createNotificationAndPush(note)).skippedDuplicate);
const read=await db.from('notifications').select('id').eq('dedup_key',key);assert.equal(read.data?.length,1);console.log('PASS durable notification and duplicate rejection');
for(let i=0;i<60&&!received;i++)await wait(1000);
assert(received);console.log('PASS Realtime delivery');
}finally{try{if(channel)await db.removeChannel(channel)}finally{assert(!(await admin.auth.admin.deleteUser(user.id)).error);console.log('Cleanup OK')}}