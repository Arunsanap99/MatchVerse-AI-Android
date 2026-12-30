import { useEffect, useState } from 'react';
import { fetchFirestoreDiscoveryStatus, type FirestoreDiscoveryStatus } from './lib/api';

export function FirestoreStatusCard() {
  const [data, setData] = useState<FirestoreDiscoveryStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchFirestoreDiscoveryStatus();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Firebase discovery status');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (loading && !data) {
    return (
      <section className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-header">
          <div>
            <h2>Firebase Discovery &amp; Quota Status</h2>
            <p className="muted">Loading Firestore registry, quota, and queue metrics…</p>
          </div>
        </div>
      </section>
    );
  }

  if (error && !data) {
    return (
      <section className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-header">
          <div>
            <h2>Firebase Discovery &amp; Quota Status</h2>
            <p className="muted">{error}</p>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={() => void load()}>Retry</button>
        </div>
      </section>
    );
  }

  if (!data) return null;
  const q = data.firestoreQuota;
  const cp = data.migrationCheckpoint;
  const stats = data.catalogStats;
  const parity = data.catalogParity;
  const durableSpill = data.durableSpillQueue;
  const scanSummary = data.recentScanSummary;

  return (
    <section className="panel" style={{ marginBottom: 16 }}>
      <div className="panel-header">
        <div>
          <h2>Firebase Discovery &amp; Quota Status</h2>
          <p className="muted">
            Read Provider: <strong>{data.catalogProvider}</strong> · Ingestion Provider:{' '}
            <strong>{data.ingestionProvider}</strong> · Firestore:{' '}
            <strong>{data.firestoreConfigured ? 'Connected' : 'Not configured'}</strong> · Quota Day (PT):{' '}
            <strong>{q.dayUtc}</strong>
          </p>
        </div>
        <button className="btn btn-secondary btn-sm" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
          gap: 12,
          marginTop: 12,
        }}
      >
        <div className="stat-card">
          <div className="muted" style={{ fontSize: 12 }}>Daily Reads (Spark 50k)</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>{q.reads.toLocaleString()} / {q.readLimit.toLocaleString()}</div>
          <div className="muted" style={{ fontSize: 11 }}>{q.readPct}% of soft cap</div>
        </div>
        <div className="stat-card">
          <div className="muted" style={{ fontSize: 12 }}>Daily Writes (Spark 20k)</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>{q.writes.toLocaleString()} / {q.writeLimit.toLocaleString()}</div>
          <div className="muted" style={{ fontSize: 11 }}>
            {q.writePct}% · {q.remoteQuotaExhausted ? 'Remote 429 Exhausted' : q.throttled ? 'Throttled' : 'Healthy'}
            {q.lastSyncedAt ? ' · Synced' : ''}
          </div>
        </div>
        <div className="stat-card">
          <div className="muted" style={{ fontSize: 12 }}>Catalog Stats</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>{stats ? stats.published_jobs.toLocaleString() : '—'}</div>
          <div className="muted" style={{ fontSize: 11 }}>
            {stats ? `${stats.total_companies.toLocaleString()} companies · ${stats.total_sources} sources` : 'No stats doc'}
          </div>
        </div>
        <div className="stat-card">
          <div className="muted" style={{ fontSize: 12 }}>Migration Checkpoint</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>{cp ? cp.total_migrated.toLocaleString() : '—'}</div>
          <div className="muted" style={{ fontSize: 11 }}>
            {cp ? `${cp.status} · ${cp.pending_count.toLocaleString()} pending` : 'Not started'}
          </div>
        </div>
        <div className="stat-card">
          <div className="muted" style={{ fontSize: 12 }}>Durable Spill Queue</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>
            {durableSpill ? durableSpill.pending.toLocaleString() : data.externalSpillQueueCount}
          </div>
          <div className="muted" style={{ fontSize: 11 }}>
            {durableSpill
              ? `${durableSpill.processing} processing · ${durableSpill.dead_letter} dead · ${data.externalSpillQueueCount} local`
              : `Discovery: ${data.discoveryQueue.pending} pending / ${data.discoveryQueue.cacheEntries} cached`}
          </div>
        </div>
        {scanSummary && (
          <div className="stat-card">
            <div className="muted" style={{ fontSize: 12 }}>24h Scans &amp; Saves</div>
            <div style={{ fontSize: 18, fontWeight: 600 }}>
              {scanSummary.jobsInserted.toLocaleString()} saved / {scanSummary.jobsFetched.toLocaleString()} fetched
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              {scanSummary.runsCount} runs · {scanSummary.jobsQueuedPending} queued · {scanSummary.failedRuns} failed
            </div>
          </div>
        )}
        <div className="stat-card">
          <div className="muted" style={{ fontSize: 12 }}>Catalog Parity &amp; Cutover</div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>
            {parity ? (parity.readyForAutoCutover ? 'Ready' : parity.parityVerified ? 'Verified' : 'Pending') : '—'}
          </div>
          <div className="muted" style={{ fontSize: 11 }}>
            {parity
              ? parity.reasons.length
                ? parity.reasons.slice(0, 2).join(' · ')
                : 'Supabase & Firestore counts match'
              : 'Not checked'}
          </div>
        </div>
      </div>
    </section>
  );
}
