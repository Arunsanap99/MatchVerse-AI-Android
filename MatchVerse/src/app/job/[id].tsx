import { CompanyOverviewSection } from '@/components/mv/CompanyOverviewSection';
import { SalaryLabel } from '@/components/mv/SalaryLabel';
import { Text } from '@/components/mv/Typography';
import { cleanPosting } from '@/components/mv/cleanPosting';
import { ui, Meter, Tags, Mark } from '@/components/mv/Guide';
import { fetchCompanyById, type Company } from '@/lib/candidateScreens';
import type { ExplainableMatchResult } from '@/lib/matchingEngine';
import { deviceCandidate } from '@/lib/deviceMatches';
import { eligible,scoreJobMatch } from '@/lib/matchingEngine';

import { jobActivity, saveJobForUser, unsaveJobForUser, upsertApplication } from '@/lib/candidateData';
import { router, useLocalSearchParams } from 'expo-router';
import { Bookmark, CheckCircle2, Copy, Mail, Phone, Share2 } from 'lucide-react-native';
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { MatchPill, PrimaryButton, StickyFooter } from '@/components/mv/Primitives';
import { COLORS } from '@/constants/mockData';
import { resolveApplyTarget } from '@/lib/directApply';
import { verifiedJobUrl,resolveApplication, fetchPublishedJobById, formatAddedLabel, formatOriginalPostedDate, type LiveJob } from '@/lib/jobsData';
import { useAuth } from '@/providers/AuthProvider';

type Tab = 'Company' | 'AI Insights' | 'Overview' | 'Skills' | 'Sources';

const SOURCE_DISPLAY_NAMES: Record<string, string> = {
  pan_india_discovery: 'PAN India Discovery',
  linkedin_public_search: 'LinkedIn',
  hiredoor: 'HireDoor',
  devsunite: 'DevsUnite',
  oracle_cloud: 'Oracle Cloud',
  smartrecruiters: 'SmartRecruiters',
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  workable: 'Workable',
  workday: 'Workday',
  rippling: 'Rippling',
  successfactors: 'SAP SuccessFactors',
  bamboohr: 'BambooHR',
  recruitee: 'Recruitee',
  arbeitnow: 'Arbeitnow',
  himalayas: 'Himalayas',
  talentd: 'Talentd',
  freshershunt: 'Freshershunt',
  freshersvoice: 'FreshersVoice',
  weekday: 'Weekday',
};

