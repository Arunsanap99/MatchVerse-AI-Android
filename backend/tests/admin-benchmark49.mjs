import {createApp} from '../dist/app.js';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
const a=randomUUID(),b=randomUUID();
process.env.MV_OWNER_ID=a;
const app=createApp({tokenVerifier:async k=>[a,b].includes(k)?{id:k,email:null,role:k===a?'admin':'candidate',fullName:null}:null});
const server=app.listen(0,'127.0.0.1');
await new Promise(r=>server.once('listening',r));
try {
 const get=async(path,key=a)=>{
   const start=performance.now();
   const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/v1/admin/'+path,{headers:key?{authorization:'Bearer '+key}:{}});
   await r.arrayBuffer();
   console.log(path,r.status,r.headers.get('x-cache'),Math.round(performance.now()-start)+'ms');
   return r.status;
 };
 assert.equal(await get('overview',''),401);
 assert.equal(await get('overview',b),403);
 assert.equal(await get('configuration',''),401);
 assert.equal(await get('configuration',b),403);
 assert.equal(await get('configuration'),200);
 assert.equal(await get('configuration/changes',b),403);
 assert.equal(await get('configuration/changes'),200);
 for(const path of ['overview','overview','overview','sources','catalog','scans/control','billing'])assert.equal(await get(path),200);
}finally{server.close()}
