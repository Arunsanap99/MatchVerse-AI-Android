// Generated from backend by scripts/sync-engine.cjs
export interface CandidateMatchInput {
  skills: string[];
  experienceYears: number;
  targetRoles: string[];
  preferredLocations: string[];
  remoteOnly: boolean;
}

export interface JobMatchTarget {
  id: string;
  title: string;
  companyName: string;
  location: string | null;
  remote: boolean;
  skills: string[];
  descriptionText?: string | null;
  experienceLevel?: string | null;
  postedAt?: string | null;
}

export interface ExplainableMatchResult {
  jobId: string;
  score: number;
  band: 'Excellent' | 'Strong' | 'Good' | 'Fair' | 'Weak' | 'Minimal';
  matchedSkills: string[];
  missingSkills: string[];
  reasons: string[];
  improvementTips: string[];
  fresherFriendly: boolean;
}

const KNOWN_SKILLS = [
  'javascript',
  'typescript',
  'react',
  'react native',

  'nodejs',
  'express',
  'python',
  'django',
  'fastapi',
  'java',
  'spring',
  'kotlin',
  'swift',
  'flutter',
  'dart',
  'postgis',
  'tableau',
  'power bi',
  'snowflake',
  'bigquery',
  'pyspark',
  'dbt',
  'selenium',
  'spring boot',

  'rust',
  'c++',
  'c#',
  '.net',
  'nextjs',
  'azure devops',
  'golang',
  'sql',
  'postgresql',

  'mysql',
  'mongodb',
  'redis',
  'supabase',
  'firebase',
  'aws',
  'gcp',
  'azure',
  'docker',
  'kubernetes',
  'git',
  'graphql',
  'rest',
  'html',
  'css',
  'tailwind',
  'figma',
  'ux',
  'ui',
  'product design',
  'product management',
  'data engineering',
  'machine learning',
  'ai',
  'nlp',
  'pandas',
  'tensorflow',
  'pytorch',
  'spark',
  'kafka',
  'ci/cd',
  'terraform',
  'linux',
  'devops',
  'qa',
  'testing',
  'cypress',
  'playwright',
  'sales',
  'marketing',
  'seo',
  'excel',
];

