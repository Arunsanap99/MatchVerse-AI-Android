import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {assertDocument,assertResume} from '../dist/services/matching/resumeValidation.js';
import {extractTextFromResumeBuffer as extract} from '../dist/services/matching/resumeParser.js';
const valid='Resume Education B.Tech Computer Science Skills Python SQL Projects Built a web portal for students';
function pdf(text){
 const stream='BT /F1 9 Tf 20 700 Td ('+text+') Tj ET';
 const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 800 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream'];
 let out='%PDF-1.4\n',xref='xref\n0 6\n0000000000 65535 f \n';
 objs.forEach((v,i)=>{xref+=String(out.length).padStart(10,'0')+' 00000 n \n';out+=(i+1)+' 0 obj\n'+v+'\nendobj\n'});
 return Buffer.from(out+xref+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+out.length+'\n%%EOF');
}
async function docx(text){
 const zip=new JSZip();
 zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>'+text+'</w:t></w:r></w:p></w:body></w:document>');
 return zip.generateAsync({type:'nodebuffer'});
}
for (const [ext,fn] of [['pdf',pdf],['docx',docx]]){
 for(const prefix of ['','Tax Invoice ','Marks Sheet ','Certificate of Completion ','Table of Contents ']){
 const buf=await fn(prefix+valid),file='example.'+ext;
 assertDocument(buf,file);
 const text=await extract(buf,'',file);
 assert.ok(text.includes('Python'));
 if(prefix)assert.throws(()=>assertResume(text),/does not appear/);else assertResume(text);
 }
 console.log('PASS',ext,'fresher + 4 non-resumes');
}
for(const txt of ['','abcd','%PDF-invalid','%PDF-1.4 /Encrypt 2 0 R %%EOF'])assert.throws(()=>assertDocument(Buffer.from(txt),'invalid.pdf'));
assert.throws(()=>assertResume('Random notes about a conference and summer vacation at the beach, with several pages.'));
console.log('PASS empty, disguised, corrupt, encryption marker and unrelated content');
