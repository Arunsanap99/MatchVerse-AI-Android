import {scope} from './operations.js';
import {createHmac,timingSafeEqual,createHash,randomUUID} from 'node:crypto';
import express,{Router} from 'express';
import {z} from 'zod';
import {getSupabaseAdminClient} from '../lib/supabase.js';
import {createAuthMiddleware,requireAdmin} from '../middleware/auth.js';
export function validSignature(raw:Buffer|string,sig:string,secret:string){
 if(!secret||!/^[a-f0-9]{64}$/i.test(sig))return false;
 return timingSafeEqual(createHmac('sha256',secret).update(raw).digest(),Buffer.from(sig,'hex'))
}
export function testOnly(){
 return (process.env.PAYMENT_MODE||'test')==='test'&&(process.env.MONETIZATION_ENABLED||'false')==='false'&&process.env.NODE_ENV!=='production'
}
export function razorpayTestMode(){
 return (process.env.PAYMENT_MODE||'test')==='test'&&(process.env.MONETIZATION_ENABLED||'false')==='false'&&Boolean(process.env.RAZORPAY_KEY_ID?.startsWith('rzp_test_'))&&Boolean(process.env.RAZORPAY_KEY_SECRET)
}
export function razorpayLiveMode(){
 return (process.env.PAYMENT_MODE||'test')==='live'&&(process.env.MONETIZATION_ENABLED||'false')==='true'&&process.env.RAZORPAY_LIVE_APPROVED==='true'&&Boolean(process.env.RAZORPAY_LIVE_KEY_ID?.startsWith('rzp_live_'))&&Boolean(process.env.RAZORPAY_LIVE_KEY_SECRET)&&Boolean(process.env.RAZORPAY_LIVE_WEBHOOK_SECRET)
}
export function isReviewerAccount(user:{id:string;email?:string|null}){
 const reviewerEmail=process.env.RAZORPAY_REVIEWER_EMAIL?.trim().toLowerCase();
 const reviewerId=process.env.RAZORPAY_REVIEWER_USER_ID?.trim();
 if(reviewerId&&user.id===reviewerId)return true;
 if(reviewerEmail&&user.email?.toLowerCase()===reviewerEmail)return true;
 return false;
}
function isFinanceAdmin(user:{id:string;role?:string}){
 return user.role==='admin'&&['super_admin','finance_manager'].includes(scope(user.id));
}
export function webhookEnabled(){
 return (process.env.PAYMENT_MODE||'test')==='test'&&(process.env.MONETIZATION_ENABLED||'false')==='false'&&Boolean(process.env.RAZORPAY_WEBHOOK_SECRET)
}
export const webhook=Router();
webhook.post('/',express.raw({type:'application/json',limit:'256kb',inflate:false}),async(req,res)=>{
 const secret=process.env.RAZORPAY_WEBHOOK_SECRET;
 if(!webhookEnabled()||!secret)return void res.sendStatus(503);
 if(!Buffer.isBuffer(req.body)||!validSignature(req.body,req.get('x-razorpay-signature')||'',secret))return void res.sendStatus(401);
 let event;
 try{event=JSON.parse(req.body.toString('utf8'))}catch{return void res.sendStatus(400)}
 const result=z.object({
  event:z.string().min(1).max(100),
  payload:z.object({
   payment:z.object({entity:z.object({
    id:z.string().max(80),
    order_id:z.string().max(80).nullable().optional(),
    amount:z.number().int().optional(),
    currency:z.string().max(10).optional(),
    status:z.string().max(40).optional(),
    amount_refunded:z.number().int().optional(),
   })}).optional(),
   order:z.object({entity:z.object({id:z.string().max(80)})}).optional(),
   qr_code:z.object({entity:z.object({
    id:z.string().regex(/^qr_[A-Za-z0-9]+$/),
    status:z.string().max(40).optional(),
    payment_amount:z.number().int().optional(),
    payments_amount_received:z.number().int().optional(),
    payments_count_received:z.number().int().optional(),
    close_by:z.number().int().nullable().optional(),
   })}).optional(),
  }).passthrough().optional(),
 }).safeParse(event);
 if(!result.success)return void res.sendStatus(400);
 const p=result.data.payload?.payment?.entity;
 const o=result.data.payload?.order?.entity;
 const qr=result.data.payload?.qr_code?.entity;
 const id=createHash('sha256').update(req.body).digest('hex');
 const db=getSupabaseAdminClient();
 if(!db)return void res.sendStatus(503);
 const stored=await db.from('mv_test_events').upsert({id,kind:result.data.event,payment_id:p?.id??null,order_id:p?.order_id??o?.id??qr?.id??null},{onConflict:'id',ignoreDuplicates:true});
 if(stored.error)return void res.sendStatus(503);
 // When a signed qr_code.credited webhook arrives, verify amount, ownership & captured status
 // before marking the test order verified. Live entitlements are never granted in Test Mode.
 if(result.data.event==='qr_code.credited'&&qr?.id&&p?.id){
  const {data:ord}=await db.from('mv_test_orders').select('id,amount,verified_at,payment_id').eq('provider_id',qr.id).maybeSingle();
  if(!ord&&p.status==='captured'&&p.currency==='INR'&&(p.amount_refunded??0)===0){
    const lookup=await db.from('mv_preview_receipts').select('id,amount,verified_at,closes_at,plan,plan_version').eq('provider',qr.id).maybeSingle();
    if(lookup.error)return void res.sendStatus(503);
    const preview=lookup.data;
    if(preview&&!preview.verified_at&&preview.amount===p.amount&&Date.parse(preview.closes_at)>Date.now()){
      const snapshot=await db.from('mv_config_versions').select('payload').eq('key',preview.plan).eq('version',preview.plan_version).single();
      if(snapshot.error)return void res.sendStatus(503);
      const days=snapshot.data.payload.cadence==='yearly'?365:30;
      const saved=await db.from('mv_preview_receipts').update({payment:p.id,verified_at:new Date().toISOString(),access_until:new Date(Date.now()+days*86400000).toISOString()}).eq('id',preview.id).is('verified_at',null);
      if(saved.error)return void res.sendStatus(503);
    }
  }
  if(ord&&!ord.verified_at&&p.status==='captured'&&p.amount===ord.amount&&p.currency==='INR'&&(p.amount_refunded??0)===0){
   await db.from('mv_test_orders').update({verified_at:new Date().toISOString(),payment_id:p.id}).eq('id',ord.id).is('verified_at',null);
  }
 }
 res.sendStatus(200)
});
async function api(path:string,body?:object){
 const key=process.env.RAZORPAY_KEY_ID,secret=process.env.RAZORPAY_KEY_SECRET;
 if(!razorpayTestMode()||!key||!secret)throw Error('Test mode unavailable');
 const r=await fetch('https://api.razorpay.com/v1/'+path,{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Basic '+Buffer.from(key+':'+secret).toString('base64'),'Content-Type':'application/json'}});
 if(!r.ok)throw Error('Provider unavailable');
 return r.json() as Promise<Record<string,unknown>>
}
export const sandbox=Router();
sandbox.use(createAuthMiddleware(),(req,res,next)=>{
 const user=req.user!;
 const tester=req.path.startsWith('/preview')&&process.env.MV_TEST_USERS?.split(',').map(x=>x.trim()).includes(user.id);
 if(!tester&&!isFinanceAdmin(user)&&!isReviewerAccount(user))return void res.sendStatus(403);
 if(!razorpayTestMode())return void res.sendStatus(503);
 next()
});
// Test catalog is separate from enabled billing_items and from live subscriptions.
sandbox.post('/preview',async(req,res)=>{
 const input=z.object({plan:z.string().regex(/^plan:[a-z0-9_-]{1,64}$/),coupon:z.string().regex(/^[a-z0-9_-]{1,64}$/).optional()}).strict().safeParse(req.body);
 if(!input.success)return void res.sendStatus(400);
 if(!webhookEnabled()||!razorpayTestMode())return void res.sendStatus(503);
 const db=getSupabaseAdminClient()!;
 const id=randomUUID();
 const reserved=await db.rpc('mv_reserve_preview',{p_id:id,p_user:req.user!.id,p_plan:input.data.plan,
   p_coupon:input.data.coupon?'coupon:'+input.data.coupon:null,p_tester:isReviewerAccount(req.user!)||process.env.MV_TEST_USERS?.split(',').map(x=>x.trim()).includes(req.user!.id)||false});
 if(reserved.error||!Number.isInteger(reserved.data))return void res.status(409).json({error:'Check eligibility, validity dates, coupon limits and test price.'});
 const amount=Number(reserved.data);
 const closeBy=Math.floor(Date.now()/1000)+720;
 try{
   const qr=await api('payments/qr_codes',{type:'upi_qr',name:'MatchVerse test',usage:'single_use',fixed_amount:true,payment_amount:amount,close_by:closeBy,notes:{preview:id,mode:'test'}});
   if(typeof qr.id!=='string'||!/^qr_[A-Za-z0-9]+$/.test(qr.id)||typeof qr.image_url!=='string'||!qr.image_url.startsWith('https://')||qr.payment_amount!==amount)throw Error();
   const saved=await db.from('mv_preview_receipts').update({provider:qr.id}).eq('id',id).select('id').single();
   if(saved.error)throw Error();
   res.status(201).json({id,amount,imageUrl:qr.image_url,closeBy,mode:'test'});
 }catch{res.status(502).json({error:'Sandbox provider unavailable. The reservation expires within 15 minutes.'})}
});
sandbox.get('/preview/:id',async(req,res)=>{
 if(!z.string().uuid().safeParse(req.params.id).success)return void res.sendStatus(400);
 const r=await getSupabaseAdminClient()!.from('mv_preview_receipts').select('amount,verified_at,access_until,closes_at').eq('account',req.user!.id).eq('id',req.params.id).maybeSingle();
 if(r.error||!r.data)return void res.sendStatus(404);
 res.json({...r.data,mode:'test'});
});
sandbox.get('/plans',async(_req,res)=>{
 const db=getSupabaseAdminClient();
 if(!db)return void res.sendStatus(503);
 const now=new Date().toISOString();
 const {data,error}=await db.from('billing_items').select('id,name,cadence,amount_minor,currency,starts_at,ends_at').eq('kind','plan').eq('enabled',true).eq('currency','INR').lte('starts_at',now).order('amount_minor');
 if(error)return void res.status(503).json({error:'Plans unavailable.'});
 const active=(data??[]).filter((p)=>!p.ends_at||Date.parse(p.ends_at)>Date.now());
 res.json({mode:'test',monetizationEnabled:false,plans:active});
});
sandbox.post('/orders',async(req,res)=>{
 const input=z.object({id:z.string().uuid(),plan:z.string().uuid()}).strict().safeParse(req.body);
 if(!input.success)return void res.sendStatus(400);
 const {id,plan}=input.data,db=getSupabaseAdminClient();
 if(!db)return void res.sendStatus(503);
 const {data:p,error}=await db.from('billing_items').select('*').eq('id',plan).eq('kind','plan').eq('enabled',true).maybeSingle();
 if(error||!p||p.currency!=='INR'||p.amount_minor<100||Date.parse(p.starts_at)>Date.now()||(p.ends_at&&Date.parse(p.ends_at)<=Date.now()))return void res.sendStatus(409);
 const created=await db.from('mv_test_orders').insert({id,user_id:req.user!.id,plan_id:plan,amount:p.amount_minor});
 if(created.error){
 if(created.error.code!=='23505')return void res.sendStatus(503);
 const {data:existing}=await db.from('mv_test_orders').select('provider_id,amount').eq('id',id).eq('plan_id',plan).eq('user_id',req.user!.id).is('verified_at',null).maybeSingle();
 if(!existing?.provider_id)return void res.sendStatus(409);
 return void res.json(existing)
 }
 try{
 const order=await api('orders',{amount:p.amount_minor,currency:'INR',receipt:id});
 if(typeof order.id!=='string'||!/^order_[a-zA-Z0-9]+$/.test(order.id)||order.amount!==p.amount_minor||order.currency!=='INR')throw Error();
 const saved=await db.from('mv_test_orders').update({provider_id:order.id}).eq('id',id).select('provider_id,amount').single();
 if(saved.error)throw Error();
 res.json(saved.data)
 }catch{res.status(502).json({error:'Order unconfirmed. Reconcile by receipt before retrying.'})}
});
sandbox.post('/verify',async(req,res)=>{
 const parsed=z.object({id:z.string().uuid(),payment:z.string().regex(/^pay_[A-Za-z0-9]+$/),signature:z.string()}).strict().safeParse(req.body);
 if(!parsed.success)return void res.sendStatus(400);
 const {id,payment,signature}=parsed.data,db=getSupabaseAdminClient();
 if(!db)return void res.sendStatus(503);
 const {data:o}=await db.from('mv_test_orders').select('*').eq('user_id',req.user!.id).eq('id',id).single();
 if(!o?.provider_id||!validSignature(o.provider_id+'|'+payment,signature,process.env.RAZORPAY_KEY_SECRET||''))return void res.sendStatus(403);
 try{
 const p=await api('payments/'+payment);
 if(p.id!==payment||p.order_id!==o.provider_id||p.status!=='captured'||p.amount!==o.amount||p.currency!=='INR'||p.amount_refunded!==0)return void res.sendStatus(409);
 if(!o.verified_at){
 const update=await db.from('mv_test_orders').update({verified_at:new Date().toISOString(),payment_id:payment}).eq('id',id).is('verified_at',null).select('id').single();
 if(update.error)return void res.sendStatus(409)
 }else if(o.payment_id!==payment)return void res.sendStatus(409);
 res.json({verified:true,mode:'test',entitlementGranted:false})
 }catch{res.sendStatus(502)}
});
async function createTestQrForOrder(db:NonNullable<ReturnType<typeof getSupabaseAdminClient>>,userId:string,planId:string,orderId:string,expiresInSeconds:number){
 const {data:p,error}=await db.from('billing_items').select('*').eq('id',planId).eq('kind','plan').eq('enabled',true).maybeSingle();
 if(error||!p||p.currency!=='INR'||p.amount_minor<100||Date.parse(p.starts_at)>Date.now()||(p.ends_at&&Date.parse(p.ends_at)<=Date.now())){
  return {status:409 as const,body:{error:'Plan unavailable or invalid for INR QR payment.'}};
 }
 const inserted=await db.from('mv_test_orders').insert({id:orderId,user_id:userId,plan_id:planId,amount:p.amount_minor});
 if(inserted.error){
  if(inserted.error.code!=='23505')return {status:503 as const,body:{error:'Could not persist QR payment attempt.'}};
  const {data:existing}=await db.from('mv_test_orders').select('id,provider_id,amount,verified_at').eq('id',orderId).eq('user_id',userId).eq('plan_id',planId).maybeSingle();
  if(!existing?.provider_id?.startsWith('qr_'))return {status:409 as const,body:{error:'Attempt already exists without an active QR code.'}};
  const qr=await api('payments/qr_codes/'+existing.provider_id);
  return {status:200 as const,body:{id:existing.id,qrId:existing.provider_id,imageUrl:qr.image_url??null,amount:existing.amount,currency:'INR',status:existing.verified_at?'paid':String(qr.status||'active'),closeBy:typeof qr.close_by==='number'?qr.close_by:null,mode:'test',entitlementGranted:false}};
 }
 const closeBy=Math.floor(Date.now()/1000)+expiresInSeconds;
 const qr=await api('payments/qr_codes',{
  type:'upi_qr',
  name:'MatchVerse AI',
  usage:'single_use',
  fixed_amount:true,
  payment_amount:p.amount_minor,
  description:`MatchVerse plan ${p.name??'Test'}`,
  close_by:closeBy,
  notes:{mv_order_id:orderId,mv_user_id:userId,mv_plan_id:planId,mode:'test'},
 });
 if(typeof qr.id!=='string'||!/^qr_[A-Za-z0-9]+$/.test(qr.id)||qr.payment_amount!==p.amount_minor)throw Error('Invalid QR response');
 const saved=await db.from('mv_test_orders').update({provider_id:qr.id}).eq('id',orderId).select('id').single();
 if(saved.error)throw Error('Failed to link QR to order');
 return {
  status:201 as const,
  body:{
   id:orderId,
   qrId:qr.id,
   imageUrl:typeof qr.image_url==='string'?qr.image_url:null,
   amount:p.amount_minor,
   currency:'INR',
   status:String(qr.status||'active'),
   closeBy:typeof qr.close_by==='number'?qr.close_by:closeBy,
   mode:'test',
   entitlementGranted:false,
  },
 };
}
sandbox.post('/qr',async(req,res)=>{
 const parsed=z.object({
  id:z.string().uuid(),
  plan:z.string().uuid(),
  expiresInSeconds:z.number().int().min(120).max(3600).optional(),
 }).strict().safeParse(req.body);
 if(!parsed.success)return void res.sendStatus(400);
 const db=getSupabaseAdminClient();
 if(!db)return void res.sendStatus(503);
 try{
  const out=await createTestQrForOrder(db,req.user!.id,parsed.data.plan,parsed.data.id,parsed.data.expiresInSeconds??900);
  res.status(out.status).json(out.body);
 }catch{
  res.status(502).json({
   code:'QR_PROVIDER_ERROR',
   fallbackAvailable:true,
   error:'Razorpay QR creation failed on the provider side. Use standard Razorpay Checkout fallback or enable UPI QR in your Razorpay Dashboard.',
  });
 }
});
sandbox.get('/qr/:id',async(req,res)=>{
 if(!z.string().uuid().safeParse(req.params.id).success)return void res.sendStatus(400);
 const db=getSupabaseAdminClient();
 if(!db)return void res.sendStatus(503);
 const {data:ord}=await db.from('mv_test_orders').select('id,user_id,plan_id,amount,provider_id,payment_id,verified_at').eq('id',req.params.id).eq('user_id',req.user!.id).maybeSingle();
 if(!ord?.provider_id?.startsWith('qr_'))return void res.sendStatus(404);
 try{
  const qr=await api('payments/qr_codes/'+ord.provider_id);
  const closeBy=typeof qr.close_by==='number'?qr.close_by:null;
  const expired=Boolean(closeBy&&closeBy<=Math.floor(Date.now()/1000)&&!ord.verified_at);
  const status=ord.verified_at?'paid':expired?'expired':String(qr.status||'active');
  res.json({
   id:ord.id,
   qrId:ord.provider_id,
   imageUrl:typeof qr.image_url==='string'?qr.image_url:null,
   amount:ord.amount,
   currency:'INR',
   status,
   closeBy,
   paymentId:ord.payment_id??null,
   verifiedAt:ord.verified_at??null,
   mode:'test',
   entitlementGranted:false,
  });
 }catch{
  res.status(502).json({error:'Could not fetch QR payment status.'});
 }
});
sandbox.post('/qr/:id/regenerate',async(req,res)=>{
 if(!z.string().uuid().safeParse(req.params.id).success)return void res.sendStatus(400);
 const parsed=z.object({expiresInSeconds:z.number().int().min(120).max(3600).optional()}).strict().safeParse(req.body??{});
 if(!parsed.success)return void res.sendStatus(400);
 const db=getSupabaseAdminClient();
 if(!db)return void res.sendStatus(503);
 const {data:old}=await db.from('mv_test_orders').select('id,plan_id,provider_id,verified_at').eq('id',req.params.id).eq('user_id',req.user!.id).maybeSingle();
 if(!old)return void res.sendStatus(404);
 if(old.verified_at)return void res.status(409).json({error:'Order already paid; cannot regenerate QR.'});
 if(old.provider_id?.startsWith('qr_')){
  await api('payments/qr_codes/'+old.provider_id+'/close',{}).catch(()=>null);
 }
 try{
  const newId=randomUUID();
  const out=await createTestQrForOrder(db,req.user!.id,old.plan_id,newId,parsed.data.expiresInSeconds??900);
  res.status(out.status).json(out.body);
 }catch{
  res.status(502).json({
   code:'QR_PROVIDER_ERROR',
   fallbackAvailable:true,
   error:'Could not regenerate Razorpay QR code. Use standard Razorpay Checkout fallback.',
  });
 }
});
sandbox.get('/history',requireAdmin,async(req,res)=>{
 if(!isFinanceAdmin(req.user!))return void res.sendStatus(403);
 const db=getSupabaseAdminClient();
 if(!db)return void res.sendStatus(503);
 const [orders,events]=await Promise.all([
  db.from('mv_test_orders').select('id,user_id,plan_id,amount,provider_id,payment_id,verified_at,created_at').order('created_at',{ascending:false}).limit(25),
  db.from('mv_test_events').select('id,kind,payment_id,order_id,received_at').order('received_at',{ascending:false}).limit(25),
 ]);
 if(orders.error||events.error)return void res.status(503).json({error:'Could not load payment history.'});
 res.json({
  mode:'test',
  monetizationEnabled:false,
  entitlementsFromTest:false,
  orders:orders.data,
  events:events.data,
 });
});
