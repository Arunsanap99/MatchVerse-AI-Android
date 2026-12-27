import type { NormalizedJob } from './types.js';

const SOURCE_PRIORITY: Record<string, number> = {
  greenhouse: 100,
  lever: 100,
  ashby: 100,
  workable: 95,
  smartrecruiters: 95,
  turbohire: 95,
  oracle_cloud: 90,
  successfactors: 90,
  jobscore: 90,
  homerun: 90,
  gupy: 90,
  softgarden: 90,
  join_com: 90,
  factorial: 90,
  remotive: 70,
  arbeitnow: 70,
  himalayas: 70,
  jobicy: 70,
};

function priorityOf(sourceId: string): number {
  return SOURCE_PRIORITY[sourceId] ?? 50;
}

/**
 * Collapses duplicate postings sharing the same canonicalKey into one record
 * while preserving all apply/source links in `sources[]`.
 * Prefers direct ATS postings over aggregator listings for primary applyUrl/description.
 */
export function deduplicateJobs(jobs: NormalizedJob[]): NormalizedJob[] {
  const map = new Map<string, NormalizedJob>();

  for (const job of jobs) {
    const existing = map.get(job.canonicalKey);
    if (!existing) {
      map.set(job.canonicalKey, {
        ...job,
        sources: [...job.sources],
        skills: [...job.skills],
      });
      continue;
    }

    const preferIncoming = priorityOf(job.sourceId) > priorityOf(existing.sourceId);
    const seenUrls = new Set(existing.sources.map((s) => s.applyUrl.toLowerCase()));
    const mergedSources = [...existing.sources];
    for (const ref of job.sources) {
      if (!seenUrls.has(ref.applyUrl.toLowerCase())) {
        mergedSources.push(ref);
        seenUrls.add(ref.applyUrl.toLowerCase());
      }
    }

    const mergedSkills = Array.from(new Set([...existing.skills, ...job.skills])).slice(0, 30);

    map.set(job.canonicalKey, {
      ...(preferIncoming ? job : existing),
      fingerprint: existing.fingerprint,
      sources: mergedSources,
      skills: mergedSkills,
      descriptionText:
        (preferIncoming ? job.descriptionText : existing.descriptionText) ||
        existing.descriptionText ||
        job.descriptionText,
      salaryText: existing.salaryText || job.salaryText,
      lastSeenAt:
        job.lastSeenAt > existing.lastSeenAt ? job.lastSeenAt : existing.lastSeenAt,
    });
  }

  return Array.from(map.values());
}
