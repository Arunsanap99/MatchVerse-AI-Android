import assert from 'node:assert/strict'
import {createApp} from '../dist/app.js'
import {randomUUID} from 'node:crypto'
// Bind a read-only integration test to loopback and use a one-time in-memory test identity.
const token=randomUUID()
const app=createApp({tokenVerifier:async input=>input===token?{id:randomUUID(),role:'admin',email:null,fullName:null}:null})
const server=app.listen(0,'127.0.0.1')
try{
 await new Promise(resolve=>server.once('listening',resolve))
 const get=async path=>{
 const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/v1/admin/'+path,{headers:{authorization:'Bearer '+token}})
 assert.equal(response.status,200,path)
 return response.json()
 }
 const content=await get('content/');
 assert.ok(content.promos.length&&Array.isArray(content.companies)&&Array.isArray(content.history));
 console.log('PASS admin promotion, company and announcement history endpoints');
 const [catalog,sources,control,runs,events,delivery]=await Promise.all(['catalog','sources','scans/control','scans','events','delivery'].map(get))
 assert.equal(catalog.items.length,126)
 assert.equal(new Set(sources.items.map(x=>x.id)).size,126)
 assert.ok(sources.items.every(x=>Object.keys(x.config).every(k=>k==='urls')))
 const [users,jobs,overview,tickets,mail]=await Promise.all(['users','jobs','overview','support','email'].map(get))
 for(const r of [users,jobs,tickets,mail])assert.ok(Array.isArray(r.items))
 assert.equal(mail.queueAvailable,true)
 assert.ok(overview.totalJobs>0 && overview.serviceRoleConfigured)
 assert.deepEqual(catalog.items.map(x=>x.id).sort(),sources.items.map(x=>x.id).sort())
 for(const row of catalog.items){
   const src=sources.items.find(x=>x.id===row.id)
   if(row.permitsAutomatedFetch==='no'||row.integrationStatus==='restricted_or_partner')assert.equal(row.available,false,row.id)
   if(src.enabled)assert.equal(row.available,true,row.id)
 }
 console.log('PASS catalog permissions, users, jobs, overview, tickets, mail queue',mail.state)
 assert.ok(runs.runs.length)
 assert.ok(Array.isArray(events.items)&&typeof delivery.counts==='object')
 assert.equal(typeof control.enabled,'boolean')
 console.log('PASS admin read endpoints with test identity, 126 sources, configuration redaction, progress, audit and delivery')
}finally{server.close()}