const skillPatterns = KNOWN_SKILLS.map((skill) => {
  const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return { skill, pattern: new RegExp('(^|[^a-z0-9])' + escaped + '([^a-z0-9]|$)', 'i') };
});
function detectSkills(text: string) {
  const normalized = semantic(text);
  return skillPatterns.filter(({ pattern }) => pattern.test(normalized)).map(({ skill }) => skill);
}
export function semantic(s: string) {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\bnode[ .-]?js\b/g, 'nodejs')
    .replace(/\bnext[ .-]?js\b/g, 'nextjs')
    .replace(/\breact[ .-]?js\b/g, 'react')
    .replace(/\bpostgres(?:ql)?\b/g, 'postgresql')
    .replace(/\bk8s\b/g, 'kubernetes')
    .replace(/\bamazon web services\b/g, 'aws')
    .replace(/\bstructured query language\b/g, 'sql')
    .replace(/\b(internships?|interns?)\b/g, 'intern')
    .replace(/\b(off[ -]?campus|freshers?|new grads?|graduates?|entry.level|junior)\b/g, 'entry')
    .replace(/\b(quality assurance|sdet)\b/g, 'qa')
    .replace(/\b(user experience)\b/g, 'ux')
    .replace(/\b(artificial intelligence)\b/g, 'ai')
    .replace(/\b(gurgaon)\b/g, 'gurugram')
    .replace(/\b(bombay)\b/g, 'mumbai')
    .replace(/\b(remote work|work from home|wfh)\b/g, 'remote')
    .replace(/\b(sde|swe|software developer)\b/g, 'software engineer')
    .replace(/\b(front[ -]?end)\b/g, 'frontend')
    .replace(/\b(back[ -]?end)\b/g, 'backend')
    .replace(/\b(js|javascript)\b/g, 'javascript')

    .replace(/\bml\b/g, 'machine learning')
    .replace(/\bbangalore\b/g, 'bengaluru')
    .replace(/\b(fresher|new grad|graduate|entry.level)\b/g, 'entry')
    .replace(/\s+/g, ' ')
    .trim();
}
export function eligible(
  years: number,
  remoteOnly: boolean,
  remote: boolean,
  description: string,
  title = '',
  education: string[] = [],
  minYears = 0,
) {
  if ((remoteOnly && !remote) || years < minYears) return false;
  if (
    years < 1 &&
    /\b(senior|sr|lead|principal|manager|director|staff|head|architect|vp|vice president|experienced|sde[ -]?(?:ii|iii|2|3)|engineer (?:ii|iii|iv|2|3|4)|associate director)\b/i.test(
      title || description.slice(0, 90),
    )
  )
    return false;
  const text = description
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ');
  for (const m of text.matchAll(
    /\b(minimum(?: of)?|at least|requires?|must have|minimum of)?\s*(\d{1,2})(?:\s*[-\u2013]\s*\d+)?\+?\s*(?:years?|yrs?)\b([^.;\n]{0,70})/gi,
  )) {
    if (/preferred|nice to have|optional/i.test(m[3])) continue;
    if ((m[1] || /\b(experience|exp)\b/i.test(m[3]) || m[0].includes('+')) && years < Number(m[2]))
      return false;
  }
  const qual = education.join(' ').toLowerCase().replace(/\./g, '');
  const degree = /\b(bachelor|btech|bca|bsc|be|bs|master|mtech|mba|mca|ms|msc|phd|doctorate)\b/i;
  for (const sentence of text.split(/[.;]/)) {
    if (
      !/required|mandatory|must have|minimum qualification/i.test(sentence) ||
      /equivalent (work |practical )?experience|preferred/i.test(sentence)
    )
      continue;
    if (/\bbachelor/i.test(sentence) && !degree.test(qual)) return false;
    if (
      /\bmaster/i.test(sentence) &&
      !/bachelor/i.test(sentence) &&
      !/\b(master|mtech|mba|mca|ms|msc|phd|doctorate)\b/i.test(qual)
    )
      return false;
    if (
      /\b(phd|doctorate)\b/i.test(sentence) &&
      !/master|bachelor/i.test(sentence) &&
      !/\b(phd|doctorate)\b/i.test(qual)
    )
      return false;
  }
  return true;
}
export function matchesTerms(
  terms: string[],
  job: {
    title: string;
    skills: string[];
    companyName: string;
    location: string | null;
    remote: boolean;
    descriptionText?: string | null;
  },
) {
  const hay =
    ' ' +
    semantic(
      [
        job.title,
        job.companyName,
        job.location,
        job.remote ? 'remote' : '',
        ...job.skills,
        (job.descriptionText || '').slice(0, 3000),
      ].join(' '),
    ) +
    ' ';
  const india = /bengaluru|mumbai|hyderabad|pune|noida|gurugram|delhi|kolkata|chennai|india/.test(hay);
  return terms.every(
    (t) =>
      ['in', 'for', 'jobs', 'job', 'and', 'a', 'the', 'roles'].includes(t) ||
      (t.length <= 3 ? hay.split(/[^a-z0-9+#]+/).includes(t) : hay.includes(t)) ||
      (t === 'india' && india) ||
      (t === 'entry' && /intern|trainee|apprentice|entry/.test(hay)) ||
      (t === 'engineer' && /developer|programmer/.test(hay)),
  );
}
function norm(s: string): string {
  return semantic(s);
}

export function extractResumeProfileFromText(text: string): {
  skills: string[];
  experienceYears: number;
  education: string[];
  projects: string[];
} {
  const lower = text.toLowerCase();
  const skills = detectSkills(lower);

  // Extract explicit years of experience mentions (defaults to 0 / fresher-safe).
  let experienceYears = 0;
  const yrMatches = lower.matchAll(
    /\b(\d{1,2}(?:\.\d+)?)\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:(?:relevant|industry|professional|work|full.time|hands.on|commercial|software development)\s+){0,2}(?:experience|exp)\b/g,
  );
  for (const m of yrMatches) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 0 && n <= 40 && n > experienceYears) {
      experienceYears = n;
    }
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 4 && l.length < 180);

  const education = lines
    .filter((l) =>
      /\b(b\.?tech|b\.?e\.?|b\.?s\.?|m\.?tech|m\.?s\.?|mba|bca|mca|bsc|msc|phd|bachelor|master|university|college|degree|gpa|cgpa)\b/i.test(
        l,
      ),
    )
    .slice(0, 6);

  const projects = lines
    .filter((l) => /\b(project|built|developed|implemented|github|app|platform|portal)\b/i.test(l))
    .slice(0, 6);

  return { skills, experienceYears, education, projects };
}

