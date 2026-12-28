import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';

export type CandidateProfile = {
  id: string;
  skills: string[];
  experience_years: number;
  education: any[];
  projects: any[];
  location: string | null;
};

export type CandidatePreferences = {
  target_roles: string[];
  preferred_locations: string[];
  work_modes: string[];
  remote_only: boolean;
  employment_types: string[];
  min_salary: number | null;
  job_alerts_enabled: boolean;
  interview_reminders_enabled: boolean;
};

export type ExperienceItem = {
  id: string;
  company: string;
  role: string;
  period: string;
  location: string;
  bullets: string[];
};

export type EducationItem = {
  id: string;
  school: string;
  degree: string;
  period: string;
  note: string;
};

export type Company = {
  id: string;
  name: string;
  industry: string | null;
  location: string | null;
  website: string | null;
  careers_url: string | null;
};

export type Job = {
  id: string;
  title: string;
  company_name: string;
  location: string | null;
  remote: boolean;
  employment_type: string | null;
  experience_level: string | null;
  salary_text: string | null;
  apply_url: string;
  description_text: string | null;
  posted_at: string | null;
  expires_at: string | null;
  skills: string[];
  description: string | null;
};

export type Application = {
  id: string;
  job_id: string;
  status: 'saved' | 'applied' | 'screening' | 'interview' | 'offer' | 'rejected' | 'withdrawn';
  notes: string | null;
  applied_at: string | null;
  updated_at: string | null;
  job: {
    id: string;
    title: string;
    company_name: string;
    location: string | null;
    remote: boolean;
    apply_url: string;
  } | null;
};

export type Interview = {
  id: string;
  application_id: string | null;
  company_name: string;
  role_title: string;
  round_name: string | null;
  scheduled_at: string;
  meeting_url: string | null;
  status: 'scheduled' | 'completed' | 'cancelled' | 'rescheduled';
  notes: string | null;
};

export type Notification = {
  id: string;
  title: string;
  body: string | null;
  kind: 'job_match' | 'interview' | 'application' | 'system';
  job_id: string | null;
  read: boolean;
  created_at: string;
};

export async function fetchProfile(userId: string): Promise<CandidateProfile | null> {
  if (!isSupabaseConfigured) return null;
  const { data, error } = await getSupabaseClient()
    .from('candidate_profiles')
    .select('skills, experience_years, education, projects, location')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data
    ? {
        id: userId,
        skills: Array.isArray(data.skills) ? data.skills : [],
        experience_years: Number(data.experience_years ?? 0),
        education: data.education ?? [],
        projects: data.projects ?? [],
        location: data.location,
      }
    : null;
}

export async function fetchPreferences(userId: string): Promise<CandidatePreferences | null> {
  if (!isSupabaseConfigured) return null;
  const { data, error } = await getSupabaseClient()
    .from('candidate_preferences')
    .select(
      'target_roles, preferred_locations, work_modes, remote_only, employment_types, min_salary, job_alerts_enabled, interview_reminders_enabled',
    )
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data
    ? {
        target_roles: Array.isArray(data.target_roles) ? data.target_roles : [],
        preferred_locations: Array.isArray(data.preferred_locations) ? data.preferred_locations : [],
        work_modes: Array.isArray(data.work_modes)
          ? data.work_modes
          : [data.remote_only ? 'Remote' : 'Hybrid'],
        remote_only: Boolean(data.remote_only),
        employment_types: Array.isArray(data.employment_types) ? data.employment_types : [],
        min_salary: data.min_salary !== null ? data.min_salary : null,
        job_alerts_enabled: data.job_alerts_enabled !== false,
        interview_reminders_enabled: data.interview_reminders_enabled !== false,
      }
    : null;
}

export async function fetchExperience(userId: string): Promise<ExperienceItem[]> {
  if (!isSupabaseConfigured) return [];
  const { data, error } = await getSupabaseClient()
    .from('candidate_profiles')
    .select('experience')
    .eq('user_id', userId);
  if (error) throw new Error(error.message);
  return data?.[0]?.experience ?? [];
}

export async function fetchEducation(userId: string): Promise<EducationItem[]> {
  if (!isSupabaseConfigured) return [];
  const { data, error } = await getSupabaseClient()
    .from('candidate_profiles')
    .select('education')
    .eq('user_id', userId);
  if (error) throw new Error(error.message);
  return data ? (Array.isArray(data[0]?.education) ? data[0].education : []) : [];
}

export async function fetchSavedResumes(userId: string): Promise<string[]> {
  if (!isSupabaseConfigured) return [];
  const { data, error } = await getSupabaseClient()
    .from('resumes')
    .select('id, user_id')
    .eq('user_id', userId);
  if (error) throw new Error(error.message);
  return data ? (Array.isArray(data) ? data.map((d) => d.id) : []) : [];
}

export async function fetchCompanyById(companyId: string): Promise<Company | null> {
  if (!isSupabaseConfigured) return null;
  const { data, error } = await getSupabaseClient()
    .from('companies')
    .select('id, name, industry, location, website, careers_url')
    .eq('id', companyId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data
    ? {
        id: data.id,
        name: data.name,
        industry: data.industry,
        location: data.location,
        website: data.website,
        careers_url: data.careers_url ?? null,
      }
    : null;
}

export async function fetchJobById(jobId: string): Promise<Job | null> {
  if (!isSupabaseConfigured) return null;
  const { data, error } = await getSupabaseClient()
    .from('jobs')
    .select(
      'id, title, company_name, location, remote, employment_type, experience_level, salary_text, description_text, apply_url, skills, posted_at, expires_at',
    )
    .eq('id', jobId)
    .eq('status', 'published')
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data
    ? {
        id: data.id,
        title: data.title,
        company_name: data.company_name,
        location: data.location,
        remote: Boolean(data.remote),
        employment_type: data.employment_type,
        experience_level: data.experience_level,
        salary_text: data.salary_text,
        apply_url: data.apply_url,
        description_text: data.description_text,
        description: data.description_text,
        posted_at: data.posted_at,
        expires_at: data.expires_at,
        skills: Array.isArray(data.skills) ? data.skills : [],
      }
    : null;
}
