import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';

export type ApplicationStatus =
  | 'saved'
  | 'applied'
  | 'screening'
  | 'interview'
  | 'offer'
  | 'rejected'
  | 'withdrawn';

export interface SavedJobItem {
  id: string;
  job_id: string;
  created_at: string;
  jobs: {
    id: string;
    title: string;
    company_id: string | null;
    company_name: string;
    company?: { logo_url?: string | null; website?: string | null; careers_url?: string | null } | null;
    location: string | null;
    country: string | null;
    remote: boolean;
    skills: string[];
    min_years: number | null;
    experience_level: string | null;
    salary_text: string | null;
    apply_url: string;
    apply_url_kind?: 'direct' | 'listing' | 'unavailable';
    sources?: { sourceId?: string; jobDetailsUrl?: string; companyWebsiteUrl?: string; companyCareersUrl?: string; applyUrlKind?: 'direct' | 'listing' | 'unavailable' }[];
    source_id: string | null; expires_at:string|null; status:string;
    posted_at: string | null;
  } | null;
}

export interface ApplicationItem {
  id: string;
  job_id: string;
  status: ApplicationStatus;
  notes: string | null;
  applied_at: string | null;
  updated_at: string;
  jobs: {
    id: string;
    title: string;
    company_name: string;
    location: string | null;
    remote: boolean;
    apply_url: string;
    sources?: { sourceId?: string; jobDetailsUrl?: string; companyWebsiteUrl?: string; companyCareersUrl?: string; applyUrlKind?: 'direct' | 'listing' | 'unavailable' }[];
  } | null;
}

export interface InterviewItem {
  id: string;
  application_id: string | null;
  preparation: string[];
  result_note: string | null;
  company_name: string;
  role_title: string;
  round_name: string | null;
  scheduled_at: string;
  meeting_url: string | null;
  status: 'scheduled' | 'completed' | 'cancelled' | 'rescheduled';
  notes: string | null;
}

export interface NotificationItem {
  id: string;
  title: string;
  body: string | null;
  kind: 'job_match' | 'interview' | 'application' | 'system';
  job_id: string | null;
  read: boolean;
  created_at: string;
}

function sb() {
  if (!isSupabaseConfigured) throw new Error('Supabase is not configured.');
  return getSupabaseClient();
}

export async function listSavedJobs(userId: string): Promise<SavedJobItem[]> {
  const { data, error } = await sb()
    .from('saved_jobs')
    .select(
      'id, job_id, created_at, jobs(id, title, company_id, company_name, company:companies(logo_url,website,careers_url), location, country, remote, skills, min_years, experience_level, salary_text, apply_url, apply_url_kind, source_id, sources, expires_at, status, posted_at)',
    )
    .eq('user_id', userId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as SavedJobItem[];
}

export async function saveJobForUser(userId: string, jobId: string): Promise<void> {
  const { error } = await sb()
    .from('saved_jobs')
    .upsert({ user_id: userId, job_id: jobId }, { onConflict: 'user_id,job_id' });
  if (error) throw new Error(error.message);
}

export async function unsaveJobForUser(userId: string, jobId: string): Promise<void> {
  const { error } = await sb().from('saved_jobs').delete().eq('user_id', userId).eq('job_id', jobId);
  if (error) throw new Error(error.message);
}

export async function listApplications(userId: string): Promise<ApplicationItem[]> {
  const { data, error } = await sb()
    .from('job_applications')
    .select(
      'id, job_id, status, notes, applied_at, updated_at, jobs(id, title, company_name, location, remote, apply_url)',
    )
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as ApplicationItem[];
}

export async function jobActivity(userId:string,jobId:string){
 const read=(table:string,fields:string)=>sb().from(table).select(fields).eq('user_id',userId).eq('job_id',jobId).maybeSingle();
 const [bookmark,application]=await Promise.all([read('saved_jobs','id'),read('job_applications','status')]);
 if(bookmark.error||application.error)throw Error('Cannot load job activity');
 return {saved:!!bookmark.data,tracked:!!application.data&&(application.data as unknown as {status:string}).status!=='saved'};
}

export async function upsertApplication(
  userId: string,
  jobId: string,
  status: ApplicationStatus,
  notes?: string,
): Promise<void> {
  if(status==='applied'){
    const now=new Date().toISOString();
    const payload={status,applied_at:now,updated_at:now,...(notes===undefined?{}:{notes})};
    const created=await sb().from('job_applications').upsert({user_id:userId,job_id:jobId,...payload},{onConflict:'user_id,job_id',ignoreDuplicates:true}).select('id');
    if(created.error)throw Error(created.error.message);
    if(!created.data.length){
      const promoted=await sb().from('job_applications').update(payload).eq('user_id',userId).eq('job_id',jobId).eq('status','saved').select('id');
      if(promoted.error)throw Error(promoted.error.message);
      if(!promoted.data.length)throw Error('Application already tracked. Check Applications for its current status.');
    }
    return;
  }
  const { error } = await sb()
    .from('job_applications')
    .upsert(
      {
        user_id: userId,
        job_id: jobId,
        status,
        ...(notes !== undefined ? { notes } : {}),
        updated_at: new Date().toISOString(),

      },
      { onConflict: 'user_id,job_id' },
    );
  if (error) throw new Error(error.message);
}

export async function deleteApplication(userId: string, applicationId: string): Promise<void> {
  const { error } = await sb()
    .from('job_applications')
    .delete()
    .eq('user_id', userId)
    .eq('id', applicationId);
  if (error) throw new Error(error.message);
}

export async function deleteApplications(userId: string, applicationIds: string[]): Promise<void> {
  if (!applicationIds.length) return;
  const { error } = await sb()
    .from('job_applications')
    .delete()
    .eq('user_id', userId)
    .in('id', applicationIds);
  if (error) throw new Error(error.message);
}

export async function listInterviews(userId: string): Promise<InterviewItem[]> {
  const { data, error } = await sb()
    .from('interviews')
    .select('*')
    .eq('user_id', userId)
    .order('scheduled_at', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as InterviewItem[];
}

export async function createInterview(
  userId: string,
  payload: Omit<InterviewItem, 'id' | 'application_id'>,
): Promise<void> {
  const { error } = await sb()
    .from('interviews')
    .insert({ user_id: userId, ...payload });
  if (error) throw new Error(error.message);
}

export async function listNotifications(userId: string): Promise<NotificationItem[]> {
  const { data, error } = await sb()
    .from('notifications')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return (data ?? []) as NotificationItem[];
}

export async function markNotificationRead(userId: string, id: string): Promise<void> {
  const { error } = await sb()
    .from('notifications')
    .update({ read: true })
    .eq('id', id)
    .eq('user_id', userId);
  if (error) throw new Error(error.message);
}

export function subscribeToNotifications(
  userId: string,
  onInsert: (notif: NotificationItem) => void,
): () => void {
  if (!isSupabaseConfigured) return () => {};
  const client = getSupabaseClient();
  const channel = client
    .channel(`notifications:${userId}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'notifications',
        filter: `user_id=eq.${userId}`,
      },
      (payload) => onInsert(payload.new as NotificationItem),
    )
    .subscribe();

  return () => {
    void client.removeChannel(channel);
  };
}
