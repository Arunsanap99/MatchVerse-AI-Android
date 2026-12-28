import { Text } from './Typography';

export function formatSalary(value?: string | null) {
  const raw = value?.trim();
  if (!raw) return '';
  const pattern = /^(INR|CAD|USD|EUR|GBP|AUD|PEN|\u20b9|\$|\u20ac|\u00a3)\s*([\d,]+(?:\.\d+)?)(?:\s*[-\u2013\u2014]\s*(INR|CAD|USD|EUR|GBP|AUD|PEN|\u20b9|\$|\u20ac|\u00a3)?\s*([\d,]+(?:\.\d+)?))?(?:\s*(?:\/|per\s+)?\s*(year|annum|yr|hour|hr|month|week|day)(?:ly)?)?$/i;
  const match = pattern.exec(raw);
  if (!match) return raw;
  const [, code, low, secondCode, high, period] = match;
  const symbols: Record<string,string> = { INR:'\u20b9', CAD:'CA$', USD:'US$', AUD:'A$', EUR:'\u20ac', GBP:'\u00a3', PEN:'PEN ' };
  const symbol = symbols[code.toUpperCase()] ?? code;
  if (secondCode && (symbols[secondCode.toUpperCase()] ?? secondCode) !== symbol) return raw;
  const formatter = new Intl.NumberFormat(symbol === '\u20b9' ? 'en-IN' : 'en-US', {maximumFractionDigits: 2});
  const amount = (n: string) => symbol + formatter.format(Number(n.replace(/,/g, '')));
  const range = high && amount(high) !== amount(low) ? ' \u2013 ' + amount(high) : '';
  const units: Record<string,string> = { yr:'year', annum:'year', hr:'hour' };
  return amount(low) + range + (period ? ' / ' + (units[period.toLowerCase()] ?? period.toLowerCase()) : '');
}

export function SalaryLabel({value}:{value?:string|null}) {
  const salary = formatSalary(value);
  if (!salary) return null;
  return <Text style={{color:'#007A75',fontSize:13,fontWeight:'700',lineHeight:18,fontVariant:['tabular-nums']}}>{salary}</Text>;
}
