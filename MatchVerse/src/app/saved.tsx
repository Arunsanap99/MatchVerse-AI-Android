import { useCardMatch } from '@/lib/useCardMatch';
import { MatchPill } from '@/components/mv/Primitives';
import { SalaryLabel } from '@/components/mv/SalaryLabel';
import { Text } from '@/components/mv/Typography';
import { ui, Choices, Mark } from '@/components/mv/Guide';
import { router } from 'expo-router';
import { Bookmark, Trash2 } from 'lucide-react-native';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { BottomNav } from '@/components/mv/BottomNav';

import { COLORS } from '@/constants/mockData';
import { listSavedJobs, unsaveJobForUser, type SavedJobItem } from '@/lib/candidateData';
import { resolveApplyTarget } from '@/lib/directApply';
import { verifiedJobUrl, formatRelativeDate } from '@/lib/jobsData';
import { useAuth } from '@/providers/AuthProvider';

function renderMatch(score: number | null) {
  return score === null ? null : <MatchPill label={score + '% Match'} />;
}

export default function SavedJobsScreen() {
  const { user } = useAuth();
  const cardMatch = useCardMatch(user?.id);
  const [tab, choose] = useState(0);
  const [items, setItems] = useState<SavedJobItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removingIds, setRemovingIds] = useState<string[]>([]);

  const load = useCallback(
    async (refresh = false) => {
      if (!user) {
        setItems([]);
        setLoading(false);
        return;
      }
      if (refresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        setItems(await listSavedJobs(user.id));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load saved jobs.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [user],
  );

  useEffect(() => {
    const initial = setTimeout(() => void load(false), 0);
    return () => clearTimeout(initial);
  }, [load]);

  const handleRemove = (jobId: string, title?: string) => {
    if (!user || removingIds.includes(jobId)) return;
    Alert.alert('Remove saved job?', `Remove "${title ?? 'this job'}" from your saved list?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setRemovingIds((ids) => [...ids, jobId]);
            try {
              await unsaveJobForUser(user.id, jobId);
              setItems((prev) => prev.filter((x) => x.job_id !== jobId));
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Unable to remove saved job.');
            } finally {
              setRemovingIds((ids) => ids.filter((x) => x !== jobId));
            }
          })();
        },
      },
    ]);
  };

  const companies = [...new Set(items.flatMap((x) => (x.jobs ? [x.jobs.company_name] : [])))];
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BackHeader title="Saved Jobs & Matches" />
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
      >
        <Choices
          labels={['Jobs (' + items.length + ')', 'Companies (' + companies.length + ')']}
          index={tab}
          onChange={choose}
        />
        {error ? <Text style={styles.err}>{error}</Text> : null}
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={COLORS.blue} size="large" />
          </View>
        ) : items.length === 0 ? (
          <View style={styles.center}>
            <Bookmark size={28} color={COLORS.slateText} />
            <Text style={styles.emptyTitle}>No saved jobs yet</Text>
            <Text style={styles.sub}>Bookmark roles in Matches to revisit them here.</Text>
            <Pressable style={styles.cta} onPress={() => router.push('/jobs')}>
              <Text style={styles.ctaText}>Browse Live Jobs</Text>
            </Pressable>
          </View>
        ) : tab === 1 ? (
          <>
            <Text style={ui.title}>Companies in saved jobs</Text>
            {companies.map((name) => {
              const sample = items.find((x) => x.jobs?.company_name === name)?.jobs;
              return (
                <Pressable
                  key={name}
                  style={[ui.box, ui.row]}
                  onPress={() => router.push({ pathname: '/jobs', params: { q: name } })}
                >
                  <Mark
                    name={name}
                    companyId={sample?.company_id}
                    applyUrl={sample?.apply_url}
                    company={sample?.company}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={ui.title}>{name}</Text>
                    <Text style={ui.muted}>
                      {items.filter((x) => x.jobs?.company_name === name).length} saved
                    </Text>
                  </View>
                  <Text style={ui.link}>View roles</Text>
                </Pressable>
              );
            })}
          </>
        ) : (
          items.map((item) => {
            const job = item.jobs;
            if (!job)
              return (
                <View key={item.id} style={styles.card}>
                  <Text>Listing unavailable</Text>
                  <Pressable onPress={() => handleRemove(item.job_id)}>
                    <Text style={{ color: COLORS.redText }}>Remove bookmark</Text>
                  </Pressable>
                </View>
              );
            const target = resolveApplyTarget({
              applyUrl: job.apply_url,
              jobDetailsUrl: job.sources?.[0]?.jobDetailsUrl,
              companyWebsiteUrl: job.sources?.[0]?.companyWebsiteUrl,
              companyCareersUrl: job.sources?.[0]?.companyCareersUrl,
              applyUrlKind: job.apply_url_kind ?? job.sources?.[0]?.applyUrlKind,
              expiresAt: job.expires_at,
              company: job.company,
            });
            return (
              <Pressable key={item.id} style={styles.card} onPress={() => router.push(`/job/${job.id}`)}>
                <View style={styles.row}>
                  <Mark
                    name={job.company_name}
                    companyId={job.company_id}
                    applyUrl={job.apply_url}
                    company={job.company}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.title}>{job.title}</Text>
                    <Text style={styles.sub}>
                      {job.company_name} • {job.remote ? 'Remote' : job.location || 'Unspecified'}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Remove saved job"
                    disabled={removingIds.includes(job.id)}
                    onPress={() => handleRemove(job.id, job.title)}
                    hitSlop={8}
                    style={{ padding: 4, opacity: removingIds.includes(job.id) ? 0.4 : 1 }}
                  >
                    <Trash2 size={17} color={COLORS.redText} />
                  </Pressable>
                </View>
                {job.status === 'published' && renderMatch(cardMatch({ id: job.id, title: job.title, companyName: job.company_name, location: job.location,
                  remote: job.remote, skills: job.skills || [], experienceLevel: job.experience_level, minYears: job.min_years || 0, expiresAt: job.expires_at, postedAt: job.posted_at }))}
                <SalaryLabel value={job.salary_text} country={job.country} location={job.location} />
                <View style={styles.footer}>
                  <Text style={styles.meta}>Saved {formatRelativeDate(item.created_at)}</Text>
                  {job.status==='published'&&verifiedJobUrl({companyName:job.company_name,sourceId:job.source_id,applyUrl:job.apply_url,applyUrlKind:job.apply_url_kind,expiresAt:job.expires_at})&&target.kind!=='unavailable'?(<Pressable
                    onPress={() => router.push(('/apply/' + job.id) as never)}
                    hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                    style={{
                      minHeight: 36,
                      paddingHorizontal: 16,
                      backgroundColor: COLORS.blue,
                      borderRadius: 7,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Text style={{ color: 'white', fontSize: 13.5, fontWeight: '600' }}>{target.label}</Text>
                  </Pressable>):<Text style={{ fontSize: 12, color: '#64748B' }}>Direct application link unavailable</Text>}
                </View>
              </Pressable>
            );
          })
        )}
      </ScrollView>
      <BottomNav active="profile" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  scroll: { padding: 16, gap: 12, paddingBottom: 28 },
  center: { alignItems: 'center', justifyContent: 'center', paddingVertical: 48, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '800', color: COLORS.navy },
  sub: { fontSize: 12.5, color: COLORS.slateText, textAlign: 'center' },
  err: { fontSize: 12.5, color: COLORS.redText },
  cta: {
    backgroundColor: COLORS.blue,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
    marginTop: 6,
  },
  ctaText: { color: COLORS.white, fontWeight: '700', fontSize: 13 },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 10,
    elevation: 1,
    shadowColor: '#0F172A',
    shadowOpacity: 0.045,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    padding: 14,
    gap: 8,
  },
  row: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  title: { fontSize: 14.5, fontWeight: '700', color: COLORS.navy },
  footer: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  meta: { fontSize: 11.5, color: COLORS.slateText },
  actions: { flexDirection: 'row', gap: 14, alignItems: 'center' },
});
