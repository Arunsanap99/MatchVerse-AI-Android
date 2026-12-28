export const OTA_CHECK_COOLDOWN_MS = 2 * 60 * 1000;
export const OTA_STARTUP_DELAY_MS = 1500;
export const OTA_BACKGROUND_APPLY_MS = 15 * 60 * 1000;
export const OTA_RELOAD_ATTEMPT_KEY = 'mv-ota-reload-attempt-v1';

const SENSITIVE_EXACT_ROUTES = new Set([
  '/auth',
  '/register',
  '/forgot-password',
  '/checkout',
  '/edit-profile',
  '/upload-resume',
  '/matchy',
  '/security',
  '/experience',
  '/skills',
  '/preferences',
  '/application-confirmation',
]);

const SENSITIVE_ROUTE_PREFIXES = ['/apply/', '/messages/', '/interview-prep'];

export function isSensitiveRoute(pathname: string | null | undefined): boolean {
  if (!pathname) return true;
  const clean = pathname.split('?')[0].split('#')[0];
  if (SENSITIVE_EXACT_ROUTES.has(clean)) return true;
  return SENSITIVE_ROUTE_PREFIXES.some((prefix) => clean.startsWith(prefix));
}

export interface ShouldCheckParams {
  platform: string;
  isDev: boolean;
  isEnabled: boolean;
  isEmergencyLaunch: boolean;
  inFlight: boolean;
  lastCheckAt: number | null;
  now: number;
  force?: boolean;
  cooldownMs?: number;
}

export function shouldCheckForOta({
  platform,
  isDev,
  isEnabled,
  isEmergencyLaunch,
  inFlight,
  lastCheckAt,
  now,
  force = false,
  cooldownMs = OTA_CHECK_COOLDOWN_MS,
}: ShouldCheckParams): boolean {
  if (platform !== 'android' || isDev || !isEnabled || inFlight) return false;
  if (isEmergencyLaunch && !force) return false;
  if (force) return true;
  if (lastCheckAt === null) return true;
  return now - lastCheckAt >= cooldownMs;
}

export interface ShouldAutoApplyParams {
  backgroundedAt: number | null;
  now: number;
  pathname: string | null | undefined;
  updateReady: boolean;
  pendingUpdateId: string | null;
  currentUpdateId: string | null;
  alreadyAttemptedId: string | null;
  isEmergencyLaunch: boolean;
  minBackgroundMs?: number;
}

export function shouldAutoApplyOnResume({
  backgroundedAt,
  now,
  pathname,
  updateReady,
  pendingUpdateId,
  currentUpdateId,
  alreadyAttemptedId,
  isEmergencyLaunch,
  minBackgroundMs = OTA_BACKGROUND_APPLY_MS,
}: ShouldAutoApplyParams): boolean {
  if (!updateReady || !pendingUpdateId || isEmergencyLaunch) return false;
  if (currentUpdateId && pendingUpdateId === currentUpdateId) return false;
  if (alreadyAttemptedId && alreadyAttemptedId === pendingUpdateId) return false;
  if (backgroundedAt === null || now - backgroundedAt < minBackgroundMs) return false;
  if (isSensitiveRoute(pathname)) return false;
  return true;
}

export function shortUpdateRef(value: string | null | undefined, length = 10): string {
  if (!value) return 'none';
  return value.length > length ? value.slice(0, length) : value;
}
