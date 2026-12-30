import { createHash } from 'node:crypto';
import { z } from 'zod';
type Provider = 'gemini' | 'groq';
const cache = new Map<string, { until: number; task: Promise<unknown> }>();
const cooldown = new Map<string, number>();
const calls: number[] = [];
const outcomes = new Map<Provider, string>();
const modelName = (name: Provider) =>
  name === 'gemini'
    ? process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite'
    : process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';

export function providers() {
  return [
    ...new Set(
      (process.env.AI_PROVIDER_ORDER || 'gemini,groq').split(',').map((v) => v.trim().toLowerCase()),
    ),
  ].filter((v): v is Provider => {
    if (v !== 'gemini' && v !== 'groq') return false;
    const hasKey = !!process.env[v.toUpperCase() + '_API_KEY']?.trim();
    if (!hasKey) return false;
    const flag = (process.env['ENABLE_' + v.toUpperCase()] ?? '').trim().toLowerCase();
    // Groq activates automatically when GROQ_API_KEY is configured unless explicitly disabled.
    if (v === 'groq') return flag !== 'false';
    return flag === 'true';
  });
}
export function providerStatus() {
  const enabled = providers();
  return (['gemini', 'groq'] as const).map((name) => ({
    name,
    model: modelName(name),
    lastResult: outcomes.get(name) || 'No inference yet',
    state: !process.env[name.toUpperCase() + '_API_KEY']?.trim()
      ? 'unconfigured'
      : !enabled.includes(name)
        ? 'disabled'
        : (cooldown.get(name) || 0) > Date.now()
          ? 'cooldown'
          : 'configured',
    retrySeconds: Math.max(0, Math.ceil(((cooldown.get(name) || 0) - Date.now()) / 1000)),
  }));
}
export const interviewFormat = {
  type: 'OBJECT',
  required: ['questions'],
  properties: {
    questions: {
      type: 'ARRAY',
      minItems: 10,
      maxItems: 10,
      items: {
        type: 'OBJECT',
        required: ['category', 'question', 'answer'],
        properties: {
          category: { type: 'STRING', enum: ['Technical', 'HR', 'Resume', 'Project', 'Role'] },
          question: { type: 'STRING' },
          answer: { type: 'STRING' },
        },
      },
    },
  },
};
export const skillsFormat = {
  type: 'OBJECT',
  required: ['skills'],
  properties: { skills: { type: 'ARRAY', items: { type: 'ARRAY', items: { type: 'STRING' } } } },
};
async function generate<T>(prompt: string, schema: z.ZodType<T>, order: Provider[], format?: object) {
  const deadline = Date.now() + (format === interviewFormat ? 52000 : 26000);
  for (const name of order) {
    const remaining = deadline - Date.now();
    if (remaining < 1000) break;
    const timeout =
      order.length === 1
        ? remaining
        : Math.min(remaining, name === order[0] ? (format === interviewFormat ? 32000 : 17000) : remaining);
    const now = Date.now();
    if ((cooldown.get(name) || 0) > now) continue;
    while (calls.length && calls[0] < now - 60000) calls.shift();
    if (calls.length >= Math.max(1, Number(process.env.AI_REQUESTS_PER_MINUTE) || 8)) {
      outcomes.set(name, 'Local quota reached');
      cooldown.set(name, calls[0] + 60000);
      break;
    }
    const gem = name === 'gemini';
    const key = process.env[name.toUpperCase() + '_API_KEY']!;
    const model = modelName(name);
    const url = gem
      ? 'https://generativelanguage.googleapis.com/v1beta/models/' +
        encodeURIComponent(model) +
        ':generateContent'
      : 'https://api.groq.com/openai/v1/chat/completions';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    headers[gem ? 'x-goog-api-key' : 'Authorization'] = gem ? key : 'Bearer ' + key;
    const body = gem
      ? {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
            maxOutputTokens: 2400,
            ...(model.startsWith('gemini-3.1-flash-lite')
              ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } }
              : {}),
            ...(format ? { responseSchema: format } : {}),
          },
        }
      : {
          model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.2,
          response_format: { type: 'json_object' },
          max_completion_tokens: 2400,
        };
    calls.push(now);
    try {
      const r = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        body: JSON.stringify(body),
        headers,
        signal: AbortSignal.timeout(timeout),
      });
      if (!r.ok) {
        outcomes.set(
          name,
          r.status === 429
            ? 'Quota or rate limit'
            : r.status === 401 || r.status === 403
              ? 'Credentials or permission denied'
              : r.status === 404
                ? 'Model unavailable'
                : 'Provider HTTP ' + r.status,
        );
        const retry = r.headers.get('retry-after');
        const delay = retry ? Number(retry) * 1000 || Date.parse(retry) - Date.now() : 0;
        cooldown.set(name, Date.now() + Math.max(30000, delay || 0, r.status === 429 ? 60000 : 0));
        continue;
      }
      const json = (await r.json()) as {
        candidates?: { content: { parts: { text?: string; thought?: boolean }[] } }[];
        choices?: { message: { content: string } }[];
      };
      const raw = gem
        ? json.candidates?.[0]?.content?.parts
            ?.filter((part) => !part.thought)
            .map((part) => part.text || '')
            .join('')
        : json.choices?.[0]?.message.content;
      if (!raw) {
        outcomes.set(name, 'Empty or filtered response');
        continue;
      }
      const data = schema.parse(JSON.parse(raw));
      outcomes.set(name, 'Validated response');
      return { provider: name, data };
    } catch (err) {
      outcomes.set(
        name,
        err instanceof SyntaxError || err instanceof z.ZodError
          ? 'Invalid structured response'
          : err instanceof Error && err.name === 'TimeoutError'
            ? 'Timeout'
            : 'Network or provider failure',
      );
      cooldown.set(name, Date.now() + 15000);
    }
  }
  return null;
}
export function structured<T>(scope: string, prompt: string, schema: z.ZodType<T>, format?: object) {
  const order = providers();
  const key = createHash('sha256')
    .update(JSON.stringify([scope, order, process.env.GEMINI_MODEL, process.env.GROQ_MODEL, prompt, format]))
    .digest('hex');
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.task as ReturnType<typeof generate<T>>;
  if (cache.size >= 128) cache.delete(cache.keys().next().value!);
  const task = generate(prompt, schema, order, format).then((v) => {
    if (!v) cache.delete(key);
    return v;
  });
  cache.set(key, { task, until: Date.now() + 3600000 });
  return task;
}
export const jobClassificationSchema = z.object({
  category: z.enum(['tech', 'non-tech', 'general']),
  experienceBucket: z.enum(['intern', 'fresher', 'experienced', 'unspecified']),
  englishTitle: z.string().min(2).max(160),
  skills: z.array(z.string().min(1).max(40)).max(15),
  salaryText: z.string().max(120).nullable(),
});

