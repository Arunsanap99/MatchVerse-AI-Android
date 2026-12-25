export interface ApiListResponse<T> {
  items: T[];
  total?: number;
  page?: number;
  limit?: number;
  nextCursor?: string | null;
}

export interface RecruitmentOverview {
  totalJobs?: number;
  totalCompanies?: number;
  totalSources?: number;
  lastScanAt?: string | null;
  [key: string]: unknown;
}

export interface JobRecord {
  id: string;
  title: string;
  companyId?: string;
  companyName?: string;
  location?: string;
  remote?: boolean;
  employmentType?: string;
  experienceLevel?: string;
  salary?: string;
  applyUrl?: string;
  source?: string;
  postedAt?: string;
  deadline?: string | null;
  description?: string;
  skills?: string[];
  [key: string]: unknown;
}

export interface CompanyRecord {
  id: string;
  name: string;
  website?: string;
  careersUrl?: string;
  logoUrl?: string;
  industry?: string;
  location?: string;
  [key: string]: unknown;
}

export interface JobListParams {
  q?: string;
  location?: string;
  remote?: boolean;
  companyId?: string;
  source?: string;
  page?: number;
  limit?: number;
  cursor?: string;
  updatedAfter?: string;
}

export interface CompanyListParams {
  q?: string;
  page?: number;
  limit?: number;
}

export interface SavedSearchPayload {
  name: string;
  query?: string;
  filters?: Record<string, unknown>;
}

export interface CandidateProfile {
  uid?: string;
  fullName?: string;
  email?: string;
  headline?: string;
  skills?: string[];
  experienceYears?: number;
  education?: Record<string, unknown>[];
  updatedAt?: string;
  [key: string]: unknown;
}

export interface CandidatePreferences {
  targetRoles?: string[];
  preferredLocations?: string[];
  remoteOnly?: boolean;
  minSalary?: number;
  employmentTypes?: string[];
  [key: string]: unknown;
}

export type MatchBand = 'Excellent' | 'Strong' | 'Good' | 'Fair' | 'Weak' | 'Minimal';

export interface EligibilityGate {
  name: string;
  passed: boolean;
  reason?: string;
}

export interface JobRecommendation {
  jobId: string;
  score: number;
  band?: MatchBand;
  gates?: EligibilityGate[];
  skillGaps?: string[];
  job?: JobRecord;
  [key: string]: unknown;
}

export interface RecommendationParams {
  limit?: number;
  cursor?: string;
  minScore?: number;
  remote?: boolean;
}

export interface FeedbackPayload {
  jobId: string;
  action: 'like' | 'dislike' | 'dismiss' | 'save';
  reason?: string;
}

export interface ApplicationRecord {
  jobId: string;
  status: string;
  appliedAt?: string;
  notes?: string;
  [key: string]: unknown;
}

export interface NotificationRecord {
  id: string;
  title: string;
  body?: string;
  read?: boolean;
  createdAt?: string;
  jobId?: string;
  [key: string]: unknown;
}
