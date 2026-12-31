import { router } from 'expo-router';
import { Briefcase, Building2, Calendar, CheckCircle2, ExternalLink, Globe, MapPin, Users } from 'lucide-react-native';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, View } from 'react-native';

import { COLORS } from '@/constants/mockData';
import { API_BASE_URL } from '@/lib/api/client';
import type { LiveJob } from '@/lib/jobsData';
import { Mark } from './Guide';
import { SalaryLabel } from './SalaryLabel';
import { Text } from './Typography';

export interface CompanyOverviewData {
  id: string | null;
  name: string;
  domain: string | null;
  logoUrl: string | null;
  logoSource: string | null;
  website: string | null;
  careersUrl: string | null;
  linkedinUrl: string | null;
  description: string | null;
  industry: string | null;
  headquarters: string | null;
  foundedYear: number | null;
  employeeSize: string | null;
  companyType: string | null;
  metadataSource: string | null;
  verified: boolean;
  updatedAt: string;
}

interface OverviewPayload {
  company: CompanyOverviewData;
  otherJobs: {
    id: string;
    title: string;
    companyId?: string;
    companyName: string;
    location?: string;
    country?: string;
    remote?: boolean;
    salary?: string;
    applyUrl?: string;
  }[];
  activeJobsCount: number;
}

const overviewCache = new Map<string, { data: OverviewPayload; expiresAt: number }>();
const overviewInflight = new Map<string, Promise<OverviewPayload | null>>();
const CACHE_TTL_MS = 5 * 60 * 1000;

function safeOpenUrl(raw?: string | null) {
  if (!raw || !raw.startsWith('https://')) return;
  void Linking.openURL(raw).catch(() => {});
}

async function fetchOverview(
  companyId: string | null,
  companyName: string,
  applyUrl: string | null,
  excludeJobId: string,
): Promise<OverviewPayload | null> {
  if (!API_BASE_URL || (!__DEV__ && !API_BASE_URL.startsWith('https://'))) return null;
  const key = JSON.stringify([companyId || '', companyName.toLowerCase(), excludeJobId]);
  const hit = overviewCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.data;

  const existing = overviewInflight.get(key);
  if (existing) return existing;

  const qs = new URLSearchParams();
  if (companyId) qs.set('companyId', companyId);
  if (companyName) qs.set('companyName', companyName);
  if (applyUrl) qs.set('applyUrl', applyUrl);
  if (excludeJobId) qs.set('excludeJobId', excludeJobId);

  const req = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12_000);
    try {
      const url = companyId
        ? `${API_BASE_URL}/api/v1/recruitment/companies/${encodeURIComponent(companyId)}/overview?${qs.toString()}`
        : `${API_BASE_URL}/api/v1/recruitment/company-overview?${qs.toString()}`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: ctrl.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as OverviewPayload;
      if (!data?.company) return null;
      overviewCache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
      return data;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  })().finally(() => {
    overviewInflight.delete(key);
  });

  overviewInflight.set(key, req);
  return req;
}

