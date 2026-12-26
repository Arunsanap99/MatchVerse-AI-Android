import {scope} from './operations.js';
import {createHmac,timingSafeEqual,createHash} from 'node:crypto';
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
   payment:z.object({entity:z.object({id:z.string().max(80),order_id:z.string().max(80).nullable().optional()})}).optional(),
   order:z.object({entity:z.object({id:z.string().max(80)})}).optional(),
  }).passthrough().optional(),
 }).safeParse(event);
 if(!result.success)return void res.sendStatus(400);
 const p=result.data.payload?.payment?.entity;
 const o=result.data.payload?.order?.entity;
 const id=createHash('sha256').update(req.body).digest('hex');
 const db=getSupabaseAdminClient();
 if(!db)return void res.sendStatus(503);
 const stored=await db.from('mv_test_events').upsert({id,kind:result.data.event,payment_id:p?.id??null,order_id:p?.order_id??o?.id??null},{onConflict:'id',ignoreDuplicates:true});
 res.sendStatus(!stored.error?200:503)
});
async function api(path:string,body?:object){
 const key=process.env.RAZORPAY_KEY_ID,secret=process.env.RAZORPAY_KEY_SECRET;
 if(!razorpayTestMode()||!key||!secret)throw Error('Test mode unavailable');
 const r=await fetch('https://api.razorpay.com/v1/'+path,{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Basic '+Buffer.from(key+':'+secret).toString('base64'),'Content-Type':'application/json'}});
 if(!r.ok)throw Error('Provider unavailable');
 return r.json() as Promise<Record<string,unknown>>
}
export const sandbox=Router();
sandbox.use(createAuthMiddleware(),requireAdmin,(req,res,next)=>{
 if(!['super_admin','finance_manager'].includes(scope(req.user!.id)))return void res.sendStatus(403);
 if(!razorpayTestMode())return void res.sendStatus(503);
 next()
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
