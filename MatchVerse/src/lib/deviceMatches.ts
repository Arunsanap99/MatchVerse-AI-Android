import { concepts, vector, similarity, relatedSearch } from './concepts';
import { fetchPreferences } from './candidateScreens';
import { eligible, scoreJobMatch, semantic, matchesTerms } from './matchingEngine';
import { getSupabaseClient } from './supabase';
import type { LiveJob } from './jobsData';

export async function deviceCandidate(uid: string) {
  const [r, prefs, config] = await Promise.all([
    getSupabaseClient().from('current_analysis').select('id,parsed_data').eq('user_id', uid).maybeSingle(),
    fetchPreferences(uid),
    getSupabaseClient().from('match_preferences').select('*').maybeSingle(),
  ]);
  if (r.error) throw Error('Resume status unavailable');
  const profile = r.data?.parsed_data;
  if (profile?.validated !== true || profile.analyzed !== true || !Array.isArray(profile.skills) || !profile.skills.length) return null;
  return {
    semanticTie: config.data?.semantic_tiebreak !== false,
    gapThreshold: Number(config.data?.gap_threshold ?? 55),
    resumeId: String(r.data!.id),
    skills: profile.skills as string[],
    education: (profile.education || []) as string[],
    experienceYears: Number(profile.experienceYears) || 0,
    remoteOnly: !!prefs?.remote_only,
    preferredLocations: prefs?.preferred_locations || [],
    targetRoles: prefs?.target_roles || [],
  };
}
let cached: { key: string; until: number; items: LiveJob[] } | undefined;
let scoredCache:
  | { key: string; until: number; items: { job: LiveJob; match: ReturnType<typeof scoreJobMatch>; relevance: number }[] }
  | undefined;
export function invalidateJobCache() {
  cached = undefined;
  scoredCache = undefined;
}
export async function deviceMatches(
  uid: string,
  q: string | undefined,
  offset: number,
  filter?: {
    score: number;
    days: number;
    pay: boolean;
    location?: string;
    kind?: string;
    category?: string;
    hybrid?: boolean;
    remote?: boolean;
  },
) {
  const candidate = await deviceCandidate(uid);
  if (!candidate) return { items: [], total: 0, needsResume: true };
  const baseKey = JSON.stringify([
    uid,
    candidate.resumeId,
    candidate.remoteOnly,
    candidate.experienceYears,
    candidate.preferredLocations,
    candidate.targetRoles,
    candidate.skills.slice(0, 25),
  ]);
  const fullKey = JSON.stringify([baseKey, q || '', filter || null]);
  if (scoredCache && scoredCache.key === fullKey && scoredCache.until > Date.now()) {
    return {
      needsResume: false,
      items: scoredCache.items.slice(offset, offset + 25),
      total: scoredCache.items.length,
    };
  }
  if (!cached || cached.key !== baseKey || cached.until < Date.now()) {
    const nowIso = new Date().toISOString();
    const freshnessCutoffIso = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const buildPage = (start: number, end: number) => {
      let query = getSupabaseClient()
        .from('jobs')
        .select(
          'id,title,minYears:min_years,companyId:company_id,companyName:company_name,company:companies(logo_url,website,careers_url),location,country,remote,skills,sourceId:source_id,sources,postedAt:posted_at,salaryText:salary_text,applyUrl:apply_url,expiresAt:expires_at,employmentType:employment_type,experienceLevel:experience_level',
        )
        .eq('status', 'published')
        .or('expires_at.is.null,expires_at.gt.' + nowIso)
        .gte('posted_at', freshnessCutoffIso);
      if (candidate.remoteOnly) query = query.eq('remote', true);
      return query
        .order('posted_at', { ascending: false, nullsFirst: false })
        .range(start, end);
    };
    const items: LiveJob[] = [];
    for (const [s, e] of [[0, 499], [500, 999]] as const) {
      const r = await buildPage(s, e);
      if (r.error) throw Error(r.error.message);
      for (const row of r.data as unknown as LiveJob[]) {
        items.push({ ...row, descriptionText: '' });
      }
      if (r.data.length < 500) break;
    }
    cached = { key: baseKey, items, until: Date.now() + 300_000 };
  }
  const interest = vector([...candidate.skills, ...candidate.targetRoles].join(' '));
  const terms = semantic(q || '')
    .split(' ')
    .filter(Boolean);
  const MIN_MEANINGFUL_MATCH_SCORE = 60;
  const SENIOR_TITLE_RE = /\b(senior|sr\.?|staff|principal|lead|architect|director|vp|vice president|head of|manager|engineering manager)\b/i;
  const isFresherCandidate = candidate.experienceYears <= 1;
  const items = cached.items
    .filter((j) => {
      if (j.expiresAt && Date.parse(j.expiresAt) <= Date.now()) return false;
      if (isFresherCandidate && (SENIOR_TITLE_RE.test(j.title || '') || (j.minYears ?? 0) >= 3)) {
        return false;
      }
      if (
        !eligible(
          candidate.experienceYears,
          candidate.remoteOnly,
          j.remote,
          j.descriptionText || '',
          [j.title, j.experienceLevel].join(' '),
          candidate.education,
          j.minYears || 0,
        )
      )
        return false;
      if (filter) {
        if (filter.category === 'Design & Product' && !/design|product|ux|ui\b/i.test(j.title)) return false;
        if (
          filter.category === 'AI & Engineering' &&
          !/engineer|developer|machine learning|data scientist|\bai\b/i.test(j.title)
        )
          return false;
        if (filter.hybrid && !/hybrid/i.test([j.location, j.employmentType, j.title].join(' '))) return false;
        if (filter.remote && !j.remote) return false;
        if (filter.location && !j.location?.toLowerCase().includes(filter.location.toLowerCase()))
          return false;
        if (filter.pay && !j.salaryText) return false;
        if (filter.days && (!j.postedAt || Date.parse(j.postedAt) < Date.now() - filter.days * 86400000))
          return false;
        if (
          filter.kind &&
          !(j.employmentType || '')
            .replace(/[^a-z]/gi, '')
            .toLowerCase()
            .includes(filter.kind)
        )
          return false;
      }
      return (
        matchesTerms(terms, j) ||
        (candidate.semanticTie &&
          relatedSearch(
            terms,
            [j.title, j.companyName, j.location, ...j.skills, j.remote ? 'remote' : ''].join(' '),
            [j.title, ...j.skills].join(' '),
          ))
      );
    })
    .map((job) => {
      const match = scoreJobMatch(candidate, job);
      const context = similarity(interest, concepts([job.title, ...job.skills].join(' ')));
      if (candidate.semanticTie && context.common.length)
        match.reasons.push('Related field: ' + context.common.join(', '));
      return { job, match, relevance: candidate.semanticTie ? Math.round(100 * context.score) : 0 };
    })
    .filter((x) => {
      const floor = filter && filter.score > 0 ? filter.score : q ? 0 : MIN_MEANINGFUL_MATCH_SCORE;
      return x.match.score >= floor;
    })
    .sort(
      (a, b) =>
        b.match.score - a.match.score ||
        b.relevance - a.relevance ||
        Number(/india|bengaluru|mumbai|hyderabad|pune|delhi/i.test(b.job.location || '')) -
          Number(/india|bengaluru|mumbai|hyderabad|pune|delhi/i.test(a.job.location || '')),
    );
  if (!offset && !q && !filter) {
    const key = JSON.stringify([
      candidate.resumeId,
      candidate.preferredLocations,
      candidate.targetRoles,
      candidate.remoteOnly,
      candidate.semanticTie,
    ]);
    const saved = await getSupabaseClient()
      .from('resume_match_cache')
      .upsert({
        user_id: uid,
        resume_id: candidate.resumeId,
        context_key: key,
        results: items.map((x) => [x.job.id, x.match.score]),
        created_at: new Date().toISOString(),
      });
    if (saved.error) throw Error('Match results could not be saved. Retry after reconnecting.');
  }
  scoredCache = { key: fullKey, until: Date.now() + 300_000, items };
  return { needsResume: false, items: items.slice(offset, offset + 25), total: items.length };
}