export function CompanyOverviewSection({
  job,
  showOtherJobs = true,
  fallbackIndustry,
  fallbackLocation,
  fallbackWebsite,
}: {
  job: LiveJob;
  showOtherJobs?: boolean;
  fallbackIndustry?: string | null;
  fallbackLocation?: string | null;
  fallbackWebsite?: string | null;
}) {
  const [payload, setPayload] = useState<OverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void fetchOverview(job.companyId, job.companyName, job.applyUrl || null, job.id)
        .then((res) => {
          if (active) setPayload(res);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [job.applyUrl, job.companyId, job.companyName, job.id]);

  const company = payload?.company;
  const rawCompanyName = company?.name?.trim() ?? '';
  const isGenericCompanyName = /^(company|employer|unknown|n\/a|none|null|undefined|organization)$/i.test(rawCompanyName);
  const displayName = (!isGenericCompanyName && rawCompanyName) || job.companyName;
  const logoUrl = company?.logoUrl ?? job.company?.logo_url ?? null;
  const website = company?.website ?? fallbackWebsite ?? job.company?.website ?? null;
  const careersUrl = company?.careersUrl ?? null;
  const linkedinUrl = company?.linkedinUrl ?? null;
  const description = company?.description ?? null;
  const industry = company?.industry ?? fallbackIndustry ?? null;
  const headquarters = company?.headquarters ?? fallbackLocation ?? null;
  const foundedYear = company?.foundedYear ?? null;
  const employeeSize = company?.employeeSize ?? null;
  const companyType = company?.companyType ?? null;
  const otherJobs = payload?.otherJobs ?? [];
  const activeJobsCount = payload?.activeJobsCount ?? 0;

  const facts = [
    industry ? { icon: Building2, label: 'Industry', value: industry } : null,
    headquarters ? { icon: MapPin, label: 'Headquarters', value: headquarters } : null,
    foundedYear ? { icon: Calendar, label: 'Founded', value: String(foundedYear) } : null,
    employeeSize ? { icon: Users, label: 'Company size', value: employeeSize } : null,
    companyType ? { icon: Briefcase, label: 'Type', value: companyType } : null,
  ].filter((x): x is { icon: typeof Building2; label: string; value: string } => x !== null);

  const links = [
    website && website.startsWith('https://') ? { label: 'Website', url: website } : null,
    careersUrl && careersUrl.startsWith('https://') ? { label: 'Careers', url: careersUrl } : null,
    linkedinUrl && linkedinUrl.startsWith('https://') ? { label: 'LinkedIn', url: linkedinUrl } : null,
  ].filter((x): x is { label: string; url: string } => x !== null);

  const sourceLabel = company?.metadataSource
    ? company.metadataSource
        .replace(/official_website/g, 'Official website')
        .replace(/wikidata/g, 'Wikidata')
    : null;

  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>About Company</Text>

      <View style={styles.headerRow}>
        <Mark
          name={displayName}
          size={46}
          companyId={job.companyId}
          applyUrl={job.applyUrl}
          company={{ logo_url: logoUrl, website }}
        />
        <View style={{ flex: 1, gap: 2 }}>
          <View style={styles.nameRow}>
            <Text style={styles.companyName} numberOfLines={2}>
              {displayName}
            </Text>
            {company?.verified && <CheckCircle2 size={15} color={COLORS.teal} />}
          </View>
          {(company?.domain || activeJobsCount > 0) && (
            <Text style={styles.subtle} numberOfLines={1}>
              {[
                company?.domain,
                activeJobsCount > 0 ? `${activeJobsCount} active role${activeJobsCount === 1 ? '' : 's'}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          )}
        </View>
      </View>

      {loading && !payload && (
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" color={COLORS.blue} />
          <Text style={styles.subtle}>Loading verified company details...</Text>
        </View>
      )}

      {!!description && <Text style={styles.description}>{description}</Text>}

      {facts.length > 0 && (
        <View style={styles.factsGrid}>
          {facts.map(({ icon: Icon, label, value }) => (
            <View key={label} style={styles.factCell}>
              <View style={styles.factHead}>
                <Icon size={13} color={COLORS.slateText} />
                <Text style={styles.factLabel}>{label}</Text>
              </View>
              <Text style={styles.factValue}>{value}</Text>
            </View>
          ))}
        </View>
      )}

      {links.length > 0 && (
        <View style={styles.linksRow}>
          {links.map((l) => (
            <Pressable
              key={l.label}
              accessibilityRole="link"
              accessibilityLabel={`Open ${displayName} ${l.label}`}
              onPress={() => safeOpenUrl(l.url)}
              style={styles.linkChip}
            >
              <Globe size={13} color={COLORS.blue} />
              <Text style={styles.linkText}>{l.label}</Text>
              <ExternalLink size={11} color={COLORS.blue} />
            </Pressable>
          ))}
        </View>
      )}

      {!loading && !description && facts.length === 0 && links.length === 0 && (
        <Text style={styles.subtle}>
          Verified company profile details are not yet published for this employer.
        </Text>
      )}

      {!!sourceLabel && <Text style={styles.sourceNote}>Source: {sourceLabel}</Text>}

      {showOtherJobs && otherJobs.length > 0 && (
        <View style={styles.otherSection}>
          <Text style={styles.otherTitle}>More active jobs at {displayName}</Text>
          {otherJobs.map((oj) => (
            <Pressable
              key={oj.id}
              accessibilityRole="button"
              onPress={() => router.push(('/job/' + oj.id) as never)}
              style={styles.otherCard}
            >
              <Mark
                name={oj.companyName}
                size={32}
                companyId={oj.companyId ?? job.companyId}
                applyUrl={oj.applyUrl}
                company={{ logo_url: logoUrl, website }}
              />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.otherJobTitle} numberOfLines={1}>
                  {oj.title}
                </Text>
                <Text style={styles.subtle} numberOfLines={1}>
                  {[oj.location || oj.country, oj.remote ? 'Remote' : null].filter(Boolean).join(' · ') || 'See listing'}
                </Text>
                <SalaryLabel value={oj.salary} country={oj.country} location={oj.location} />
              </View>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    padding: 14,
    gap: 12,
  },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: COLORS.navy },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  companyName: { fontSize: 15.5, fontWeight: '700', color: COLORS.navy, flexShrink: 1 },
  subtle: { fontSize: 12, color: COLORS.slateText, lineHeight: 16 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  description: { fontSize: 13.5, color: COLORS.navyMuted, lineHeight: 20 },
  factsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  factCell: {
    width: '48%',
    backgroundColor: COLORS.canvas,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.slate,
    padding: 10,
    gap: 3,
  },
  factHead: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  factLabel: { fontSize: 11, color: COLORS.slateText, fontWeight: '500' },
  factValue: { fontSize: 13, color: COLORS.navy, fontWeight: '600' },
  linksRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  linkChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.blueBorder,
    backgroundColor: COLORS.blueSoft,
  },
  linkText: { fontSize: 12.5, fontWeight: '600', color: COLORS.blue },
  sourceNote: { fontSize: 11, color: '#94A3B8' },
  otherSection: { gap: 8, borderTopWidth: 1, borderTopColor: COLORS.slate, paddingTop: 12 },
  otherTitle: { fontSize: 13.5, fontWeight: '700', color: COLORS.navy },
  otherCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: COLORS.slate,
    backgroundColor: COLORS.canvas,
  },
  otherJobTitle: { fontSize: 13.5, fontWeight: '600', color: COLORS.navy },
});
