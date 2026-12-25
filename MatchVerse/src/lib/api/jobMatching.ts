import { apiClient } from '@/lib/api/client';
import type {
  ApiListResponse,
  ApplicationRecord,
  CandidatePreferences,
  CandidateProfile,
  FeedbackPayload,
  JobRecommendation,
  NotificationRecord,
  RecommendationParams,
} from '@/lib/api/types';

const BASE = '/api/v1/job-matching';

export const jobMatchingApi = {
  async parseResume(formData: FormData): Promise<CandidateProfile> {
    const { data } = await apiClient.post<CandidateProfile>(`${BASE}/resume/parse`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return data;
  },

  async getProfile(): Promise<CandidateProfile> {
    const { data } = await apiClient.get<CandidateProfile>(`${BASE}/profile`);
    return data;
  },

  async updateProfile(payload: Partial<CandidateProfile>): Promise<CandidateProfile> {
    const { data } = await apiClient.put<CandidateProfile>(`${BASE}/profile`, payload);
    return data;
  },

  async deleteProfile(): Promise<void> {
    await apiClient.delete(`${BASE}/profile`);
  },

  async updatePreferences(payload: Partial<CandidatePreferences>): Promise<CandidatePreferences> {
    const { data } = await apiClient.put<CandidatePreferences>(`${BASE}/preferences`, payload);
    return data;
  },

  async getRecommendations(
    params?: RecommendationParams
  ): Promise<ApiListResponse<JobRecommendation>> {
    const { data } = await apiClient.get<ApiListResponse<JobRecommendation>>(
      `${BASE}/recommendations`,
      { params }
    );
    return data;
  },

  async submitFeedback(payload: FeedbackPayload): Promise<void> {
    await apiClient.post(`${BASE}/feedback`, payload);
  },

  async deleteFeedback(jobId: string): Promise<void> {
    await apiClient.delete(`${BASE}/feedback`, { params: { jobId } });
  },

  async getApplications(): Promise<ApplicationRecord[]> {
    const { data } = await apiClient.get<ApplicationRecord[]>(`${BASE}/applications`);
    return data;
  },

  async upsertApplication(payload: ApplicationRecord): Promise<ApplicationRecord> {
    const { data } = await apiClient.put<ApplicationRecord>(`${BASE}/applications`, payload);
    return data;
  },

  async generateFollowUpDraft(jobId: string): Promise<{ draft: string }> {
    const { data } = await apiClient.post<{ draft: string }>(
      `${BASE}/applications/${encodeURIComponent(jobId)}/follow-up-draft`
    );
    return data;
  },

  async generateCoverLetter(payload: { jobId: string; notes?: string }): Promise<{ text: string }> {
    const { data } = await apiClient.post<{ text: string }>(`${BASE}/cover-letter`, payload);
    return data;
  },

  async generateInterviewPrep(payload: { jobId: string }): Promise<Record<string, unknown>> {
    const { data } = await apiClient.post<Record<string, unknown>>(
      `${BASE}/interview-prep`,
      payload
    );
    return data;
  },

  async evaluateInterviewAnswer(payload: {
    question: string;
    answer: string;
    jobId?: string;
  }): Promise<Record<string, unknown>> {
    const { data } = await apiClient.post<Record<string, unknown>>(
      `${BASE}/interview-prep/evaluate`,
      payload
    );
    return data;
  },

  async getNotifications(): Promise<NotificationRecord[]> {
    const { data } = await apiClient.get<NotificationRecord[]>(`${BASE}/notifications`);
    return data;
  },

  async markNotificationRead(notifId: string): Promise<void> {
    await apiClient.patch(`${BASE}/notifications/${encodeURIComponent(notifId)}/read`);
  },

  async getAnalytics(): Promise<Record<string, unknown>> {
    const { data } = await apiClient.get<Record<string, unknown>>(`${BASE}/analytics`);
    return data;
  },
};