export async function careerPlan(uid: string) {
  const result = await deviceMatches(uid, undefined, 0);
  if (result.needsResume) return null;
  const person = await deviceCandidate(uid);
  if (!person) return null;
  const jobs = cached?.items.filter((j) => !j.expiresAt || Date.parse(j.expiresAt) > Date.now()) || [];
  let experience = 0,
    education = 0;
  for (const j of jobs) {
    const title = j.title + ' ' + (j.experienceLevel || '');
    if (
      !eligible(
        person.experienceYears,
        false,
        j.remote,
        j.descriptionText || '',
        title,
        ['Bachelor Master PhD'],
        j.minYears || 0,
      )
    )
      experience++;
    else if (
      !eligible(
        person.experienceYears,
        false,
        j.remote,
        j.descriptionText || '',
        title,
        person.education,
        j.minYears || 0,
      )
    )
      education++;
  }
  const target = vector([...person.targetRoles, ...person.skills].join(' '));
  const other = jobs
    .map((job) => ({
      job,
      related: similarity(target, concepts([job.title, ...job.skills].join(' '))).score,
    }))
    .filter((x) => x.related > 0)
    .sort((a, b) => b.related - a.related);
  const sample = result.items.length
    ? result.items
    : other.slice(0, 20).map(({ job }) => ({ job, match: scoreJobMatch(person, job) }));
  const counts = new Map<string, number>();
  for (const x of sample)
    for (const skill of x.match.missingSkills)
      if (skill.length <= 70) counts.set(skill, 1 + (counts.get(skill) || 0));
  const roles = sample
    .filter((x, i) => sample.findIndex((y) => y.job.title === x.job.title) === i)
    .slice(0, 3)
    .map((x) => x.job);
  return {
    total: result.total,
    low: (result.items[0]?.match.score ?? 0) < person.gapThreshold,
    experience,
    education,
    sample: sample.length,
    roles,
    role: person.targetRoles[0] || roles[0]?.title || 'your target role',
    skills: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3),
  };
}
