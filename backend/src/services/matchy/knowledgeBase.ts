export type MatchyTopic =
  | 'resume'
  | 'matches'
  | 'jobs'
  | 'applications'
  | 'interview'
  | 'login'
  | 'support';

export interface KnowledgeEntry {
  id: string;
  topic: string;
  category: MatchyTopic;
  keywords: string[];
  answer: string;
  version: string;
  enabled: boolean;
}

export const KNOWLEDGE_VERSION = '2026-12-28.1';
export const DEFAULT_SUPPORT_EMAIL = 'matchverseai.support@gmail.com';

/**
 * Reviewed, versioned knowledge base grounded strictly in implemented MatchVerse features.
 * Keep in sync when features, routes, policies, or contact details change.
 */
export const CORE_KNOWLEDGE_BASE: KnowledgeEntry[] = [
  {
    id: 'auth-login-otp',
    topic: 'Login OTP email password',
    category: 'login',
    keywords: ['login', 'sign in', 'otp', 'code', 'email', 'password', 'forgot', 'resend', 'spam', 'oauth', 'google'],
    answer:
      'Use your registered email or Google sign-in. For OTP issues, check your spam folder, wait for the resend timer, and enter only the newest code. Use Forgot Password to reset your password. Never share your OTP or password in chat.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'auth-account-deletion',
    topic: 'Account deletion and privacy controls',
    category: 'login',
    keywords: ['delete', 'account', 'privacy', 'data', 'policy', 'terms', 'consent', 'cloud ai', 'remove'],
    answer:
      'You can review privacy settings and manage account deletion from Settings and Security. Matchy cloud AI requires your explicit toggle consent; passwords, OTPs, links, and personal contact details are blocked before sending to AI providers.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'resume-upload-parsing',
    topic: 'Resume upload OCR skills',
    category: 'resume',
    keywords: ['resume', 'cv', 'upload', 'pdf', 'docx', 'parse', 'ocr', 'scan', 'skills', 'extract', 'unreadable', '5 mb'],
    answer:
      'Open Upload Resume to select a readable PDF or DOCX (max 5 MB). MatchVerse validates that the document is a resume and extracts skills, experience, education, and projects. If scanning fails, export a text-based PDF instead of a scanned image. Never paste your full resume or personal contact details into chat.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'jobs-discovery-filters',
    topic: 'Job search filters salary',
    category: 'jobs',
    keywords: ['jobs', 'search', 'filter', 'tech', 'non-tech', 'fresher', 'internship', 'experienced', 'remote', 'campus', 'off-campus', 'region', 'india', 'international'],
    answer:
      'Browse verified openings in the Jobs tab using categories (Latest Hiring, Tech, Non-Tech, Freshers, Internships, Experienced, Remote, Campus, Off-Campus) and region filters (All Regions, India, International, Remote). Always apply using the official employer link on the job details page.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'jobs-salary-inr',
    topic: 'Salary INR conversion and original currency',
    category: 'jobs',
    keywords: ['salary', 'inr', 'rupee', 'currency', 'convert', 'usd', 'eur', 'gbp', 'cad', 'exchange rate', 'approximate', 'stipend', 'lpa', 'pay'],
    answer:
      'All disclosed salaries are displayed in INR using Indian digit grouping (e.g., ₹70,00,000 – ₹1,00,00,000 / year). Foreign currencies are converted using cached reference exchange rates (ECB/Frankfurter + ExchangeRate-API) and clearly marked as approximate, while Job Details preserves the original currency, range, and payment period. Missing salaries are never invented.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'jobs-company-overview',
    topic: 'Company logos and Company Overview',
    category: 'jobs',
    keywords: ['company', 'logo', 'about', 'overview', 'hq', 'headquarters', 'founded', 'employees', 'website', 'linkedin', 'careers'],
    answer:
      'Job Details includes verified company branding and an About Company overview covering description, industry, headquarters, founded year, employee size, company type, website, careers page, LinkedIn profile, and other active roles from the same employer. Fields without verified data are hidden instead of guessed. When no authentic logo is available, a clean letter tile is shown.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'ai-matching-scores',
    topic: 'Score match eligibility',
    category: 'matches',
    keywords: ['match', 'score', 'why', 'eligibility', 'skill gap', 'missing', 'learning', 'roadmap', 'percentage', 'fit', 'resume'],
    answer:
      'Match scores compare your analyzed resume skills, experience years, degree eligibility, target roles, and location/remote preferences against each published job. Scores are guidance only, not employer decisions. Open AI Match Insights on any job or visit Learning to review missing skills and practical next steps.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'saved-and-applications',
    topic: 'Applications status tracking',
    category: 'applications',
    keywords: ['application', 'applied', 'tracker', 'status', 'saved', 'bookmark', 'screening', 'interview', 'offer', 'rejected', 'withdrawn'],
    answer:
      'Saved Jobs stores bookmarked active listings so you can revisit them quickly. Applications tracks statuses you record (saved, applied, screening, interview, offer, rejected, withdrawn). Only the employer can confirm official selection decisions.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'interview-prep',
    topic: 'Interview preparation reminders',
    category: 'interview',
    keywords: ['interview', 'prep', 'questions', 'schedule', 'reminder', 'technical', 'hr', 'round', 'meeting'],
    answer:
      'Open Interview Prep to generate 10 personalized questions across Technical, HR, Resume, Project, and Role categories, and track upcoming interview rounds with reminders. Make sure notification permissions are enabled on your device for alerts.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'billing-subscriptions-coupons',
    topic: 'Subscriptions pricing payments coupons',
    category: 'support',
    keywords: ['subscription', 'plan', 'pricing', 'payment', 'razorpay', 'coupon', 'discount', 'offer', 'refund', 'invoice', 'failed', 'test mode', 'live'],
    answer:
      'MatchVerse uses Razorpay for billing. Subscriptions and orders show live payment status in your account. If a coupon does not apply, check its spelling, expiry date, active status, and eligible plan. If a payment fails or remains pending, open a support ticket with your order date (never share card numbers or UPI PINs).',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'notifications-preferences',
    topic: 'Notifications and job preferences',
    category: 'support',
    keywords: ['notification', 'alert', 'push', 'preference', 'remote only', 'location', 'target role', 'min salary'],
    answer:
      'Customize target roles, preferred locations, remote-only toggle, employment types, minimum salary, job alerts, and interview reminders in Preferences and Settings. Push notifications require Android notification permission.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'app-updates-ota-apk',
    topic: 'App updates APK OTA versions',
    category: 'support',
    keywords: ['update', 'apk', 'ota', 'version', 'latest', 'download', 'install', 'runtime', 'sha256', 'release'],
    answer:
      'MatchVerse supports runtime-checked OTA updates for compatible JS fixes and verified HTTPS APK updates (checked with SHA-256) in App Update. If an update does not apply, check your internet connection, installed app version, and reopen App Update.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'support-tickets-reporting',
    topic: 'Customer support bugs feedback fake jobs',
    category: 'support',
    keywords: ['support', 'help', 'ticket', 'bug', 'feedback', 'fake', 'scam', 'report', 'contact', 'email', 'human', 'escalate'],
    answer:
      'You can report bugs, send feedback, or flag suspicious/fake jobs via Help & Support (or Report this job inside Job Details). You can also email official support at matchverseai.support@gmail.com. Matchy can draft a support ticket from our conversation and will only submit it after your explicit confirmation.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
  {
    id: 'troubleshooting-common',
    topic: 'Troubleshooting loading errors login',
    category: 'support',
    keywords: ['error', 'loading', 'timeout', 'slow', 'crash', 'blank', 'failed', 'retry', 'connection', 'network'],
    answer:
      'For loading or connection issues: (1) check Wi-Fi/mobile data, (2) pull to refresh, (3) clear overly broad search filters, (4) ensure your app is up to date in App Update, and (5) sign out and back in if auth tokens expired. If the issue persists, confirm a support ticket so the team can investigate.',
    version: KNOWLEDGE_VERSION,
    enabled: true,
  },
];

const STOPWORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'her', 'was', 'one', 'our',
  'out', 'has', 'had', 'how', 'why', 'what', 'when', 'where', 'who', 'which', 'with', 'this',
  'that', 'from', 'have', 'been', 'will', 'your', 'more', 'show', 'tell', 'give', 'about',
  'mein', 'hai', 'kya', 'kaise', 'kyu', 'mera', 'meri', 'mujhe', 'karo', 'karen', 'aahe',
  'kase', 'majha', 'majhi', 'sang',
]);

