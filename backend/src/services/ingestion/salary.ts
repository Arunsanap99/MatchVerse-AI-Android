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
  return {salary_text:job.salaryText};
}
