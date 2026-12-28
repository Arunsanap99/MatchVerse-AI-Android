export interface JobSourceRef {
  sourceId: string;
  externalId?: string;
  applyUrl: string;
  jobDetailsUrl?: string;
  companyWebsiteUrl?: string;
  companyCareersUrl?: string;
  applyUrlKind?: 'direct' | 'listing' | 'unavailable';
  seenAt: string;
}

export interface NormalizedJob {
  fingerprint: string;
  canonicalKey: string;
  companyName: string;
  companyLogoUrl?: string | null;
  companyWebsiteUrl?: string | null;
  companyCareersUrl?: string | null;
  jobDetailsUrl?: string | null;
  applyUrlKind?: 'direct' | 'listing' | 'unavailable';
  title: string;
  location: string | null;
  country: string | null;
  remote: boolean;
  employmentType: string | null;
  experienceLevel: string | null;
  salaryText: string | null;
  descriptionText: string | null;
  applyUrl: string;
  sourceId: string;
  externalId?: string;
  sources: JobSourceRef[];
  skills: string[];
  postedAt: string | null;
  expiresAt: string | null;
  lastSeenAt: string;
}

export interface RawJobCandidate {
  companyName?: string | null;
  companyLogoUrl?: string | null;
  companyWebsiteUrl?: string | null;
  companyCareersUrl?: string | null;
  jobDetailsUrl?: string | null;
  title?: string | null;
  location?: string | null;
  country?: string | null;
  remote?: boolean;
  employmentType?: string | null;
  experienceLevel?: string | null;
  salaryText?: string | null;
  descriptionText?: string | null;
  applyUrl?: string | null;
  sourceId: string;
  externalId?: string;
  skills?: string[];
  postedAt?: string | null;
  expiresAt?: string | null;
}

export interface AtsBoardTarget {
  atsType: 'greenhouse' | 'lever' | 'ashby' | 'workable' | 'smartrecruiters';
  identifier: string;
  companyName?: string;
}
