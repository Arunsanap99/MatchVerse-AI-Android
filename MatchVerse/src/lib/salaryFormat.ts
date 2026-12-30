export interface FxRatesData {
  base: 'INR';
  rates: Record<string, number>;
  provider: string;
  date: string;
  fetchedAt: string;
  expiresAt?: string;
  stale?: boolean;
}

export interface LocalizedSalary {
  display: string;
  originalFormatted: string;
  currency: string | null;
  period: string | null;
  isConverted: boolean;
  isApproximate: boolean;
  missingRate: boolean;
  rateDate: string | null;
  provider: string | null;
  stale: boolean;
}

const TOKEN_TO_CURRENCY: Record<string, string> = {
  INR: 'INR',
  RS: 'INR',
  'RS.': 'INR',
  '₹': 'INR',
  USD: 'USD',
  US$: 'USD',
  EUR: 'EUR',
  '€': 'EUR',
  GBP: 'GBP',
  '£': 'GBP',
  CAD: 'CAD',
  CA$: 'CAD',
  AUD: 'AUD',
  A$: 'AUD',
  NZD: 'NZD',
  NZ$: 'NZD',
  SGD: 'SGD',
  S$: 'SGD',
  HKD: 'HKD',
  HK$: 'HKD',
  CHF: 'CHF',
  JPY: 'JPY',
  '¥': 'JPY',
  CNY: 'CNY',
  SEK: 'SEK',
  NOK: 'NOK',
  DKK: 'DKK',
  PLN: 'PLN',
  CZK: 'CZK',
  BRL: 'BRL',
  MXN: 'MXN',
  PEN: 'PEN',
  PHP: 'PHP',
  AED: 'AED',
  SAR: 'SAR',
  MYR: 'MYR',
  IDR: 'IDR',
  THB: 'THB',
  ZAR: 'ZAR',
  KRW: 'KRW',
  ILS: 'ILS',
  TRY: 'TRY',
  QAR: 'QAR',
  KWD: 'KWD',
  BHD: 'BHD',
  OMR: 'OMR',
  VND: 'VND',
  TWD: 'TWD',
  COP: 'COP',
  CLP: 'CLP',
  ARS: 'ARS',
  EGP: 'EGP',
  PKR: 'PKR',
  BDT: 'BDT',
  LKR: 'LKR',
  NGN: 'NGN',
  KES: 'KES',
};

const CURRENCY_SYMBOLS: Record<string, string> = {
  INR: '₹',
  USD: 'US$',
  CAD: 'CA$',
  AUD: 'A$',
  NZD: 'NZ$',
  SGD: 'S$',
  HKD: 'HK$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
};

const PERIOD_UNITS: Record<string, string> = {
  yr: 'year',
  year: 'year',
  years: 'year',
  annum: 'year',
  annual: 'year',
  annually: 'year',
  p: 'year',
  pa: 'year',
  'p.a.': 'year',
  hr: 'hour',
  hour: 'hour',
  hours: 'hour',
  hourly: 'hour',
  mo: 'month',
  month: 'month',
  months: 'month',
  monthly: 'month',
  wk: 'week',
  week: 'week',
  weeks: 'week',
  weekly: 'week',
  day: 'day',
  days: 'day',
  daily: 'day',
};

const CURRENCY_TOKEN_PATTERN =
  '(?:US\\$|CA\\$|NZ\\$|HK\\$|A\\$|S\\$|Rs\\.?|INR|USD|EUR|GBP|CAD|AUD|NZD|SGD|HKD|CHF|JPY|CNY|SEK|NOK|DKK|PLN|CZK|BRL|MXN|PEN|PHP|AED|SAR|MYR|IDR|THB|ZAR|KRW|ILS|TRY|QAR|KWD|BHD|OMR|VND|TWD|COP|CLP|ARS|EGP|PKR|BDT|LKR|NGN|KES|₹|\\$|€|£|¥)';

function inferDollarCurrency(country?: string | null, location?: string | null): string {
  const ctx = `${country || ''} ${location || ''}`.toLowerCase();
  if (/\b(canada|toronto|vancouver|montreal|calgary|ottawa|waterloo)\b/.test(ctx)) return 'CAD';
  if (/\b(australia|sydney|melbourne|brisbane|perth|adelaide)\b/.test(ctx)) return 'AUD';
  if (/\bsingapore\b/.test(ctx)) return 'SGD';
  if (/\b(new zealand|auckland|wellington)\b/.test(ctx)) return 'NZD';
  if (/\bhong kong\b/.test(ctx)) return 'HKD';
  return 'USD';
}

