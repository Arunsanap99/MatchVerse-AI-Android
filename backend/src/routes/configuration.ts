import { Router, type RequestHandler } from 'express';
import {z} from 'zod';
import {getSupabaseAdminClient} from '../lib/supabase.js';
import {scope} from './operations.js';

const features=['matching','matchy','resume','tracker','maintenance'] as const;
const short=z.string().trim().min(1).max(100);
const amount=z.number().int().min(0).max(100000000);
const slug=z.string().regex(/^[a-z0-9_-]{1,64}$/);
const plan=z.object({name:short,description:z.string().max(600),badge:z.string().max(32),
  benefits:z.string().max(800),cadence:z.enum(['monthly','yearly','promotional']),
  price:amount,original:amount,trialDays:z.number().int().min(0).max(365),
  priority:z.number().int().min(0).max(999)}).strict().refine(v=>!v.original||v.original>=v.price);
const coupon=z.object({eligibility:z.enum(['any','first']),name:short,plan:slug,discount:z.enum(['percent','fixed']),value:amount.positive(),
  minimum:amount,total:z.number().int().positive(),perUser:z.number().int().positive()}).strict()
  .refine(v=>v.perUser<=v.total&&(v.discount!=='percent'||v.value<=100));
const offer=z.object({name:short,description:z.string().max(400),badge:z.string().max(32),plan:slug,
  coupon:slug.or(z.literal('')),placement:z.enum(['home','profile','plans','matches']),priority:z.number().int().min(0).max(999)}).strict();
const feature=z.object({access:z.enum(['free','disabled']),dailyLimit:z.number().int().min(0).max(10000)}).strict();
const schemas={feature,plan,coupon,offer};
const isoDatetime = z.string().datetime({ offset: true }).transform((v) => new Date(v).toISOString());
const command=z.object({key:z.string().regex(/^(feature|plan|coupon|offer):[a-z0-9_-]{1,64}$/),
  version:z.number().int().nonnegative(),state:z.enum(['draft','published','paused','archived']),
  audience:z.enum(['public','test','selected']),targets:z.array(z.string().uuid()).max(100),
  payload:z.record(z.string(),z.unknown()),starts_at:isoDatetime,ends_at:isoDatetime.nullable()}).strict();