/**
 * Fast structured job classification, skills/salary extraction, and English title normalization.
 * Uses existing cached `structured()` pipeline (Gemini <-> Groq fallback, Zod-validated).
 * Never fabricates salaries, skills, or employers.
 */
export async function classifyJobStructured(input: {
  title: string;
  companyName: string;
  description?: string | null;
  salaryText?: string | null;
}) {
  const prompt = [
    'Classify this job strictly from the provided text. Return JSON only.',
    'Do NOT invent salaries, skills, or employer names. If salary is not stated, return null.',
    'Schema: {"category":"tech"|"non-tech"|"general","experienceBucket":"intern"|"fresher"|"experienced"|"unspecified","englishTitle":"string","skills":["string"],"salaryText":"string|null"}',
    `Company: ${redact(input.companyName)}`,
    `Title: ${redact(input.title)}`,
    `SalaryHint: ${input.salaryText ? redact(input.salaryText) : 'none'}`,
    `Excerpt: ${redact((input.description ?? '').slice(0, 600))}`,
  ].join('\n');
  return structured('job_classify', prompt, jobClassificationSchema);
}

export const urlMatchSchema = z.object({
  isSameJob: z.boolean(),
  confidence: z.number().min(0).max(100),
  reason: z.string().max(200),
});

/**
 * Semantic comparison of a candidate direct apply URL discovered by Tavily/Grounding
 * against a target job. Only evaluates supplied text — never fabricates or modifies URLs.
 */
export async function compareJobUrlCandidate(input: {
  targetCompany: string;
  targetTitle: string;
  targetLocation?: string | null;
  candidateTitle: string;
  candidateSnippet?: string | null;
}) {
  const prompt = [
    'Determine if the search result describes the exact same employer and job role.',
    'Return strict JSON only: {"isSameJob":boolean,"confidence":0-100,"reason":"short reason"}.',
    `Target: ${redact(input.targetCompany)} | ${redact(input.targetTitle)} | ${redact(input.targetLocation ?? '')}`,
    `Candidate: ${redact(input.candidateTitle)} | ${redact((input.candidateSnippet ?? '').slice(0, 300))}`,
  ].join('\n');
  return structured('url_match', prompt, urlMatchSchema);
}

export const redact = (s: string) =>
  s.replace(/https?:\/\/\S+|\S+@\S+|\+?\d[\d ()-]{7,}\d/gi, '[private]').slice(0, 300);