function bandFor(score: number): ExplainableMatchResult['band'] {
  if (score >= 85) return 'Excellent';
  if (score >= 70) return 'Strong';
  if (score >= 55) return 'Good';
  if (score >= 40) return 'Fair';
  if (score >= 25) return 'Weak';
  return 'Minimal';
}

export function scoreJobMatch(candidate: CandidateMatchInput, job: JobMatchTarget): ExplainableMatchResult {
  const candSkills = new Set(candidate.skills.map(norm).filter(Boolean));
  const jobSkillsSet = new Set(job.skills.map(norm).filter(Boolean));

  // If the posting has no structured skill tags, extract hints from title + description.
  if (jobSkillsSet.size === 0) {
    const hay = `${job.title} ${job.descriptionText ?? ''}`.toLowerCase();
    for (const sk of detectSkills(hay)) jobSkillsSet.add(norm(sk));
  }

  const matchedSkills: string[] = [];
  const missingSkills: string[] = [];
  for (const sk of jobSkillsSet) {
    if (candSkills.has(sk)) matchedSkills.push(sk);
    else missingSkills.push(sk);
  }

  let score = 0;
  const reasons: string[] = [];
  const improvementTips: string[] = [];

  // 1. Skills weight (0–65). Guard against inflating single-skill postings to 100%.
  if (jobSkillsSet.size > 0) {
    const ratio = matchedSkills.length / jobSkillsSet.size;
    const confidenceCap = jobSkillsSet.size === 1 ? 0.6 : jobSkillsSet.size === 2 ? 0.85 : 1;
    score += Math.round(ratio * 65 * confidenceCap);
    if (matchedSkills.length > 0) {
      reasons.push(
        `Matched ${matchedSkills.length}/${jobSkillsSet.size} skills (${matchedSkills.slice(0, 4).join(', ')})`,
      );
    }
    if (missingSkills.length > 0) {
      improvementTips.push(`Add or learn: ${missingSkills.slice(0, 4).join(', ')}`);
    }
  } else {
    improvementTips.push('No explicit skills listed. Compare the job description with your projects.');
    reasons.push('Insufficient skill data in job posting for a high-confidence score');
  }

  // 2. Role alignment (0–15)
  const titleLower = semantic(job.title);
  const roleHit = candidate.targetRoles.some(
    (r) =>
      norm(r).length > 0 &&
      (titleLower.includes(norm(r)) ||
        norm(r)
          .split(' ')
          .every((t) => titleLower.includes(t))),
  );
  if (roleHit) {
    score += 15;
    reasons.push('Aligns with your target role');
  } else if (candidate.targetRoles.length > 0) {
    improvementTips.push('Consider adding similar role keywords to your headline or target roles');
  }

  // 3. Location / remote (0–15)
  if (job.remote && candidate.remoteOnly) {
    score += 15;
    reasons.push('Matches your remote-only preference');
  } else if (
    !candidate.remoteOnly &&
    (job.remote || candidate.preferredLocations.some((l) => semantic(job.location ?? '').includes(norm(l))))
  ) {
    score += 12;
    reasons.push('Matches your location preference');
  } else if (candidate.remoteOnly && !job.remote) {
    improvementTips.push('This role is not listed as remote');
  }

  // 4. Experience / fresher friendliness (0–5)
  const seniorRole = /\b(manager|staff|principal|director|vp|head of|lead|senior|sr\.)\b/i.test(job.title);
  const entryRole =
    /\b(intern(?:ship)?|off.campus|junior|jr\.?|entry|fresher|associate|graduate|new grad)\b/i.test(
      job.title,
    );
  const fresherFriendly = entryRole || !seniorRole;

  if (candidate.experienceYears === 0) {
    if (fresherFriendly) {
      score += 5;
      reasons.push('Fresher-friendly role level');
    } else {
      score = Math.max(0, score - 12);
      improvementTips.push('Senior-level role; highlight strong projects or target entry/junior roles');
    }
  } else {
    score += 5;
  }

  score = Math.max(0, Math.min(jobSkillsSet.size === 0 ? 35 : jobSkillsSet.size < 3 ? 85 : 100, score));
  if (improvementTips.length === 0 && score < 85) {
    improvementTips.push('Upload an updated resume with more specific project skills to sharpen scores');
  }

  return {
    jobId: job.id,
    score,
    band: bandFor(score),
    matchedSkills,
    missingSkills: missingSkills.slice(0, 8),
    reasons,
    improvementTips: improvementTips.slice(0, 4),
    fresherFriendly,
  };
}
