import fs from 'node:fs';
import path from 'node:path';
// Recorded observations from the 27 December 2026 run. Refresh with new test evidence before reuse.
const notes={
  detail: "Opened a current listing and checked the pay field.",
  review: "Checked field labels and empty values. Company save intercepted.",
  "home": "Group search, shortcuts and failed-source navigation checked.",
  "overview": "Read totals and opened registered users from the metric card.",
  "reports": "Verified numeric counts for 1, 7, 30 and 90 days. CSV sharing not tested.",
  "health": "Read service status. SMTP response simulated. Delivery not verified.",
  "jobs": "Checked details, search, Published and Pay listed. Draft cancelled.",
  "sources": "Checked live source counts, status filters and interval review.",
  "live": "Read worker status and checked terminal controls. Scan writes simulated.",
  "automation": "Reviewed time and interval edits. Schedule update simulated.",
  "users": "Reviewed complimentary access. Suspend and restore simulated.",
  "roles": "Checked permission search. Server policy remains authoritative.",
  "tickets": "Reviewed reply form without contacting a user.",
  "ai": "Reviewed threshold and article forms. Toggle simulated.",
  "notifications": "Reviewed announcement form. No message sent.",
  "content": "Simulated company update.",
  "promotions": "Reviewed banner. Free offer lifecycle verified with two isolated browser pages.",
  "updates": "Reviewed draft. No APK published.",
  "payments": "Simulated access denial and retry. No transaction created.",
  "subscriptions": "Draft, publish, pause and resume tested with local in-memory data.",
  "coupons": "Reviewed coupon form. No production redemption.",
  "security": "Opened access status and triggered refresh. API authorization checked separately.",
  "audit": "Switched success and failure filters. Opened event details.",
  "settings": "Reviewed feature controls. Simulated two events and verified one refresh.",
  "pay": "First page contained 50 records with salary text."
};
const root=path.resolve('../artifacts');
const rows=Array.from(fs.readFileSync('../MatchVerse/src/lib/adminNative.ts','utf8').split('export const sections = [')[1].split('] as const')[0].matchAll(/\['([^']+)', '([^']+)', '[^']+', '([^']+)'\]/g),m=>[m[1],m[2],m[3]]);
if(rows.length!==21)throw Error('Section count');
const entries=[['home','Dashboard','Start','admin49-home'],...rows,['detail','Job details','Recruitment','admin-job-detail'],['review','Review changes','Content','admin-confirm'],['pay','Pay listed','Recruitment','admin-clean-pay']];
const cards=entries.map(([key,title,group,file])=>{
 const name=(file||'admin-section-'+key)+'.png';
 const source=fs.readFileSync(path.join(root,name));
 return '<figure><figcaption><small>'+group+'</small><strong>'+title+'</strong><div style="margin-top:6px;line-height:1.45;font-size:13px;color:#455e76">'+notes[key]+'</div></figcaption><button aria-label="Open '+title+'"><img src="data:image/png;base64,'+source.toString('base64')+'" alt="'+title+'"></button></figure>';
});
fs.writeFileSync(path.join(root,'MatchVerse-Admin-preview.html'),`<!doctype html><html lang="en"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MatchVerse Admin previews</title><style>
*{box-sizing:border-box}body{background:#f3f7fd;color:#103764;font:15px system-ui;margin:0 auto;max-width:1500px;padding:24px}header{display:flex;align-items:center;justify-content:space-between;gap:20px;flex-wrap:wrap}h1{margin:0;font-size:24px}p{color:#445f77}input{border:1px solid #cfdeee;border-radius:14px;padding:14px;width:min(100%,340px)}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:18px}figure{border-radius:20px;background:white;overflow:hidden;margin:0;border:1px solid #dae8f6}figcaption{padding:14px 18px}small{display:block;color:#08776c;margin-bottom:5px}button{background:white;padding:0;border:0;cursor:zoom-in;width:100%}img{display:block;width:100%}dialog{padding:0;border:0;border-radius:18px}dialog img{max-height:90vh;width:auto;max-width:94vw;cursor:zoom-out}dialog::backdrop{background:#092444cf}</style>
<header><h1>MatchVerse Admin</h1><input type=search aria-label="Filter previews" placeholder="Find a section"></header><p>27 December 2026 review / 21 sections, dashboard, salary filter and dialogs / Local mobile web previews / Private account data / Click to enlarge</p><main>${cards.join('')}</main><dialog aria-label="Enlarged screenshot"><img alt=""></dialog><script>
const d=document.querySelector('dialog');document.querySelector('input').oninput=e=>document.querySelectorAll('figure').forEach(f=>f.hidden=!f.textContent.toLowerCase().includes(e.target.value.toLowerCase()));document.querySelectorAll('button').forEach(b=>b.onclick=()=>{d.firstChild.src=b.firstChild.src;d.firstChild.alt=b.firstChild.alt;d.showModal()});d.onclick=()=>d.close()
</script></html>`);
