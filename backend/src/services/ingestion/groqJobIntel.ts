import { createHash } from 'node:crypto';

export interface GroqExtractedMetadata {
  title: string;
  company: string;
  city: string | null;
  country: string | null;
  skills: string[];
  experienceLevel: 'fresher' | 'intern' | 'mid' | 'senior' | 'unknown';
  isTech: boolean;
}

export interface GroqUrlValidationResult {
  match: boolean;
  confidence: number;
  reason: string;
  cached: boolean;
}

const CACHE_MAX = 2_000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const COOLDOWN_MS = 10 * 60 * 1000;

const cache = new Map<string, { value: unknown; expiresAt: number }>();
let cooldownUntilMs = 0;

function keyFor(scope: string, payload: unknown): string {
  return createHash('sha256').update(JSON.stringify([scope, payload])).digest('hex').slice(0, 24);
}

function getCached<T>(key: string): T | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return hit.value as T;
}

function setCached(key: string, value: unknown): void {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

export function isGroqAvailable(): boolean {
  if (Date.now() < cooldownUntilMs) return false;
  if (process.env.ENABLE_GROQ === 'false') return false;
  return Boolean(process.env.GROQ_API_KEY?.trim());
}

async function callGroqJson<T>(systemPrompt: string, userPrompt: string, maxTokens = 320): Promise<T | null> {
  if (!isGroqAvailable()) return null;
  const apiKey = process.env.GROQ_API_KEY!.trim();
  const model = (process.env.GROQ_MODEL || 'openai/gpt-oss-20b').trim();

  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        response_format: { type: 'json_object' },
        max_tokens: maxTokens,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (res.status === 429 || res.status === 402 || res.status === 403) {
      cooldownUntilMs = Date.now() + COOLDOWN_MS;
      return null;
    }
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/**
 * Extracts structured, clean job metadata using Groq (`openai/gpt-oss-20b`).
 * Strictly NEVER fabricates URLs, salaries, or missing locations.
 */
export async function extractCleanJobMetadataWithGroq(input: {
  rawTitle: string;
  rawCompany?: string | null;
  snippet?: string | null;
}): Promise<GroqExtractedMetadata | null> {
  const ck = keyFor('meta', input);
  const hit = getCached<GroqExtractedMetadata>(ck);
  if (hit) return hit;

  const parsed = await callGroqJson<Partial<GroqExtractedMetadata>>(
    'Extract clean job metadata as strict JSON with keys: title (string, English designation only, no company prefix), company (string), city (string|null), country (string|null), skills (string[] max 8), experienceLevel ("fresher"|"intern"|"mid"|"senior"|"unknown"), isTech (boolean). Never fabricate missing data.',
    JSON.stringify(input),
    350,
  );
  if (!parsed || typeof parsed.title !== 'string' || !parsed.title.trim()) return null;

  const out: GroqExtractedMetadata = {
    title: parsed.title.trim(),
    company: typeof parsed.company === 'string' && parsed.company.trim() ? parsed.company.trim() : input.rawCompany?.trim() || '',
    city: typeof parsed.city === 'string' && parsed.city.trim() ? parsed.city.trim() : null,
    country: typeof parsed.country === 'string' && parsed.country.trim() ? parsed.country.trim() : null,
    skills: Array.isArray(parsed.skills) ? parsed.skills.filter((s): s is string => typeof s === 'string').slice(0, 8) : [],
    experienceLevel: ['fresher', 'intern', 'mid', 'senior', 'unknown'].includes(String(parsed.experienceLevel))
      ? (parsed.experienceLevel as GroqExtractedMetadata['experienceLevel'])
      : 'unknown',
    isTech: Boolean(parsed.isTech),
  };
  setCached(ck, out);
  return out;
}

/**
 * Validates whether a REAL search-returned URL candidate accurately matches the target job.
 * Rejects mismatched employers, seniority mismatches, and unrelated roles.
 */
export async function validateCandidateUrlWithGroq(input: {
  targetCompany: string;
  targetTitle: string;
  targetLocation?: string | null;
  candidateUrl: string;
  candidateTitle: string;
  candidateSnippet?: string | null;
}): Promise<GroqUrlValidationResult> {
  const ck = keyFor('url_val', input);
  const hit = getCached<Omit<GroqUrlValidationResult, 'cached'>>(ck);
  if (hit) return { ...hit, cached: true };

  const parsed = await callGroqJson<{ match?: boolean; confidence?: number; reason?: string }>(
    'Determine if the candidate job posting matches the target company, role, and seniority. Return strict JSON: {"match":boolean,"confidence":0-100,"reason":"short string"}. Reject unrelated employers or Senior vs Intern mismatches.',
    JSON.stringify(input),
    260,
  );
  if (!parsed || typeof parsed.match !== 'boolean') {
    return { match: false, confidence: 0, reason: 'Groq validation unavailable', cached: false };
  }
  const out = {
    match: parsed.match,
    confidence: Math.max(0, Math.min(100, Number(parsed.confidence) || 0)),
    reason: typeof parsed.reason === 'string' ? parsed.reason.slice(0, 140) : 'Validated by Groq',
  };
  setCached(ck, out);
  return { ...out, cached: false };
}

/**
 * Generates concise, high-precision search queries for ATS and LinkedIn exact vacancy discovery.
 */
export async function optimizeJobSearchQueriesWithGroq(input: {
  companyName: string;
  title: string;
  location?: string | null;
}): Promise<string[]> {
  const ck = keyFor('queries', input);
  const hit = getCached<string[]>(ck);
  if (hit) return hit;

  const parsed = await callGroqJson<{ queries?: string[] }>(
    'Return strict JSON {"queries": string[]} with 3 concise search queries to find the exact official ATS or LinkedIn /jobs/view/ posting for this job.',
    JSON.stringify(input),
    280,
  );
  const queries = Array.isArray(parsed?.queries)
    ? parsed.queries.filter((q): q is string => typeof q === 'string' && q.trim().length > 5).slice(0, 3)
    : [];
  if (queries.length > 0) setCached(ck, queries);
  return queries;
}
