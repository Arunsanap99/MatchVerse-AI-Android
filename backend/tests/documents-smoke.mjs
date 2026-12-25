import { chromium } from 'playwright';
import JSZip from 'jszip';
import assert from 'node:assert/strict';
import {extractTextFromResumeBuffer} from '../dist/services/matching/resumeParser.js';
import {extractResumeProfileFromText,scoreJobMatch} from '../dist/services/matching/matchingEngine.js';
const sample='Python Docker SQL. 2 years of professional experience';
const zip=new JSZip();
zip.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>'+sample+'</w:t></w:r></w:p></w:body></w:document>');
async function check(ext,buffer){
 const text=await extractTextFromResumeBuffer(buffer,'','fixture.'+ext);
 const profile=extractResumeProfileFromText(text);
 assert.equal(profile.experienceYears,2);
 assert.ok(profile.skills.includes('python'));
 console.log('PASS',ext);
}
await check('docx',await zip.generateAsync({type:'nodebuffer'}));
const browser=await chromium.launch({chromiumSandbox:true});
try{
 const page=await browser.newPage();
 await page.setContent('<p>'+sample+'</p>');
 await check('pdf',await page.pdf());
}finally{await browser.close()}
const candidate={skills:['python','sql'],experienceYears:2,targetRoles:['backend developer'],preferredLocations:['Pune'],remoteOnly:false};
const job={id:'fixture',title:'Backend developer',companyName:'Example',skills:[],remote:true,location:'Pune',descriptionText:sample};
const start=performance.now();
for(let i=0;i<1000;i++)assert.ok(scoreJobMatch(candidate,job).matchedSkills.includes('python'));
console.log('PASS 1000 local scoring iterations',Math.round(performance.now()-start),'ms');
