import { useCallback, useEffect, useState } from 'react';
import { fetchJson } from './lib/api';

interface PanIndiaRegion {
  code: string;
  name: string;
  kind: 'state' | 'ut';
  hubs: string[];
}

interface PanIndiaCategory {
  id: string;
  label: string;
}

interface PanIndiaStatus {
  regionCursor: number;
  categoryCursor: number;
  totalRuns: number;
  totalDiscovered: number;
  totalAtsBoardsRegistered: number;
  statesCount: number;
  unionTerritoriesCount: number;
  lastRunAt: string | null;
  lastRegion: string | null;
  lastCategory: string | null;
  providersConfigured: string[];
  regions: PanIndiaRegion[];
  categories: PanIndiaCategory[];
}

interface PanIndiaRunResult {
  regionsScanned: string[];
  categoriesScanned: string[];
  discoveredCount: number;
  officialJobsCount?: number;
  linkedinFallbackCount?: number;
  inserted?: number;
  updated?: number;
  persistStatus?: string;
  atsBoardsDiscovered: Array<{ type: string; slug: string; name: string }>;
  rejected: number;
  errors: number;
  sample: Array<{ title: string; companyName: string; location?: string; applyUrl?: string }>;
}

export function PanIndiaDiscoveryCard() {
  const [status, setStatus] = useState<PanIndiaStatus | null>(null);
  const [selectedState, setSelectedState] = useState('');
  const [city, setCity] = useState('');
  const [category, setCategory] = useState('software_it');
  const [keyword, setKeyword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PanIndiaRunResult | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await fetchJson<PanIndiaStatus>('/api/v1/admin/pan-india/status');
      setStatus(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load PAN India status');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runDiscovery = async (mode: 'jobs' | 'startups') => {
    setBusy(true);
    setError(null);
    try {
      const data = await fetchJson<PanIndiaRunResult>('/api/v1/admin/pan-india/discover', {
        method: 'POST',
        body: {
          state: selectedState || undefined,
          city: city.trim() || undefined,
          category: mode === 'startups' ? 'startup' : category || undefined,
          keyword: keyword.trim() || undefined,
          mode,
          registerAtsBoards: true,
        },
      });
      setResult(data);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PAN India discovery failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div>
          <h3 style={{ margin: 0 }}>PAN India Discovery Engine</h3>
          <p style={{ margin: '4px 0 0', fontSize: 12, opacity: 0.75 }}>
            {status
              ? `${status.statesCount} States + ${status.unionTerritoriesCount} UTs · Cursor #${status.regionCursor} · ${status.totalAtsBoardsRegistered} ATS boards registered · Providers: ${status.providersConfigured.join(', ') || 'none'}`
              : 'Loading status...'}
          </p>
        </div>
        <button className="btn" disabled={busy} onClick={() => void load()}>
          Refresh
        </button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
        <select value={selectedState} onChange={(e) => setSelectedState(e.target.value)}>
          <option value="">All India (Fair Round-Robin)</option>
          {(status?.regions ?? []).map((r) => (
            <option key={r.code} value={r.name}>
              {r.name} ({r.kind.toUpperCase()})
            </option>
          ))}
        </select>
        <input
          placeholder="City / District (e.g. Nashik)"
          value={city}
          onChange={(e) => setCity(e.target.value)}
        />
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          {(status?.categories ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
        <input
          placeholder="Keyword (optional)"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn primary" disabled={busy} onClick={() => void runDiscovery('jobs')}>
          {busy ? 'Discovering...' : selectedState || city ? 'Discover Region Jobs' : 'Discover All India Jobs'}
        </button>
        <button className="btn" disabled={busy} onClick={() => void runDiscovery('startups')}>
          Discover New Startups
        </button>
      </div>

      {error && (
        <div style={{ color: '#b91c1c', fontSize: 13 }}>{error}</div>
      )}

      {result && (
        <div style={{ fontSize: 13, borderTop: '1px solid #e5e7eb', paddingTop: 10 }}>
          <div>
            <strong>Regions:</strong> {result.regionsScanned.join(', ')} ·{' '}
            <strong>Discovered:</strong> {result.discoveredCount} ·{' '}
            <strong>ATS Boards:</strong> {result.atsBoardsDiscovered.length} ·{' '}
            <strong>Rejected:</strong> {result.rejected} ·{' '}
            <strong>Errors:</strong> {result.errors}
          </div>
          {result.sample.length > 0 && (
            <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
              {result.sample.slice(0, 6).map((j, i) => (
                <li key={`${j.applyUrl}-${i}`}>
                  <strong>{j.companyName}</strong> — {j.title} ({j.location})
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
