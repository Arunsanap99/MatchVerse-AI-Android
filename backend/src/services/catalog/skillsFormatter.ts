/**
 * Normalizes and repairs skill lists across ingestion, persistent cache, and API responses.
 * Fixes concatenated chip text such as:
 *   "C#.NETASP.NET CoreWeb APIObject-Oriented ProgrammingSQL ServerREST APIs"
 * into:
 *   ["C#", ".NET", "ASP.NET Core", "Web API", "Object-Oriented Programming", "SQL Server", "REST APIs"]
 */

const KNOWN_SKILLS_SPLIT_RE =
  /(ASP\.NET Core|ASP\.NET|Entity Framework Core|Entity Framework|Object-Oriented Programming|SQL Server|REST APIs|REST API|Web API|Backend Development|Frontend Development|Database Management|Version Control|Machine Learning|Deep Learning|Large Language Models|Data Structures|Algorithmic Graph Theory|Mathematical Analysis|Analytical Thinking|Stochastic Optimisation|Stochastic Optimization|Model Evaluation|Linear Algebra|Natural Language Processing|Computer Vision|System Design|CI\/CD|UI\/UX|Cloud Computing|Unit Testing|Spring Boot|Node\.js|React\.js|Next\.js|Vue\.js|Express\.js|TensorFlow|PyTorch|Scikit-learn|Kubernetes|PostgreSQL|MongoDB|JavaScript|TypeScript|Power BI|Tableau|NoSQL|MySQL|GraphQL|FastAPI|Django|Flask|Flutter|Kotlin|Swift|Golang|Docker|Redis|Kafka|Pandas|NumPy|Python|Java|CUDA|RAG|GitHub|GitLab|Azure|GCP|AWS|SQL|Git|C\+\+|C#|\.NET|HTML|CSS|Networking|Statistics|Mathematics|Algorithms|Research)/gi;

function splitConcatenatedSkill(token: string): string[] {
  const trimmed = token.trim().replace(/^[\s,;|•\-*]+|[\s,;|•\-*]+$/g, '');
  if (!trimmed) return [];

  // Already contains explicit delimiters
  if (/[,;|•\n]/.test(trimmed)) {
    return trimmed
      .split(/[,;|•\n]+/)
      .flatMap((part) => splitConcatenatedSkill(part));
  }

  // Short/normal skill token (no concatenation suspected)
  if (trimmed.length <= 28 && !/[a-z][A-Z]|[.#][A-Z]/.test(trimmed)) {
    return [trimmed];
  }

  // First pass: extract known multi-word/tech skills verbatim when glued together
  if (trimmed.length > 26 || /[a-z][A-Z]/.test(trimmed)) {
    const out: string[] = [];
    let lastIdx = 0;
    let matchCount = 0;
    const re = new RegExp(KNOWN_SKILLS_SPLIT_RE.source, 'gi');
    let m: RegExpExecArray | null;
    while ((m = re.exec(trimmed)) !== null) {
      const before = trimmed.slice(lastIdx, m.index).trim();
      if (before) out.push(before);
      out.push(m[0]);
      lastIdx = m.index + m[0].length;
      matchCount++;
    }
    const tail = trimmed.slice(lastIdx).trim();
    if (tail) out.push(tail);
    if (matchCount >= 2) {
      return out.flatMap((part) =>
        part.length > 28 && /[a-z][A-Z]/.test(part)
          ? part.split(/(?<=[a-z])(?=[A-Z])/g).map((s) => s.trim()).filter(Boolean)
          : [part.trim()],
      );
    }
  }

  // Fallback: split clear lower->Upper word boundaries when string is clearly concatenated
  if (trimmed.length > 30 && /[a-z][A-Z]/.test(trimmed)) {
    const parts = trimmed.split(/(?<=[a-z])(?=[A-Z])/g).map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) return parts;
  }

  return [trimmed];
}

export function normalizeSkillsList(raw: unknown, maxSkills = 20): string[] {
  const inputs: string[] = Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === 'string')
    : typeof raw === 'string'
      ? [raw]
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of inputs) {
    for (const piece of splitConcatenatedSkill(entry)) {
      const clean = piece.trim().replace(/^[\s,;|•\-*]+|[\s,;|•\-*]+$/g, '');
      if (!clean || clean.length < 2 || clean.length > 60) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= maxSkills) return out;
    }
  }
  return out;
}