function resolveCurrency(token: string, country?: string | null, location?: string | null): string | null {
  const trimmed = token.trim();
  if (trimmed === '$') return inferDollarCurrency(country, location);
  return TOKEN_TO_CURRENCY[trimmed.toUpperCase()] ?? TOKEN_TO_CURRENCY[trimmed] ?? null;
}

function normalizePeriod(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/^per\s+/, '').replace(/^\//, '').trim();
  return PERIOD_UNITS[cleaned] ?? null;
}

function parseAmount(raw: string, multiplier?: string): number | null {
  const cleaned = raw.replace(/,/g, '').trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return null;
  const mult = multiplier?.toLowerCase();
  if (mult === 'k') return num * 1_000;
  if (mult === 'm') return num * 1_000_000;
  return num;
}

function formatInrAmount(amount: number): string {
  const digits = amount >= 100 ? 0 : 2;
  return '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: digits }).format(amount >= 100 ? Math.round(amount) : amount);
}

function formatOriginalAmount(amount: number, currency: string): string {
  const sym = CURRENCY_SYMBOLS[currency];
  const locale = currency === 'INR' ? 'en-IN' : 'en-US';
  const maxFrac = Number.isInteger(amount) ? 0 : 2;
  const formatted = new Intl.NumberFormat(locale, { maximumFractionDigits: maxFrac }).format(amount);
  return sym ? `${sym}${formatted}` : `${currency} ${formatted}`;
}

function buildRange(prefix: string, low: string, high: string | null, suffix: string): string {
  const range = high && high !== low ? `${low} – ${high}` : low;
  return `${prefix}${range}${suffix}`;
}

function parseSalaryComponents(
  raw: string,
  country?: string | null,
  location?: string | null,
): {
  labelPrefix: string;
  qualifier: '' | 'from ' | 'up to ';
  currency: string;
  low: number;
  high: number | null;
  period: string | null;
} | null {
  let working = raw.trim();
  let labelPrefix = '';
  const labelMatch = /^(stipend|salary|ctc|compensation|pay)\s*:\s*/i.exec(working);
  if (labelMatch) {
    labelPrefix = /^stipend$/i.test(labelMatch[1]) ? 'Stipend: ' : '';
    working = working.slice(labelMatch[0].length).trim();
  }

  let qualifier: '' | 'from ' | 'up to ' = '';
  const qualMatch = /^(from|up to)\s+/i.exec(working);
  if (qualMatch) {
    qualifier = qualMatch[1].toLowerCase() === 'from' ? 'from ' : 'up to ';
    working = working.slice(qualMatch[0].length).trim();
  }

  // Strip trailing parenthetical qualifiers like "(Expected)" / "(Estimated)" when parsing amounts
  working = working.replace(/\s*\((?:expected|estimated|approx\.?|ote|base)\)\s*$/i, '').trim();

  // Indian LPA / shorthand Lakh format (e.g. "10-15 LPA", "₹15-30 LPA (Expected)", "₹15L - ₹30L", "12 lakhs per annum")
  const lpaMatch =
    /^(?:(?:INR|Rs\.?|₹)\s*)?(\d+(?:\.\d+)?)\s*(?:L|Lac|Lacs|Lakh|Lakhs)?(?:\s*(?:-|–|—|to)\s*(?:(?:INR|Rs\.?|₹)\s*)?(\d+(?:\.\d+)?)\s*(?:L|Lac|Lacs|Lakh|Lakhs)?)?\s*(?:LPA|lakhs?\s+per\s+annum|lakhs?\/(?:yr|year))$/i.exec(
      working,
    );
  const shorthandLakhMatch =
    !lpaMatch
      ? /^(?:(?:INR|Rs\.?|₹)\s*)?(\d+(?:\.\d+)?)\s*(?:L|Lac|Lacs|Lakh|Lakhs)(?:\s*(?:-|–|—|to)\s*(?:(?:INR|Rs\.?|₹)\s*)?(\d+(?:\.\d+)?)\s*(?:L|Lac|Lacs|Lakh|Lakhs)?)?$/i.exec(
          working,
        )
      : null;
  const activeLakhMatch = lpaMatch ?? shorthandLakhMatch;
  if (activeLakhMatch) {
    const low = parseAmount(activeLakhMatch[1]);
    const high = activeLakhMatch[2] ? parseAmount(activeLakhMatch[2]) : null;
    if (!low) return null;
    return {
      labelPrefix,
      qualifier,
      currency: 'INR',
      low: low * 100_000,
      high: high && high >= low ? high * 100_000 : null,
      period: 'year',
    };
  }

  // General currency + amount/range (including K/M suffixes like "$266K - $445K", "CA$196.8K - CA$270.6K") + optional period
  const fullRe = new RegExp(
    `^(${CURRENCY_TOKEN_PATTERN})\\s*([\\d,]+(?:\\.\\d+)?)([km])?(?:\\s*(?:[-–—]|to)\\s*(${CURRENCY_TOKEN_PATTERN})?\\s*([\\d,]+(?:\\.\\d+)?)([km])?)?(?:\\s*(?:\\/|per\\s+)?\\s*(year|annum|annual|yr|hour|hr|month|mo|week|wk|day|p\\.a\\.|pa)(?:ly)?)?(?:\\s+([A-Z]{3}))?$`,
    'i',
  );
  const m = fullRe.exec(working);
  if (!m) return null;

  const currency = resolveCurrency(m[1], country, location);
  if (!currency) return null;
  if (m[4]) {
    const secondCurrency = resolveCurrency(m[4], country, location);
    if (secondCurrency && secondCurrency !== currency) return null;
  }
  if (m[8]) {
    const trailing = resolveCurrency(m[8], country, location);
    if (trailing && trailing !== currency) return null;
  }

  const low = parseAmount(m[2], m[3]);
  const high = m[5] ? parseAmount(m[5], m[6]) : null;
  if (!low) return null;
  if (high !== null && high < low) return null;

  return {
    labelPrefix,
    qualifier,
    currency,
    low,
    high: high !== null && high !== low ? high : null,
    period: normalizePeriod(m[7]),
  };
}

