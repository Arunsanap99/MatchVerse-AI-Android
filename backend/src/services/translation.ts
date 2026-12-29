const MAX_CACHE_ENTRIES = 1000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DAILY_TRANSLATION_CAP = 200;

const cache = new Map<string, { value: string; expiresAt: number }>();
let budgetDayUtc = new Date().toISOString().slice(0, 10);
let dailyCalls = 0;

// Common German, Swedish, French, Spanish, Dutch, and Polish job-title tokens.
const NON_ENGLISH_RE =
  /\b(?:m\/w\/d|w\/m\/d|d\/f\/m|m\/f\/d|m\/f\/x|f\/h|h\/f|unbefristet|vollzeit|teilzeit|werkstudent(?:in)?|mitarbeiter(?:in)?|berater(?:in)?|entwickler(?:in)?|ingenieur(?:in)?|säljare|tillsvidare|tekniker|brevbärare|vikariat|för|och|till|med|sökes|afstudeerstage|medewerker|développeur|responsable|chargé|desarrollador|prácticas|búsqueda)\b|[äöüßåéèêëàâçñø]/i;

export function looksNonEnglishJobText(text: string | null | undefined): boolean {
  if (!text || typeof text !== 'string') return false;
  return NON_ENGLISH_RE.test(text);
}

function resetBudgetIfNewDay(): void {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== budgetDayUtc) {
    budgetDayUtc = today;
    dailyCalls = 0;
  }
}

export function getTranslationCacheStats() {
  resetBudgetIfNewDay();
  return {
    cacheSize: cache.size,
    dayUtc: budgetDayUtc,
    dailyCalls,
    dailyCap: DAILY_TRANSLATION_CAP,
  };
}

export async function translateToEnglishCached(
  text: string | null | undefined,
  options?: { fetchFn?: typeof fetch; apiKey?: string },
): Promise<{ text: string; translated: boolean; originalText?: string }> {
  if (!text || typeof text !== 'string' || !text.trim()) {
    return { text: text ?? '', translated: false };
  }
  const trimmed = text.trim();
  if (!looksNonEnglishJobText(trimmed)) {
    return { text: trimmed, translated: false };
  }

  const now = Date.now();
  const cached = cache.get(trimmed);
  if (cached && cached.expiresAt > now) {
    return { text: cached.value, translated: cached.value !== trimmed, originalText: trimmed };
  }

  resetBudgetIfNewDay();
  const apiKey = options?.apiKey ?? process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || dailyCalls >= DAILY_TRANSLATION_CAP) {
    return { text: trimmed, translated: false };
  }

  dailyCalls++;
  const fetchImpl = options?.fetchFn ?? fetch;
  try {
    const res = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text:
                    'Translate this job title or short description to concise, natural English. Preserve acronyms, tech stacks, numbers, and gender-neutral phrasing. Return ONLY the translated text.\n\n' +
                    trimmed.slice(0, 1200),
                },
              ],
            },
          ],
          generationConfig: { temperature: 0, maxOutputTokens: 256 },
        }),
      },
    );
    if (!res.ok) return { text: trimmed, translated: false };
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const translated = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!translated) return { text: trimmed, translated: false };

    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    cache.set(trimmed, { value: translated, expiresAt: now + CACHE_TTL_MS });
    return { text: translated, translated: translated !== trimmed, originalText: trimmed };
  } catch {
    return { text: trimmed, translated: false };
  }
}
