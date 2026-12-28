import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseCanadaAtom} from '../src/services/ingestion/adapters/zeroKey.js';
import {parseJazzBoard} from '../src/services/ingestion/adapters/ats.js';
import {boardFor,isApprovedPublicFeedUrl} from '../src/services/ingestion/urlVerifier.js';
import {classify} from '../src/services/ingestion/evidence.js';
import {MASTER_SOURCE_CATALOG} from '../src/services/ingestion/sourceCatalog.js';
import {dueForScan} from '../src/services/ingestion/control.js';

test('source status requires recent completed non-empty evidence for the same provider',()=>{
 const source=MASTER_SOURCE_CATALOG.find(x=>x.id==='jazzhr')!;
 const run={source_id:'jazzhr',status:'completed',finished_at:new Date().toISOString(),jobs_fetched:7,jobs_inserted:0,jobs_updated:0,error_count:0};
 assert.equal(classify(source,new Set(),run),'operational');
 for(const patch of [{status:'failed'},{error_count:1},{source_id:'ashby'},{jobs_fetched:0},{meta:{invalidRows:7}},{finished_at:'2000-01-01'}]){
  assert.equal(classify(source,new Set(),{...run,...patch}),'temporarily unavailable');
 }
 assert.equal(classify(MASTER_SOURCE_CATALOG.find(x=>x.id==='linkedin')!,new Set(['linkedin'])),'authorization required');
 assert.equal(classify(MASTER_SOURCE_CATALOG.find(x=>x.id==='hiredoor')!,new Set(['hiredoor'])),'temporarily unavailable');
});
test('schedule applies minimum interval to subsequent scheduled runs only',()=>{
 const row={config:{intervalMinutes:60},last_scan_at:new Date(0).toISOString()};
 assert.equal(dueForScan(row,3599999),false);
 assert.equal(dueForScan(row,3600000),true);
 assert.equal(dueForScan({}),true);
});
test('JazzHR requires matching tenant, path and company',()=>{
 const url='https://h2oai.applytojob.com/apply/8EzSCyZJDw/Software-Engineer';
 const html='<li class="list-group-item"><a href="'+url+'">Software Engineer</a><i class="fa fa-map-marker"></i>Austin, TX</li>';
 const row=parseJazzBoard(html,'h2oai','H2O.ai')[0];
 assert.equal(row.location,'Austin, TX');
 assert.ok(boardFor('jazzhr','H2O.ai',url));
 assert.equal(boardFor('jazzhr','ProcDNA',url),undefined);
 assert.throws(()=>parseJazzBoard(html,'procdna','ProcDNA'));
 assert.ok(boardFor('bamboohr','Kiln','https://kiln.bamboohr.com/careers/351'));
 assert.equal(boardFor('bamboohr','Kiln','https://kiln.bamboohr.com/careers/351?redirect=1'),undefined);
});
test('Job Bank requires an official posting and a named employer',()=>{
 const url='https://www.jobbank.gc.ca/jobsearch/jobposting/50994417';
 const xml='<entry><title><![CDATA[delivery truck driver]]></title><link href="'+url+'"/><summary><strong>Employer:</strong> Sohi logistics<br /></summary></entry>';
 assert.equal(parseCanadaAtom(xml)[0].applyUrl,url);
 assert.throws(()=>parseCanadaAtom(xml.replace('Employer:','Location:')));
 assert.equal(isApprovedPublicFeedUrl('jobbank_canada',url+'/other'),false);
 assert.equal(isApprovedPublicFeedUrl('jobbank_canada',url),true);
});

test('community links reject arbitrary hosts, home pages and redirects',()=>{
  for(const url of ['https://docs.google.com/forms/example','https://spendai.com/','https://spendai.com/jobs/test?redirect=https://example.com','https://spendai.com.invalid/jobs/test'])assert.equal(isApprovedPublicFeedUrl('hackernews',url),false);
});

import {refreshInBatches} from '../src/services/ingestion/runner.js';
test('refresh retries split only rolled back database batches and count each row once',async()=>{
  const saved:string[]=[];
  const result=await refreshInBatches(['a','b','c'],async ids=>{
    if(ids.length>2)return {error:{code:'57014',message:'timeout'},count:0};
    saved.push(...ids);
    return {error:null,count:ids.length};
  });
  assert.deepEqual(saved,['a','b','c']);
  assert.deepEqual(result,{updated:3,errors:[]});
  let calls=0;
  const failed=await refreshInBatches(['a','b'],async()=>{calls++;return {error:{code:'other',message:'unknown outcome'},count:0}});
  assert.equal(calls,1);
  assert.equal(failed.errors.length,1);
  let singleAttempts=0;
  const single=await refreshInBatches(['solo'],async ids=>{
    singleAttempts++;
    if(singleAttempts<3)return {error:{code:'57014',message:'timeout'},count:0};
    return {error:null,count:ids.length};
  });
  assert.equal(singleAttempts,3);
  assert.deepEqual(single,{updated:1,errors:[]});
});
