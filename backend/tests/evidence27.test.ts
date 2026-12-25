import {test} from 'node:test';
import assert from 'node:assert/strict';
import {employmentYears,analyzeResume} from '../src/services/matching/evidence.js';
import {eligible,semantic,scoreJobMatch} from '../src/services/matching/matchingEngine.js';
test('work dates merge overlap and ignore academic dates and future dates',()=>{
 const now=new Date('2026-01-01');
 assert.equal(employmentYears('EDUCATION\nJune 2015 - July 2019\nWork Experience\n01/2020 to 01/2023\nMarch 2021 - March 2024\nSkills\nJune 2015 - July 2019',now),4);
 assert.equal(employmentYears('Data analyst Jan 2024 - Present',now),2);
 assert.equal(employmentYears('Analyst Jan 2023 - Jan 2030',now),0);
});
test('punctuation, multilingual width, aliases and word boundaries',()=>{
 const p=analyzeResume('C++ C# JavaScript React.js Node.js K8s SQL Salesforce');
 for(const word of ['c++','c#','javascript','react','nodejs','kubernetes','sql','salesforce'])assert.ok(p.skills.includes(word));
 assert(!p.skills.includes('java'));assert(!analyzeResume('Pythonic go home').skills.includes('python'));
 assert.equal(semantic('Node JS'),'nodejs');
});
test('hard exclusions and preferred requirements',()=>{
 assert.equal(eligible(0,false,false,'','Senior engineer'),false);
 assert.equal(eligible(0,true,false,'','Intern'),false);
 assert.equal(eligible(0,false,false,'Minimum 3 years experience'),false);
 assert.equal(eligible(0,false,false,'Bachelor degree required'),false);
 assert.equal(eligible(0,false,false,'2 years experience preferred'),true);
});
test('related technologies do not grant unearned skills',()=>{
 const m=scoreJobMatch({skills:['javascript'],preferredLocations:[],targetRoles:[],remoteOnly:false,experienceYears:0},{id:'test',title:'Developer',skills:['java'],companyName:'',location:null,remote:false});
 assert.deepEqual(m.missingSkills,['java']);assert.deepEqual(m.matchedSkills,[]);
});