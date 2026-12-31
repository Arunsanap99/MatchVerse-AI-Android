import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { deviceCandidate } from './deviceMatches';
import { eligible, scoreJobMatch, type JobMatchTarget } from './matchingEngine';

type Candidate = NonNullable<Awaited<ReturnType<typeof deviceCandidate>>>;
type Target = JobMatchTarget & { id?: string; minYears?: number; expiresAt?: string | null };

const MAX_SCORE_CACHE = 2000;

export function useCardMatch(uid?: string) {
  const [state, setState] = useState<{ uid: string; candidate: Candidate } | null>(null);
  const scoreCacheRef = useRef<Map<string, number | null>>(new Map());
  const candidateKeyRef = useRef<string>('');

  useFocusEffect(
    useCallback(() => {
      let active = true;
      if (!uid) {
        scoreCacheRef.current.clear();
        candidateKeyRef.current = '';
        setState(null);
        return () => {
          active = false;
        };
      }
      void deviceCandidate(uid)
        .then((candidate) => {
          if (!active || !candidate) return;
          const nextKey = `${uid}:${candidate.experienceYears}:${candidate.remoteOnly}:${candidate.education.join(',')}:${candidate.skills.length}`;
          if (candidateKeyRef.current !== nextKey) {
            scoreCacheRef.current.clear();
            candidateKeyRef.current = nextKey;
          }
          setState((prev) => (prev && prev.uid === uid && candidateKeyRef.current === nextKey ? prev : { uid, candidate }));
        })
        .catch(() => {});
      return () => {
        active = false;
      };
    }, [uid]),
  );

  const candidate = state && state.uid === uid ? state.candidate : null;
  return useCallback(
    (job: Target) => {
      if (!candidate) return null;
      if (job.expiresAt && Date.parse(job.expiresAt) <= Date.now()) return null;
      const cacheKey = job.id ? `${candidateKeyRef.current}:${job.id}` : '';
      if (cacheKey && scoreCacheRef.current.has(cacheKey)) {
        return scoreCacheRef.current.get(cacheKey) ?? null;
      }
      if (
        !eligible(
          candidate.experienceYears,
          candidate.remoteOnly,
          job.remote,
          job.descriptionText || '',
          [job.title, job.experienceLevel].join(' '),
          candidate.education,
          job.minYears || 0,
        )
      ) {
        if (cacheKey) {
          if (scoreCacheRef.current.size >= MAX_SCORE_CACHE) scoreCacheRef.current.clear();
          scoreCacheRef.current.set(cacheKey, null);
        }
        return null;
      }
      const result = scoreJobMatch(candidate, job);
      const score = result.matchedSkills.length ? result.score : null;
      if (cacheKey) {
        if (scoreCacheRef.current.size >= MAX_SCORE_CACHE) scoreCacheRef.current.clear();
        scoreCacheRef.current.set(cacheKey, score);
      }
      return score;
    },
    [candidate],
  );
}