export function localizeSalary(
  value: string | null | undefined,
  fx?: FxRatesData | null,
  context?: { country?: string | null; location?: string | null },
): LocalizedSalary | null {
  const raw = value?.trim();
  if (!raw) return null;

  const parsed = parseSalaryComponents(raw, context?.country, context?.location);
  if (!parsed) {
    return {
      display: raw,
      originalFormatted: raw,
      currency: null,
      period: null,
      isConverted: false,
      isApproximate: false,
      missingRate: false,
      rateDate: null,
      provider: null,
      stale: false,
    };
  }

  const periodSuffix = parsed.period ? ` / ${parsed.period}` : '';
  const origLow = formatOriginalAmount(parsed.low, parsed.currency);
  const origHigh = parsed.high !== null ? formatOriginalAmount(parsed.high, parsed.currency) : null;
  const originalFormatted = buildRange(`${parsed.labelPrefix}${parsed.qualifier}`, origLow, origHigh, periodSuffix);

  if (parsed.currency === 'INR') {
    const inrLow = formatInrAmount(parsed.low);
    const inrHigh = parsed.high !== null ? formatInrAmount(parsed.high) : null;
    const display = buildRange(`${parsed.labelPrefix}${parsed.qualifier}`, inrLow, inrHigh, periodSuffix);
    return {
      display,
      originalFormatted: raw,
      currency: 'INR',
      period: parsed.period,
      isConverted: false,
      isApproximate: false,
      missingRate: false,
      rateDate: null,
      provider: null,
      stale: false,
    };
  }

  const ratePerInr = fx?.rates?.[parsed.currency];
  if (!Number.isFinite(ratePerInr) || !ratePerInr || ratePerInr <= 0) {
    // Never fake ₹ conversion when exchange rates are missing/unavailable.
    return {
      display: originalFormatted,
      originalFormatted,
      currency: parsed.currency,
      period: parsed.period,
      isConverted: false,
      isApproximate: false,
      missingRate: true,
      rateDate: null,
      provider: null,
      stale: false,
    };
  }

  const lowInr = parsed.low / ratePerInr;
  const highInr = parsed.high !== null ? parsed.high / ratePerInr : null;
  const displayLow = formatInrAmount(lowInr);
  const displayHigh = highInr !== null ? formatInrAmount(highInr) : null;
  const display = buildRange(
    `${parsed.labelPrefix}Approx. ${parsed.qualifier}`,
    displayLow,
    displayHigh,
    periodSuffix,
  );

  return {
    display,
    originalFormatted,
    currency: parsed.currency,
    period: parsed.period,
    isConverted: true,
    isApproximate: true,
    missingRate: false,
    rateDate: fx?.date ?? null,
    provider: fx?.provider ?? null,
    stale: Boolean(fx?.stale),
  };
}
