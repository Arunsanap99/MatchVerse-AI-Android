export type Release = {
  code: number;
  minimum: number;
  version: string;
  sha256: string;
  url: string;
  notes: string;
  size_bytes?: number | null;
  runtime_version?: string | null;
};

export function availableRelease(r: Release, current: number): boolean {
  try {
    const url = new URL(r.url);
    return (
      Number.isSafeInteger(current) &&
      current > 0 &&
      Number.isSafeInteger(r.code) &&
      r.code > current &&
      Number.isSafeInteger(r.minimum) &&
      r.minimum > 0 &&
      r.minimum <= r.code &&
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      /^[0-9a-f]{64}$/i.test(r.sha256)
    );
  } catch {
    return false;
  }
}

export function isUpdateRequired(r: Release, installedCode: number): boolean {
  return Number.isSafeInteger(installedCode) && installedCode > 0 && installedCode < r.minimum;
}

export function shouldClearUpdateState(installedCode: number, targetCode: number): boolean {
  return (
    Number.isSafeInteger(installedCode) &&
    installedCode > 0 &&
    Number.isSafeInteger(targetCode) &&
    installedCode >= targetCode
  );
}

export function formatBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}
