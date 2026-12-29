import { useCallback, useEffect, useState } from 'react';
import { adminApi } from './lib/api';

interface LogoFinderState {
  running: boolean;
  cancelRequested: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  scanned: number;
  updated: number;
  skippedNoDomain: number;
  failed: number;
  lastError: string | null;
  lastSamples: Array<{ name: string; domain: string; logoSource: string }>;
}

export function AutoLogoFinderCard() {
  const [state, setState] = useState<LogoFinderState | null>(null);
  const [batchSize, setBatchSize] = useState(50);
  const [maxCompanies, setMaxCompanies] = useState(200);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await adminApi.autoLogoStatus();
      setState(res.state);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load logo finder status');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const interval = setInterval(() => {
      void load();
    }, state?.running ? 2500 : 15000);
    return () => clearInterval(interval);
  }, [state?.running, load]);

  const handleStart = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await adminApi.autoLogoStart({ batchSize, maxCompanies });
      setState(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start logo discovery');
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await adminApi.autoLogoStop();
      setState(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to stop logo discovery');
    } finally {
      setBusy(false);
    }
  };

  const progressPct =
    state && maxCompanies > 0 ? Math.min(100, Math.round((state.scanned / maxCompanies) * 100)) : 0;

  return (
    <section className="panel" style={{ marginBottom: 16 }}>
      <div className="panel-header">
        <div>
          <h2>Auto Logo Finder (Verified Domains)</h2>
          <p className="muted">
            Multi-stage missing-logo discovery using verified websites, Wikidata SPARQL, and official JSON-LD metadata.
            No Bing scraping, Clearbit, slug-guessing, or SVGs.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <label className="muted" style={{ fontSize: 12 }}>
            Batch:{' '}
            <input
              type="number"
              min={10}
              max={100}
              value={batchSize}
              disabled={state?.running}
              onChange={(e) => setBatchSize(Math.min(100, Math.max(10, Number(e.target.value) || 50)))}
              style={{ width: 62, marginLeft: 4 }}
            />
          </label>
          <label className="muted" style={{ fontSize: 12 }}>
            Max:{' '}
            <input
              type="number"
              min={1}
              max={2000}
              value={maxCompanies}
              disabled={state?.running}
              onChange={(e) => setMaxCompanies(Math.min(2000, Math.max(1, Number(e.target.value) || 200)))}
              style={{ width: 70, marginLeft: 4 }}
            />
          </label>
          <button className="btn btn-primary btn-sm" onClick={() => void handleStart()} disabled={busy || state?.running}>
            {state?.running ? 'Running…' : state?.finishedAt ? 'Resume / Run Again' : 'Start'}
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => void handleStop()} disabled={busy || !state?.running}>
            Stop
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => void load()} disabled={busy}>
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="muted" style={{ color: '#ef4444', fontSize: 12, marginTop: 8 }}>
          {error}
        </div>
      )}
      {state?.lastError && (
        <div className="muted" style={{ color: '#ef4444', fontSize: 12, marginTop: 8 }}>
          Last error: {state.lastError}
        </div>
      )}

      <div style={{ marginTop: 12, height: 6, borderRadius: 4, background: 'rgba(148,163,184,0.2)', overflow: 'hidden' }}>
        <div
          style={{
            height: '100%',
            width: `${progressPct}%`,
            background: state?.failed ? '#f59e0b' : '#10b981',
            transition: 'width 200ms ease',
          }}
        />
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
          gap: 12,
          marginTop: 12,
        }}
      >
        <div className="stat-card">
          <div className="muted" style={{ fontSize: 12 }}>Status</div>
          <div style={{ fontSize: 16, fontWeight: 600 }}>
            {state?.running ? (state.cancelRequested ? 'Stopping…' : 'Running') : state?.finishedAt ? 'Completed' : 'Idle'}
          </div>
        </div>
        <div className="stat-card">
          <div className="muted" style={{ fontSize: 12 }}>Scanned</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>{(state?.scanned ?? 0).toLocaleString()}</div>
        </div>
        <div className="stat-card">
          <div className="muted" style={{ fontSize: 12 }}>Logos Updated</div>
          <div style={{ fontSize: 18, fontWeight: 600, color: '#10b981' }}>{(state?.updated ?? 0).toLocaleString()}</div>
        </div>
        <div className="stat-card">
          <div className="muted" style={{ fontSize: 12 }}>Skipped (No Domain)</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>{(state?.skippedNoDomain ?? 0).toLocaleString()}</div>
        </div>
        <div className="stat-card">
          <div className="muted" style={{ fontSize: 12 }}>Failed</div>
          <div style={{ fontSize: 18, fontWeight: 600, color: state?.failed ? '#ef4444' : undefined }}>
            {(state?.failed ?? 0).toLocaleString()}
          </div>
        </div>
      </div>

      {state && state.lastSamples.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>Recent verified logo discoveries</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {state.lastSamples.map((s) => (
              <div
                key={`${s.name}-${s.domain}`}
                className="stat-card"
                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px' }}
              >
                <img
                  src={`https://www.google.com/s2/favicons?sz=64&domain=${encodeURIComponent(s.domain)}`}
                  alt={s.name}
                  width={20}
                  height={20}
                  style={{ borderRadius: 4, objectFit: 'contain' }}
                  loading="lazy"
                />
                <div style={{ fontSize: 12 }}>
                  <div style={{ fontWeight: 600 }}>{s.name}</div>
                  <div className="muted" style={{ fontSize: 11 }}>{s.domain} · {s.logoSource}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
