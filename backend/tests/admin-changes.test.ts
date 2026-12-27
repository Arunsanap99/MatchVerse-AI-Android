import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {adminChanges} from '../src/services/adminChanges.js';

test('owner change waiter wakes two views and returns no record data', async()=>{
 const app=express(), changes=adminChanges();
 let ready=0;
 app.get('/changes',(req,res)=>{
   changes.wait(req.query.since,res);
   if(req.query.since && ++ready===2) changes.notify();
 });
 const server=app.listen(0,'127.0.0.1');
 await once(server,'listening');
 try{
  const addr=server.address();
  if(!addr||typeof addr==='string')throw Error('missing server');
  const read=async(since='')=>(await fetch('http://127.0.0.1:'+addr.port+'/changes?since='+since,{signal:AbortSignal.timeout(4000)})).json();
  const original=await read();
  const [first,second]=await Promise.all([read(original.revision),read(original.revision)]);
  assert.notEqual(first.revision,original.revision);
  assert.deepEqual(first,second);
  assert.deepEqual(Object.keys(first),['revision']);
  assert.deepEqual(await read(original.revision),first);
 }finally{server.close()}
});
