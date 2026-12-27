import test from 'node:test';
import assert from 'node:assert/strict';
import {validateConfig,audienceAllows} from '../src/routes/configuration.js';
import {scanOutcome} from '../src/services/ingestion/control.js';

test('29 completed sources with link timeouts retain warning count',()=>{
  const state={stop_requested:false,completed:29,total:29,pending:[],failed:[]};
  assert.deepEqual(scanOutcome(state,2),{phase:'completed',verification_warnings:2});
  assert.equal(scanOutcome({...state,completed:28}).phase,'partial');
  assert.equal(scanOutcome({...state,stop_requested:true}).phase,'stopped');
});
test('coupon targeting, usage and discount boundaries',()=>{
  const account='ed43221a-1393-46c6-932f-6f370eaaba48';
  const row={key:'coupon:trial',version:0,state:'draft',audience:'selected',targets:[account],
    starts_at:'2026-12-01T00:00:00.000Z',ends_at:'2027-01-01T00:00:00.000Z',
    payload:{eligibility:'first',name:'Trial',plan:'monthly',discount:'percent',value:20,minimum:500,total:2,perUser:1}};
  const valid=validateConfig(row);
  assert.equal(audienceAllows(valid,account),true);
  assert.equal(audienceAllows(valid,'someone-else'),false);
  for(const patch of [{targets:[]},{audience:'public'},{ends_at:null},{ends_at:row.starts_at},
    {payload:{...row.payload,value:101}},{payload:{...row.payload,perUser:3}},
    {payload:{...row.payload,live:true}},{key:'feature:payments'}]){
    assert.throws(()=>validateConfig({...row,...patch}));
  }
});

test('public catalog permits only free offers and plans',()=>{
 const row={key:'offer:home',version:0,state:'published',audience:'public',targets:[],
 starts_at:'2026-01-01T00:00:00.000Z',ends_at:null,
 payload:{name:'Home',badge:'',description:'',placement:'home',priority:1,plan:'free',coupon:''}};
 assert.equal(validateConfig(row).audience,'public');
 for(const patch of [{coupon:'vip'},{plan:'paid'}])assert.throws(()=>validateConfig({...row,payload:{...row.payload,...patch}}));
 const plan={name:'Free',badge:'',description:'',benefits:'',cadence:'monthly',price:0,original:0,trialDays:0,priority:1};
 assert.equal(validateConfig({...row,key:'plan:basic',payload:plan}).audience,'public');
 assert.throws(()=>validateConfig({...row,key:'plan:paid',payload:{...plan,price:199}}));
 assert.throws(()=>validateConfig({...row,ends_at:'2026-01-02T00:00:00.000Z'}));
});