export function tokenizeQuery(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f+#.]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w))
    .slice(0, 24);
}

/**
 * Hybrid lexical + keyword + category retrieval merging reviewed core KB with DB overrides/additions.
 */
export function retrieveKnowledge(
  query: string,
  options?: {
    dbNotes?: { topic: string; answer: string; category?: string; keywords?: string[]; enabled?: boolean }[];
    topicHint?: MatchyTopic;
    limit?: number;
  },
): { topic: string; category: string; answer: string; score: number; source: 'core' | 'db' }[] {
  const tokens = tokenizeQuery(query);
  const qLower = query.toLowerCase();
  const limit = Math.min(8, Math.max(1, options?.limit ?? 5));

  const merged: { topic: string; category: string; answer: string; keywords: string[]; source: 'core' | 'db' }[] = [];
  const seenTopics = new Set<string>();

  for (const row of options?.dbNotes ?? []) {
    if (row.enabled === false) continue;
    const tKey = row.topic.trim().toLowerCase();
    seenTopics.add(tKey);
    merged.push({
      topic: row.topic,
      category: row.category || 'support',
      answer: row.answer,
      keywords: Array.isArray(row.keywords) ? row.keywords.map((k) => k.toLowerCase()) : [],
      source: 'db',
    });
  }

  for (const entry of CORE_KNOWLEDGE_BASE) {
    if (!entry.enabled) continue;
    const tKey = entry.topic.trim().toLowerCase();
    if (seenTopics.has(tKey)) continue;
    merged.push({
      topic: entry.topic,
      category: entry.category,
      answer: entry.answer,
      keywords: entry.keywords,
      source: 'core',
    });
  }

  const scored = merged.map((item) => {
    const topicLower = item.topic.toLowerCase();
    const answerLower = item.answer.toLowerCase();
    let score = 0;

    if (options?.topicHint && item.category === options.topicHint) score += 2;
    if (item.source === 'db') score += 0.5;

    for (const kw of item.keywords) {
      if (qLower.includes(kw)) score += 4;
    }

    for (const token of tokens) {
      if (topicLower.includes(token)) score += 3;
      if (item.keywords.some((k) => k.includes(token) || token.includes(k))) score += 2.5;
      if (answerLower.includes(token)) score += 1;
    }

    return {
      topic: item.topic,
      category: item.category,
      answer: item.answer,
      score,
      source: item.source,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}
