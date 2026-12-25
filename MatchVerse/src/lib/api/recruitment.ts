import { apiClient } from '@/lib/api/client';
import type {
  ApiListResponse,
  CompanyListParams,
  CompanyRecord,
  JobListParams,
  JobRecord,
  RecruitmentOverview,
  SavedSearchPayload,
} from '@/lib/api/types';

const BASE = '/api/v1/recruitment';

export const recruitmentApi = {
  async getOverview(): Promise<RecruitmentOverview> {
    const { data } = await apiClient.get<RecruitmentOverview>(`${BASE}/overview`);
    return data;
  },

  async getSuggestions(q: string): Promise<string[]> {
    const { data } = await apiClient.get<string[]>(`${BASE}/suggestions`, { params: { q } });
    return data;
  },

  async getJobs(params?: JobListParams): Promise<ApiListResponse<JobRecord>> {
    const { data } = await apiClient.get<ApiListResponse<JobRecord>>(`${BASE}/jobs`, { params });
    return data;
  },

  async getJobById(jobId: string): Promise<JobRecord> {
    const { data } = await apiClient.get<JobRecord>(`${BASE}/jobs/${encodeURIComponent(jobId)}`);
    return data;
  },

  async getCompanies(params?: CompanyListParams): Promise<ApiListResponse<CompanyRecord>> {
    const { data } = await apiClient.get<ApiListResponse<CompanyRecord>>(`${BASE}/companies`, {
      params,
    });
    return data;
  },

  async getCompanyById(companyId: string): Promise<CompanyRecord> {
    const { data } = await apiClient.get<CompanyRecord>(
      `${BASE}/companies/${encodeURIComponent(companyId)}`
    );
    return data;
  },

  async getCompanyResearch(companyId: string): Promise<Record<string, unknown>> {
    const { data } = await apiClient.get<Record<string, unknown>>(
      `${BASE}/companies/${encodeURIComponent(companyId)}/research`
    );
    return data;
  },

  async requestCompanyResearch(companyId: string): Promise<Record<string, unknown>> {
    const { data } = await apiClient.post<Record<string, unknown>>(
      `${BASE}/companies/${encodeURIComponent(companyId)}/research`
    );
    return data;
  },

  async getSavedJobs(): Promise<JobRecord[]> {
    const { data } = await apiClient.get<JobRecord[]>(`${BASE}/saved`);
    return data;
  },

  async saveJob(jobId: string): Promise<void> {
    await apiClient.post(`${BASE}/saved/${encodeURIComponent(jobId)}`);
  },

  async unsaveJob(jobId: string): Promise<void> {
    await apiClient.delete(`${BASE}/saved/${encodeURIComponent(jobId)}`);
  },

  async getSavedSearches(): Promise<Record<string, unknown>[]> {
    const { data } = await apiClient.get<Record<string, unknown>[]>(`${BASE}/saved-searches`);
    return data;
  },

  async createSavedSearch(payload: SavedSearchPayload): Promise<Record<string, unknown>> {
    const { data } = await apiClient.post<Record<string, unknown>>(
      `${BASE}/saved-searches`,
      payload
    );
    return data;
  },

  async deleteSavedSearch(searchId: string): Promise<void> {
    await apiClient.delete(`${BASE}/saved-searches/${encodeURIComponent(searchId)}`);
  },
};
