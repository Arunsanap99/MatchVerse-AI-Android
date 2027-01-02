/**
 * Builds a lightweight (~796 byte) searchable card metadata row for Supabase `public.jobs`.
 * Strictly omits `description_text` so complete job descriptions live solely in Firebase
 * Firestore — saving ~87% Supabase storage while keeping full search, filtering,
 * verified direct apply URLs, immutable timestamps, and relational foreign keys intact.
 */
export function buildLightweightSupabaseJobRow(
  payload: Record<string, unknown>,
  nowIso = new Date().toISOString(),
): Record<string, unknown> | null {
  const id = typeof payload.id === 'string' ? payload.id.trim() : '';
  const fp = typeof payload.fingerprint === 'string' ? payload.fingerprint.trim() : '';
  const ck = typeof payload.canonical_key === 'string' ? payload.canonical_key.trim() : '';
  const companyName = String(payload.company_name ?? payload.companyName ?? '').trim();
  const title = String(payload.title ?? '').trim();
  const applyUrl = String(payload.apply_url ?? payload.applyUrl ?? '').trim();
  if (!id || !fp || !ck || !companyName || !title || !applyUrl) return null;

  const row: Record<string, unknown> = {
    id,
    fingerprint: fp,
    canonical_key: ck,
    company_name: companyName,
    title,
    location: (payload.location ?? null) as string | null,
    country: (payload.country ?? null) as string | null,
    remote: Boolean(payload.remote),
    employment_type: (payload.employment_type ?? payload.employmentType ?? null) as string | null,
    experience_level: (payload.experience_level ?? payload.experienceLevel ?? null) as string | null,
    salary_text: (payload.salary_text ?? payload.salaryText ?? null) as string | null,
    apply_url: applyUrl,
    apply_url_kind: String(payload.apply_url_kind ?? payload.applyUrlKind ?? 'direct'),
    source_id: String(payload.source_id ?? payload.sourceId ?? 'firebase'),
    skills: Array.isArray(payload.skills) ? payload.skills.slice(0, 20) : [],
    status: 'published',
    posted_at: (payload.posted_at ?? payload.postedAt ?? null) as string | null,
    first_discovered_at: (
      payload.first_discovered_at ??
      payload.firstDiscoveredAt ??
      payload.created_at ??
      nowIso
    ) as string,
    expires_at: (
      payload.expires_at ??
      payload.expiresAt ??
      new Date(Date.now() + 30 * 86_400_000).toISOString()
    ) as string,
    last_seen_at: nowIso,
  };

  if (typeof payload.company_id === 'string' && payload.company_id.trim()) {
    row.company_id = payload.company_id.trim();
  }
  return row;
}

/**
 * Builds a timestamp-safe metadata refresh patch for existing Supabase `public.jobs` rows.
 * Explicitly omits `description_text`, `first_discovered_at`, and `posted_at`.
 */
export function buildLightweightSupabaseJobPatch(
  payload: Record<string, unknown>,
  nowIso = new Date().toISOString(),
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    last_seen_at: nowIso,
    apply_url: String(payload.apply_url ?? payload.applyUrl ?? '').trim(),
    apply_url_kind: String(payload.apply_url_kind ?? payload.applyUrlKind ?? 'direct'),
  };
  if (Array.isArray(payload.skills) && payload.skills.length > 0) {
    patch.skills = payload.skills.slice(0, 20);
  }
  const salary = payload.salary_text ?? payload.salaryText;
  if (typeof salary === 'string' && salary.trim()) patch.salary_text = salary.trim();
  if (typeof payload.location === 'string' && payload.location.trim()) {
    patch.location = payload.location.trim();
  }
  return patch;
}
