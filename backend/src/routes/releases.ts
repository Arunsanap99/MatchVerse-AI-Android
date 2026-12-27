import {Router} from 'express';
import {z} from 'zod';
import {getSupabaseAdminClient} from '../lib/supabase.js';
export const releases=Router();
const email=z.string().max(254).email().regex(/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i);
export const release=z.object({code:z.number().int().positive().max(2100000000),minimum:z.number().int().positive(),notes:z.string().trim().min(1).max(2000),version:z.string().trim().min(1).max(50),url:z.string().url().max(2048).refine(v=>{try{const u=new URL(v);return u.protocol==='https:'&&!u.password&&!u.username&&!u.hash}catch{return false}}),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().refine(v=>v.minimum<=v.code);
export async function insertDraftRelease(body:unknown){
 const parsed=release.safeParse(body);
 if(!parsed.success)return {status:400 as const,data:null};
 const r=await getSupabaseAdminClient()?.from('mv_releases').insert({...parsed.data,enabled:false}).select().single();
 if(!r?.data)return {status:(r?.error?.code==='23505'?409:503) as 409|503,data:null};
 return {status:201 as const,data:r.data};
}
releases.get('/',async(_,res)=>{
 const db=getSupabaseAdminClient();
 if(!db)return void res.sendStatus(503);
 const [config,list]=await Promise.all([db.from('mv_public_config').select('support_email').single(),db.from('mv_releases').select('*').order('code',{ascending:false}).limit(50)]);
 if(config.error||list.error)return void res.status(503).json({error:'Release configuration unavailable. Check migration 0012.'});
 res.json({email:config.data.support_email,items:list.data})
});
releases.put('/support',async(req,res)=>{
 const parsed=email.safeParse(req.body?.email);
 if(!parsed.success)return void res.sendStatus(400);
 const r=await getSupabaseAdminClient()?.from('mv_public_config').update({support_email:parsed.data}).eq('id',1).select().single();
 if(!r?.data)return void res.sendStatus(503);
 res.json(r.data)
});
releases.post('/',async(req,res)=>{
 const out=await insertDraftRelease(req.body);
 if(!out.data)return void res.sendStatus(out.status);
 res.status(201).json(out.data);
});
const releasePatch=z.object({
 enabled:z.boolean().optional(),
 minimum:z.number().int().positive().optional(),
 notes:z.string().trim().min(1).max(2000).optional(),
}).strict();
releases.patch('/:code',async(req,res)=>{
 const code=z.coerce.number().int().positive().max(2100000000).safeParse(req.params.code);
 const parsed=releasePatch.safeParse(req.body);
 if(!code.success||!parsed.success||Object.keys(parsed.data).length===0)return void res.sendStatus(400);
 const db=getSupabaseAdminClient();
 if(!db)return void res.sendStatus(503);
 if(parsed.data.minimum!==undefined&&parsed.data.minimum>code.data)return void res.status(400).json({error:'minimum cannot exceed code'});
 const r=await db.from('mv_releases').update(parsed.data).eq('code',code.data).select().maybeSingle();
 if(r.error)return void res.sendStatus(503);
 if(!r.data)return void res.sendStatus(404);
 res.json(r.data)
});