function formatSourceDisplayName(raw?: string | null): string {
  if (!raw || !raw.trim()) return 'Verified';
  const key = raw.trim().toLowerCase();
  if (SOURCE_DISPLAY_NAMES[key]) return SOURCE_DISPLAY_NAMES[key];
  return raw.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function JobDetailScreen() {
  const { user } = useAuth();
  const params = useLocalSearchParams<{ id?: string }>();
  const [markedApplied, setMarkedApplied] = useState(false);
  const [job, setJob] = useState<LiveJob | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [expanded, expand] = useState(false);
  const [tab, setTab] = useState<Tab>('Overview');
  const [activityReady,ready]=useState(false);
  const [saved, setSaved] = useState(false);
  const [fit, setFit] = useState<ExplainableMatchResult>();
  const [company, describe] = useState<Company | null>();
  useEffect(() => {
    let active = true;
    if (job?.companyId)
      void fetchCompanyById(job.companyId)
        .then((c) => {
          if (active) describe(c);
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [job?.companyId]);
  const [analysis, setAnalysis] = useState('Loading match details...');
  useEffect(() => {
    if (!user || !params.id) return;
    let live = true;
    jobActivity(user.id,params.id).then(row=>{
      if(!live)return;
      setSaved(row.saved);setMarkedApplied(row.tracked);ready(true);
    }).catch(()=>{if(live)Alert.alert('Job activity unavailable','Reopen this listing to retry.');});
    Promise.all([deviceCandidate(user.id),fetchPublishedJobById(params.id)]).then(([candidate,j])=>{
       if(!live||!j)return;
       if(!candidate){setAnalysis('Upload and analyze your resume to unlock personalized insights.');return}
       if(!eligible(candidate.experienceYears,candidate.remoteOnly,j.remote,j.descriptionText||'',j.title+' '+(j.experienceLevel||''),candidate.education,j.minYears||0)){setAnalysis('Outside your stated work preferences or experience and degree requirements. Review the employer requirements before applying.');return}
       const m=scoreJobMatch(candidate,j);
        if (live) setFit(m);
        if (live) setAnalysis([m.score + '% match', ...m.reasons, ...m.improvementTips].join('\n\n'));
      })
      .catch(() => {
        if (live) setAnalysis('Match analysis unavailable');
      });
    return () => {
      live = false;
    };
  }, [user, params.id]);



  useEffect(() => {
    const id = typeof params.id === 'string' ? params.id : '';
    let active = true;
    const readJob = async () => {
      await Promise.resolve();
      if (!active) return;
      ready(false);setSaved(false);setMarkedApplied(false);setFit(undefined);describe(null);expand(false);setTab('Overview');setAnalysis(user?.id?'Loading match details...':'Sign in and upload your resume to view matching insights.');
      setJob(null);
      setLoading(true);
      setError(null);
      try {
        if (!id) throw Error('Invalid job link.');
        const result = await fetchPublishedJobById(id);
        if (!active) return;
        setJob(result);
        if (!result) setError('This job is no longer published or has expired.');
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load job.');
      } finally {
        if (active) setLoading(false);
      }
    };
    void readJob();
    return () => {
      active = false;
    };
  }, [params.id, user?.id, retryTick]);

  const [blocked,block]=useState('');
  const applyTarget = job ? resolveApplyTarget(job) : null;
  const canApply = Boolean(job && blocked !== job.id && verifiedJobUrl(job) && applyTarget?.kind !== 'unavailable');
  const handleOpenApply=async()=>{
    if(!job||!canApply)return;
    try{const url=await resolveApplication(job.id);
    if(!url){block(job.id);return Alert.alert('This listing is no longer available.')}
    await Linking.openURL(url)}catch{Alert.alert('Could not verify or open the application. Please retry.')}
  };
  const handleToggleSave = async () => {
    if (!job || !user) {
      Alert.alert('Sign In Required', 'Please sign in to save jobs.');
      return;
    }
    if(!activityReady)return Alert.alert('Wait for saved status or reopen the listing.');
    const next = !saved;
    setSaved(next);
    try {
      if (next) await saveJobForUser(user.id, job.id);
      else await unsaveJobForUser(user.id, job.id);
    } catch {
      setSaved(!next);
      Alert.alert('Error', 'Unable to update saved state.');
    }
  };

  const handleMarkApplied = async () => {
    if (!job || !user) {
      Alert.alert('Sign In Required', 'Please sign in to track applications.');
      return;
    }
    try {
      if(markedApplied)return router.push('/applications');
      await upsertApplication(user.id, job.id, 'applied');
      setMarkedApplied(true);
      Alert.alert('Tracked', 'Marked as Applied in your Applications list.');
    } catch {
      Alert.alert('Check Applications', 'The job may already be tracked. No existing status was overwritten.');
    }
  };

  const handleShare = () => {
    if (!job) return;
    void Share.share({
      message: canApply?`${job.title} at ${job.companyName} — ${job.applyUrl}`:job.title,
    });
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <BackHeader title="Job Details" />
        <View style={styles.center}>
          <ActivityIndicator color={COLORS.blue} size="large" />
        </View>
      </SafeAreaView>
    );
  }

  if (error || !job) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <BackHeader title="Job Details" />
        <View style={styles.center}>
          <Text style={styles.errorTitle}>{error || 'Job not found.'}</Text>
          <PrimaryButton title="Retry" onPress={() => setRetryTick((x) => x + 1)} />
          <PrimaryButton title="Browse Live Jobs" variant="outline" onPress={() => router.replace('/jobs')} />
        </View>
      </SafeAreaView>
    );
  }

  const description = cleanPosting(job.descriptionText);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BackHeader
        title="Job Details"
        right={
          <View style={styles.headerIcons}>
            <Pressable onPress={() => void handleToggleSave()} hitSlop={8}>
              <Bookmark
                size={20}
                color={saved ? COLORS.blue : COLORS.navy}
                fill={saved ? COLORS.blue : 'none'}
              />
            </Pressable>
            <Pressable onPress={handleShare} hitSlop={8}>
              <Share2 size={19} color={COLORS.navy} />
            </Pressable>
          </View>
        }
      />

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.roleCard}>
          <View style={styles.roleTop}>
            <Mark
              name={job.companyName}
              size={48}
              companyId={job.companyId}
              applyUrl={job.applyUrl}
              company={job.company}
            />
            <View style={{ flex: 1 }}>
              <Text style={styles.roleTitle}>{job.title}</Text>
              <Text style={styles.roleSub}>
                {job.companyName} • {job.remote ? 'Remote' : job.location || 'Unspecified'}
              </Text>
            </View>
          </View>
          <View style={{ alignSelf: 'flex-start', marginTop: 6 }}>
            <MatchPill label={fit ? fit.score + '% Match' : formatSourceDisplayName(job.sourceId)} />
          </View>

          <SalaryLabel value={job.salaryText} country={job.country} location={job.location} showDetails />
          <Text style={styles.meta}>
            {[
              job.employmentType ? job.employmentType.replace(/[_-]+/g, ' ') : '',
              job.experienceLevel ? job.experienceLevel.replace(/[_-]+/g, ' ') : '',
              job.minYears && job.minYears > 0 ? `${job.minYears}+ yrs` : '',
              job.remote ? 'Remote' : job.location ? '' : 'Onsite / Hybrid',
              formatAddedLabel(job),
              formatOriginalPostedDate(job),
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </View>

        <View style={styles.tabs}>
          {(['Overview', 'Skills', 'Company', 'AI Insights'] as Tab[]).map((t) => {
            const active = t === tab;
            return (
              <Pressable
                key={t}
                style={[styles.tabBtn, active && styles.tabBtnActive]}
                onPress={() => setTab(t)}
              >
                <Text style={[styles.tabText, active && styles.tabTextActive]}>
                  {t === 'Skills' ? 'Requirements' : t === 'AI Insights' ? 'AI Match Insights' : t}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {tab === 'Company' && (
          <View style={styles.sectionWrap}>
            <CompanyOverviewSection
              job={job}
              fallbackIndustry={company?.industry}
              fallbackLocation={company?.location}
              fallbackWebsite={applyTarget?.companyWebsiteUrl || company?.website}
            />
            {(applyTarget?.companyWebsiteUrl || company?.website || applyTarget?.companyCareersUrl || company?.careers_url) && (
              <View style={{ gap: 8 }}>
                <Text style={ui.title}>Official Links</Text>
                {(applyTarget?.companyWebsiteUrl || company?.website)?.startsWith('https://') && (
                  <Pressable onPress={() => void Linking.openURL((applyTarget?.companyWebsiteUrl || company?.website)!)}>
                    <Text style={ui.link}>Official Company Website ↗</Text>
                  </Pressable>
                )}
                {(applyTarget?.companyCareersUrl || company?.careers_url)?.startsWith('https://') && (
                  <Pressable onPress={() => void Linking.openURL((applyTarget?.companyCareersUrl || company?.careers_url)!)}>
                    <Text style={ui.link}>Company Careers Page ↗</Text>
                  </Pressable>
                )}
              </View>
            )}
            {job.companyId && (
              <PrimaryButton
                title="View Full Company Profile"
                variant="outline"
                onPress={() => router.push(('/company/' + job.companyId) as import('expo-router').Href)}
              />
            )}
          </View>
        )}
        {tab === 'AI Insights' &&
          (fit ? (
            <>
              <View style={[ui.box, ui.row]}>
                <View
                  style={{
                    width: 64,
                    height: 64,
                    borderWidth: 5,
                    borderColor: COLORS.teal,
                    borderRadius: 34,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text style={ui.title}>{fit.score}%</Text>
                </View>
                <Text style={ui.heading}>Profile Fit</Text>
              </View>
              <View style={ui.box}>
                <Text style={ui.title}>Score Breakdown</Text>
                <Meter label="Overall match" score={fit.score} />
                {fit.matchedSkills.length + fit.missingSkills.length > 0 && (
                  <Meter
                    label="Skills alignment"
                    score={Math.round(
                      (100 * fit.matchedSkills.length) /
                        (fit.matchedSkills.length + fit.missingSkills.length),
                    )}
                  />
                )}
                {fit.reasons.map((x) => (
                  <Text style={ui.muted} key={x}>
                    {x}
                  </Text>
                ))}
              </View>
              <View style={ui.box}>
                <Text style={ui.title}>Keyword Match</Text>
                <Tags green items={fit.matchedSkills} />
                {fit.missingSkills.length > 0 && (
                  <>
                    <Text style={ui.muted}>Skills to develop</Text>
                    <Tags items={fit.missingSkills} />
                  </>
                )}
              </View>
              {fit.improvementTips.map((x) => (
                <Text
                  key={x}
                  style={[ui.muted, { backgroundColor: COLORS.blueSoft, padding: 14, borderRadius: 10 }]}
                >
                  {x}
                </Text>
              ))}
            </>
          ) : (
            <Text style={styles.body}>{analysis}</Text>
          ))}
        {tab === 'Overview' && (
          <View style={styles.sectionWrap}>
            <Text style={styles.sectionTitle}>About the Role</Text>
            <Text style={styles.body} numberOfLines={expanded ? undefined : 6}>
              {description || 'View full job description on the employer application page.'}
            </Text>
            {description.length > 260 && (
              <Pressable onPress={() => expand(!expanded)}>
                <Text style={ui.link}>{expanded ? 'Show less' : 'Read full description'}</Text>
              </Pressable>
            )}
            {job.skills.length > 0 && (
              <>
                <Text style={ui.title}>Key Requirements</Text>
                {job.skills.slice(0, 6).map((skill) => (
                  <View key={skill} style={ui.row}>
                    <CheckCircle2 size={16} color={COLORS.slateDark} />
                    <Text style={styles.body}>{skill}</Text>
                  </View>
                ))}
              </>
            )}
            {fit && (
              <View style={ui.box}>
                <Text style={ui.title}>AI Match Breakdown</Text>
                <Meter label="Profile alignment" score={fit.score} />
                <Tags items={fit.matchedSkills} green />
                <Pressable onPress={() => setTab('AI Insights')}>
                  <Text style={ui.link}>View AI Match Insights</Text>
                </Pressable>
              </View>
            )}
            {(job.recruitmentEmail || job.recruitmentPhone) && (
              <View style={[ui.box, { gap: 10 }]}>
                <Text style={styles.sectionTitle}>Recruitment Contact</Text>
                {!!job.recruitmentEmail && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <Text style={[styles.body, { flex: 1 }]} numberOfLines={1}>{job.recruitmentEmail}</Text>
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Email HR"
                        onPress={() => void Linking.openURL(`mailto:${job.recruitmentEmail}`).catch(() => Alert.alert('Unable to open mail app.'))}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: COLORS.blue, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 7 }}
                      >
                        <Mail size={13} color="#FFFFFF" />
                        <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '600' }}>Email HR</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Copy email"
                        onPress={() => void Share.share({ message: job.recruitmentEmail! }).catch(() => {})}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderColor: '#E2E8F0', paddingHorizontal: 9, paddingVertical: 6, borderRadius: 7 }}
                      >
                        <Copy size={13} color={COLORS.navy} />
                        <Text style={{ color: COLORS.navy, fontSize: 12, fontWeight: '600' }}>Copy</Text>
                      </Pressable>
                    </View>
                  </View>
                )}
                {!!job.recruitmentPhone && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <Text style={[styles.body, { flex: 1 }]} numberOfLines={1}>{job.recruitmentPhone}</Text>
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Call HR"
                        onPress={() => void Linking.openURL(`tel:${job.recruitmentPhone}`).catch(() => Alert.alert('Unable to open dialer.'))}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#0D9488', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 7 }}
                      >
                        <Phone size={13} color="#FFFFFF" />
                        <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '600' }}>Call HR</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Copy phone"
                        onPress={() => void Share.share({ message: job.recruitmentPhone! }).catch(() => {})}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderColor: '#E2E8F0', paddingHorizontal: 9, paddingVertical: 6, borderRadius: 7 }}
                      >
                        <Copy size={13} color={COLORS.navy} />
                        <Text style={{ color: COLORS.navy, fontSize: 12, fontWeight: '600' }}>Copy</Text>
                      </Pressable>
                    </View>
                  </View>
                )}
              </View>
            )}
            <CompanyOverviewSection
              job={job}
              fallbackIndustry={company?.industry}
              fallbackLocation={company?.location}
              fallbackWebsite={company?.website}
            />
          </View>
        )}

        {tab === 'Skills' && (
          <View style={styles.sectionWrap}>
            <Text style={styles.sectionTitle}>Listed Skills & Tags</Text>
            {job.skills.length === 0 ? (
              <Text style={styles.body}>No structured skill tags listed for this posting.</Text>
            ) : (
              <View style={styles.pillsWrap}>
                {job.skills.map((s) => (
                  <View key={s} style={styles.skillPill}>
                    <CheckCircle2 size={13} color={COLORS.greenText} />
                    <Text style={styles.skillText}>{s}</Text>
                  </View>
                ))}
              </View>
            )}
          </View>
        )}

        {tab==='Overview'&&canApply&&applyTarget?.url&&(()=>{
          const origSrcUrl = job.sources.find((s) => {
            if (typeof s?.applyUrl !== 'string' || !/^https:\/\//i.test(s.applyUrl) || s.applyUrl === applyTarget.url) return false;
            return !/(^|\.)(hiredoor\.in|hiredoor\.com|devsunite\.com|jobgether\.com|remoteok\.com|remotive\.com|arbeitnow\.com|himalayas\.app|jobicy\.com)$/i.test(
              new URL(s.applyUrl).hostname,
            );
          })?.applyUrl || null;
          return (
            <View style={{ gap: 8 }}>
              <Pressable style={ui.box} onPress={handleOpenApply}>
                <Text style={styles.sectionTitle}>{applyTarget.label === 'Email Apply' || applyTarget.label === 'Contact HR' ? 'Recruitment contact' : applyTarget.isDirect ? 'Official direct application' : 'External job listing'}</Text>
                <Text style={{color:COLORS.blue}}>{job.companyName} - {applyTarget.host || (applyTarget.url.startsWith('https://') ? new URL(applyTarget.url).hostname : applyTarget.label)}</Text>
                {!applyTarget.isDirect && <Text style={ui.muted}>Opens the original listing to complete your application.</Text>}
              </Pressable>
              {origSrcUrl && (
                <Pressable style={ui.box} onPress={() => void Linking.openURL(origSrcUrl).catch(() => Alert.alert('Unable to open original listing.'))}>
                  <Text style={styles.sectionTitle}>Original Job Listing</Text>
                  <Text style={{color:COLORS.blue}}>{new URL(origSrcUrl).hostname.replace(/^www\./, '')}</Text>
                </Pressable>
              )}
            </View>
          );
        })()}
        <PrimaryButton
          title={markedApplied ? 'View application' : 'Mark Applied'}
          variant="outline"
          onPress={() => void handleMarkApplied()}
        />
        <Pressable onPress={() => router.push({ pathname: '/help', params: { jobId: job.id } })}>
          <Text style={{ color: COLORS.redText, paddingVertical: 8 }}>Report this job</Text>
        </Pressable>
      </ScrollView>

      <StickyFooter>
        <View style={styles.footerRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={saved ? 'Remove saved job' : 'Save job'}
            onPress={() => void handleToggleSave()}
            style={styles.footerBookmark}
          >
            <Bookmark size={20} color={saved ? '#2563EB' : COLORS.navy} fill={saved ? '#2563EB' : 'none'} strokeWidth={1.9} />
          </Pressable>
          <View style={styles.footerApplyWrap}>
            {canApply && applyTarget ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={applyTarget.label}
                onPress={handleOpenApply}
                style={styles.footerApply}
              >
                <Text style={styles.footerApplyText}>{applyTarget.label}</Text>
              </Pressable>
            ) : (
              <Text style={styles.footerUnavailable}>Direct application link unavailable</Text>
            )}
          </View>
        </View>
      </StickyFooter>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.white },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14 },
  errorTitle: { fontSize: 15, fontWeight: '700', color: COLORS.navy, textAlign: 'center' },
  headerIcons: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  scroll: { paddingHorizontal: 18, paddingTop: 22, paddingBottom: 24, gap: 18 },
  roleCard: { gap: 10 },
  roleTop: { flexDirection: 'row', gap: 13, alignItems: 'center' },
  roleTitle: { fontSize: 19, fontWeight: '700', letterSpacing: -0.4, color: COLORS.navy },
  roleSub: { fontSize: 13.5, color: COLORS.slateDark, marginTop: 5 },
  salary: { fontSize: 16, fontWeight: '700', color: COLORS.navy, marginTop: 6 },
  meta: { fontSize: 12.5, color: COLORS.slateText },
  tabs: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    borderBottomWidth: 1,
    borderColor: COLORS.slateBorder,
  },
  tabBtn: { paddingVertical: 10, borderBottomWidth: 2, borderBottomColor: 'transparent', flexShrink: 1 },
  tabBtnActive: { borderBottomColor: COLORS.blue },
  tabText: { fontSize: 12, fontWeight: '500', color: COLORS.slateDark },
  tabTextActive: { color: '#1D4ED8', fontWeight: '600' },
  sectionWrap: { gap: 12 },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: COLORS.navy },
  body: { fontSize: 14, color: COLORS.navyMuted, lineHeight: 21 },
  pillsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  skillPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: COLORS.greenBg,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  skillText: { fontSize: 12, fontWeight: '700', color: COLORS.greenText },
  sourceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    backgroundColor: COLORS.canvas,
  },
  sourceName: { fontSize: 13, fontWeight: '700', color: COLORS.navy },
  sourceUrl: { fontSize: 11.5, color: COLORS.slateText },
  footerRow: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  footerBookmark: {
    width: 48,
    height: 48,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: COLORS.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerApplyWrap: { flex: 1, minWidth: 0 },
  footerApply: {
    height: 48,
    borderRadius: 10,
    backgroundColor: '#2563EB',
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerApplyText: { color: COLORS.white, fontSize: 15, fontWeight: '600', letterSpacing: -0.1 },
  footerUnavailable: { textAlign: 'center', color: COLORS.slateText, fontSize: 13 },
});
