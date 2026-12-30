// Only explicit India annual ranges. Never infer pay from loan amounts or foreign pay bands.
export function indiaAnnualPay(description?: string | null) {
  const plain = description?.replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/<[^>]+>/g, ' ').replace(/&(?:nbsp|#160);/gi, ' ')
    .replace(/&(?:mdash|ndash|#8211|#8212);/gi, '-').replace(/\s+/g, ' ') ?? '';
  const matches = [...plain.matchAll(/\bIndia Annual Pay Range\s*:?\s*(?:\u20b9|INR)\s*([0-9,]+)\s*[-\u2013\u2014]\s*(?:\u20b9|INR)\s*([0-9,]+)(?![\d,.])(?:\s+INR)?/gi)];
  if (matches.length !== 1) return null;
  const amounts = matches[0].slice(1);
  if (!amounts.every(n => /^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})$/.test(n))) return null;
  const [min,max] = amounts.map(n=>Number(n.replaceAll(',', '')));
  if (!(min>0 && max>=min && Number.isSafeInteger(max))) return null;
  return {min,max,text:'\u20b9'+min.toLocaleString('en-IN')+' \u2013 \u20b9'+max.toLocaleString('en-IN')+' / year'};
}

export function payColumns(job:{salaryText:string|null;descriptionText:string|null}) {
  const range=indiaAnnualPay(job.descriptionText);
  if(range && (!job.salaryText || job.salaryText===range.text))
    return {salary_text:range.text,salary_min:range.min,salary_max:range.max,salary_currency:'INR'};
  return {salary_text:job.salaryText?.trim() || advertisedPay(job.descriptionText)};
}

// Use only explicitly advertised pay. Keep the provider's currency and interval.
export function atsSalary(row:Record<string,unknown>):string|null {
  const ashby=(row.compensation as {scrapeableCompensationSalarySummary?:unknown}|null)?.scrapeableCompensationSalarySummary;
  if(typeof ashby==='string' && /\d/.test(ashby) && ashby.length<=180) return ashby.trim();
  const range=row.salaryRange as Record<string,unknown>|undefined;
  if(!range || typeof range.currency!=='string'|| !/^[A-Z]{3}$/.test(range.currency))return null;
  const {min,max,currency,interval}=range;
  const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0;
  if((!valid(min)&&!valid(max))||(valid(min)&&valid(max)&&min>max))return null;
  const fmt=(n:number)=>n.toLocaleString(currency==='INR'?'en-IN':'en-US');
  const amount=valid(min)&&valid(max)?fmt(min)+(max===min?'':' - '+fmt(max)):
    valid(min)?'from '+fmt(min):'up to '+fmt(max as number);
  const unit=typeof interval==='string'&&/^(?:per[- ]?)?(hour|day|week|month|year)s?$/i.test(interval)?' / '+interval.toLowerCase().replace(/^per[- ]?/,'').replace(/s$/,''):'';
  return currency+' '+amount+unit;
}

export function advertisedPay(description?:string|null):string|null {
  if(!description)return null;
  const text=description.replace(/&lt;/gi,'<').replace(/&gt;/gi,'>').replace(/<[^>]*>/g,' ')
    .replace(/&(?:nbsp|#160);/gi,' ').replace(/&(?:ndash|mdash);/gi,'-').replace(/\s+/g,' ');
  const pattern=/\b(salary|stipend|ctc|base pay|salary range|pay range)\s*[:=-]\s*((?:(?:INR|Rs\.?|\u20b9)\s*)?\d[\d,]*(?:\.\d+)?\s*(?:L|Lac|Lacs|Lakhs?)?(?:\s*(?:-|to|\u2013|\u2014)\s*(?:(?:INR|Rs\.?|\u20b9)\s*)?\d[\d,]*(?:\.\d+)?\s*(?:L|Lac|Lacs|Lakhs?)?)?\s*(?:LPA|lakhs? per annum|(?:\/|per)\s*(?:month|annum|year|hour|day|week))|(?:INR|Rs\.?|\u20b9)\s*\d[\d,]*(?:\.\d+)?\s*(?:L|Lac|Lacs|Lakhs?)(?:\s*(?:-|to|\u2013|\u2014)\s*(?:(?:INR|Rs\.?|\u20b9)\s*)?\d[\d,]*(?:\.\d+)?\s*(?:L|Lac|Lacs|Lakhs?)?)?)\b/gi;
  const matches=[...text.matchAll(pattern)];
  if(matches.length!==1)return null;
  const [,label,amount]=matches[0];
  if(!/^(?:INR|Rs\.?|\u20b9)|LPA|lakhs?|lac\b/i.test(amount))return null;
  const nums=(amount.match(/[\d,.]+/g)??[]).map(n=>Number(n.replaceAll(',','')));
  if(nums.some(n=>!(n>0))||nums[1]<nums[0])return null;
  return (/stipend/i.test(label)?'Stipend: ':'')+amount.trim();
}
