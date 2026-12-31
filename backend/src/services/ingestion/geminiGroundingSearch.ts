import { getApplicationUrlPriority } from '../catalog/feedRanking.js';
import { extractExactLinkedInJob } from './universalResolver.js';

export interface GroundingCandidate {
  url: string;
  title: string;
  source: 'grounding_chunk';
}

export interface GeminiGroundingResult {
  status: 'matched' | 'not_found' | 'disabled' | 'quota_cooldown' | 'error';
  url: string | null;
  title: string | null;
  priority: number;
  candidatesChecked: number;
  reason: string;
}

const DEFAULT_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour on HTTP 429
let cooldownUntilMs = 0;

export function isGeminiGroundingAvailable(): boolean {
  if (Date.now() < cooldownUntilMs) return false;
  if (process.env.ENABLE_GEMINI === 'false') return false;
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

export function setGeminiGroundingCooldown(ms = DEFAULT_COOLDOWN_MS): void {
  cooldownUntilMs = Date.now() + ms;
}

export function _resetGeminiGroundingCooldownForTest(): void {
  cooldownUntilMs = 0;
}

/**
 * Extracts ONLY real Google Search grounding chunk URLs from Gemini's response metadata.
 * Explicitly NEVER trusts or extracts URLs hallucinated in generated prose text.
 */
export function extractVerifiedGroundingChunks(responseJson: unknown): GroundingCandidate[] {
  const out: GroundingCandidate[] = [];
  const seen = new Set<string>();
  const candidates = (responseJson as { candidates?: Array<{ groundingMetadata?: { groundingChunks?: Array<{ web?: { uri?: string; title?: string } }> } }> })?.candidates;
  const chunks = candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks)) return out;
  for (const ch of chunks) {
    const uri = typeof ch?.web?.uri === 'string' ? ch.web.uri.trim() : '';
    const title = typeof ch?.web?.title === 'string' ? ch.web.title.trim() : '';
    if (!uri || !/^https:\/\//i.test(uri) || seen.has(uri)) continue;
    seen.add(uri);
    out.push({ url: uri, title, source: 'grounding_chunk' });
  }
  return out;
}

function matchesCompanyAndRole(candidateTitle: string, candidateUrl: string, companyName: string, roleTitle: string): boolean {
  const hay = `${candidateTitle} ${candidateUrl}`.toLowerCase();
  const compTokens = companyName
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|pvt|private|limited|technologies|technology|solutions|india|corp)\b/gi, ' ')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);
  const roleTokens = roleTitle
    .toLowerCase()
    .replace(/\b(the|and|for|with|intern|internship|job|role|position|remote|india)\b/gi, ' ')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);

  const compHit = compTokens.length === 0 || compTokens.some((t) => hay.includes(t));
  const roleHit = roleTokens.length === 0 || roleTokens.some((t) => hay.includes(t));
  return compHit && roleHit;
}

/**
 * Searches for a real official employer / ATS / exact LinkedIn job URL via Gemini Google Search Grounding.
 * Free-tier safe: respects automatic HTTP 429 cooldowns and follows strict URL verification.
 */
export async function searchJobUrlWithGeminiGrounding(input: {
  companyName: string;
  title: string;
  location?: string | null;
  requisitionId?: string | null;
}): Promise<GeminiGroundingResult> {
  if (Date.now() < cooldownUntilMs) {
    return {
      status: 'quota_cooldown',
      url: null,
      title: null,
      priority: 99,
      candidatesChecked: 0,
      reason: 'Gemini Google Search Grounding is in HTTP 429 quota cooldown',
    };
  }
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || process.env.ENABLE_GEMINI === 'false') {
    return {
      status: 'disabled',
      url: null,
      title: null,
      priority: 99,
      candidatesChecked: 0,
      reason: 'GEMINI_API_KEY not configured or ENABLE_GEMINI=false',
    };
  }

  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
  const reqPart = input.requisitionId ? ` ${input.requisitionId}` : '';
  const locPart = input.location ? ` ${input.location.split(',')[0]}` : ' India';
  const prompt = `Find the official employer career page, ATS application page, or exact LinkedIn /jobs/view/ posting for: "${input.companyName}" "${input.title}"${reqPart}${locPart}. Return only grounded web sources.`;

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
      }),
      signal: AbortSignal.timeout(12_000),
    });

    if (res.status === 429 || res.status === 402 || res.status === 403) {
      setGeminiGroundingCooldown(DEFAULT_COOLDOWN_MS);
      return {
        status: 'quota_cooldown',
        url: null,
        title: null,
        priority: 99,
        candidatesChecked: 0,
        reason: `Gemini HTTP ${res.status} — entering 1h quota cooldown`,
      };
    }
    if (!res.ok) {
      return {
        status: 'error',
        url: null,
        title: null,
        priority: 99,
        candidatesChecked: 0,
        reason: `Gemini HTTP ${res.status}`,
      };
    }

    const json = await res.json();
    const chunks = extractVerifiedGroundingChunks(json);
    let best: { url: string; title: string; priority: number } | null = null;

    for (const ch of chunks) {
      if (!matchesCompanyAndRole(ch.title, ch.url, input.companyName, input.title)) continue;
      // Normalize exact LinkedIn URL if present
      const li = extractExactLinkedInJob(ch.url);
      const normalizedUrl = li ? li.canonicalUrl : ch.url;
      const prio = getApplicationUrlPriority({ applyUrl: normalizedUrl, applyUrlKind: 'direct' });
      if (prio >= 99) continue;
      if (!best || prio < best.priority) {
        best = { url: normalizedUrl, title: ch.title, priority: prio };
      }
    }

    if (best) {
      return {
        status: 'matched',
        url: best.url,
        title: best.title,
        priority: best.priority,
        candidatesChecked: chunks.length,
        reason: `Verified via Gemini grounding chunk (priority ${best.priority})`,
      };
    }
    return {
      status: 'not_found',
      url: null,
      title: null,
      priority: 99,
      candidatesChecked: chunks.length,
      reason: 'No grounded chunk matched company, role, and strict URL policy',
    };
  } catch (err) {
    return {
      status: 'error',
      url: null,
      title: null,
      priority: 99,
      candidatesChecked: 0,
      reason: err instanceof Error ? err.message : 'Gemini grounding request failed',
    };
  }
}
