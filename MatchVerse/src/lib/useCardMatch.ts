import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { deviceCandidate } from './deviceMatches';
import { eligible, scoreJobMatch, type JobMatchTarget } from './matchingEngine';

type Candidate = NonNullable<Awaited<ReturnType<typeof deviceCandidate>>>;
type Target = JobMatchTarget & { minYears?: number; expiresAt?: string | null };

export function useCardMatch(uid?: string) {
  const [state, setState] = useState<{ uid: string; candidate: Candidate } | null>(null);
  useFocusEffect(useCallback(() => {
    let active = true;
    setState(null);
    if (uid) {
      void deviceCandidate(uid).then(candidate => {
        if (active && candidate) setState({ uid, candidate });
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [uid]));
  const candidate = state && state.uid === uid ? state.candidate : null;
  return useCallback((job: Target) => {
    if (!candidate || (job.expiresAt && Date.parse(job.expiresAt) <= Date.now())) return null;
    if (!eligible(candidate.experienceYears, candidate.remoteOnly, job.remote, job.descriptionText || '',
      [job.title, job.experienceLevel].join(' '), candidate.education, job.minYears || 0)) return null;
    const result = scoreJobMatch(candidate, job);
    return result.matchedSkills.length ? result.score : null;
  }, [candidate]);
}