export function validateConfig(input:unknown){
  const row=command.parse(input);
  const [kind,key]=row.key.split(':') as [keyof typeof schemas,string];
  if(kind==='feature'&&!features.some(f=>f===key))throw Error('Unsupported feature');
  if(row.audience==='public'){
    if(kind==='coupon')throw Error('Coupon previews require a test audience');
    if(kind==='plan'&&(row.payload.price!==0||row.payload.trialDays!==0||row.payload.original!==0))throw Error('Public plans must be free');
    if(kind==='offer'&&(row.payload.plan!=='free'||row.payload.coupon!==''))throw Error('Only free offers can be public');
  }
  if(row.state==='published'&&row.ends_at&&Date.parse(row.ends_at)<=Date.now())throw Error('Cannot publish expired content');
  if(row.audience==='selected'&&!row.targets.length)throw Error('Select a recipient');
  if(row.ends_at&&Date.parse(row.ends_at)<=Date.parse(row.starts_at))throw Error('Check dates');
  if(kind==='coupon'&&!row.ends_at)throw Error('Expiry required');
  if(kind==='feature'&&key==='maintenance'&&row.payload.dailyLimit!==0)throw Error('Maintenance has no usage quota');
  return {...row,payload:schemas[kind].parse(row.payload),targets:row.audience==='selected'?row.targets:[]};
}
type Row=ReturnType<typeof validateConfig>;
export function audienceAllows(r:Pick<Row,'audience'|'targets'>,user:string){
  if(r.audience==='public')return true;
  if(r.audience==='selected')return r.targets.includes(user);
  return [process.env.RAZORPAY_REVIEWER_USER_ID,...(process.env.MV_TEST_USERS||'').split(',')].some(id=>id?.trim()===user);
}
export const configAdmin=Router();
configAdmin.use((req,res,next)=>{
  if(scope(req.user!.id)!=='super_admin')return void res.sendStatus(403);
  next();
});
configAdmin.get('/',async(_req,res)=>{
  const db=getSupabaseAdminClient()!;
  const r=await db.from('mv_config_versions').select('key,version,payload,audience,targets,state,starts_at,ends_at,created_at').order('id',{ascending:false}).limit(500);
  if(r.error)return void res.status(503).json({error:'Configuration history unavailable'});
  res.json({items:r.data});
});
configAdmin.post('/',async(req,res)=>{
  let row:Row;
  try{row=validateConfig(req.body)}catch(err){
    const msg = err instanceof z.ZodError
      ? err.issues.map((i) => `${i.path.join('.') || 'field'}: ${i.message}`).slice(0, 3).join('; ')
      : err instanceof Error ? err.message : 'Check fields, dates and permitted audience.';
    return void res.status(400).json({error: msg || 'Check fields, dates and permitted audience.'});
  }
  const db=getSupabaseAdminClient()!;
  const current=await db.from('mv_config_versions').select('version').eq('key',row.key).order('version',{ascending:false}).limit(1).maybeSingle();
  if(current.error)return void res.sendStatus(503);
  if((current.data?.version??0)!==row.version)return void res.status(409).json({error:'Refresh to see a newer version.'});
  const saved=await db.from('mv_config_versions').insert({...row,version:row.version+1,actor:req.user!.id}).select('key,version,state,created_at').single();
  if(saved.error)return void res.status(saved.error.code==='23505'?409:503).json({error:'Configuration was not saved.'});
  res.status(201).json(saved.data);
});
async function snapshot(user:string){
  const r=await getSupabaseAdminClient()!.rpc('mv_config_snapshot');
  if(r.error||!r.data)throw Error('Configuration unavailable');
  const {revision,now,next}=r.data;
  const items=(r.data.items as Row[]).filter(x=>audienceAllows(x,user)).map(({key,version,payload,ends_at,audience})=>({key,version,payload,ends_at,preview:audience!=='public'}));
  return {revision,now,next,items};
}
export const readConfig:RequestHandler=async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  try{res.json({...await snapshot(req.user!.id),testCheckout:process.env.PAYMENT_MODE==='test'&&process.env.MONETIZATION_ENABLED==='false'&&!!process.env.RAZORPAY_KEY_ID?.startsWith('rzp_test_')&&!!process.env.RAZORPAY_WEBHOOK_SECRET&&(audienceAllows({audience:'test',targets:[]},req.user!.id))})}catch{res.sendStatus(503)}
};
export const enforceConfig:RequestHandler=async(req,res,next)=>{
  const key=/^\/matchy(\/|$)/.test(req.path)?'matchy':/^\/resume\//.test(req.path)?'resume':
    req.path==='/matches'?'matching':req.path==='/applications'?'tracker':null;
  if(!key||req.method==='OPTIONS')return next();
  try{
    const user=req.user!.id;
    const data=await snapshot(user);
    const rule=(name:string)=>data.items.find(r=>r.key==='feature:'+name)?.payload as z.infer<typeof feature>|undefined;
    const item=rule(key);
    if(rule('maintenance')?.access==='disabled'||item?.access==='disabled')return void res.status(403).json({error:'This feature is temporarily unavailable.'});
    if(item?.dailyLimit&&(key==='matching'||req.method==='POST'||req.method==='PUT')){
      const {data:ok,error}=await getSupabaseAdminClient()!.rpc('mv_consume',{p_account:user,p_feature:key,p_limit:item.dailyLimit});
      if(error)throw error;
      if(!ok)return void res.status(429).json({error:'Daily usage limit reached.'});
    }
    next();
  }catch{res.status(503).json({error:'Unable to check feature access. Please retry.'})}
};
