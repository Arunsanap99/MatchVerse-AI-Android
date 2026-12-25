import {ReleaseSettings} from './ReleaseSettings';
import { useEffect, useState } from 'react';
import { adminApi, type Ticket } from './lib/api';
function Case({ item, refresh }: { item: Ticket; refresh: () => void }) {
  const [body, edit] = useState(''),
    [key, reset] = useState(() => crypto.randomUUID()),
    [busy, lock] = useState(false),
    [error, setError] = useState('');
  async function run(task: () => Promise<unknown>, reply = false) {
    lock(true);
    setError('');
    try {
      await task();
      if (reply) {
        edit('');
        reset(crypto.randomUUID());
      }
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      lock(false);
    }
  }
  return (
    <details className="card" style={{ marginBottom: 10 }}>
      <summary style={{ cursor: 'pointer' }}>
        <b>{item.subject}</b> | {item.category} | {item.priority} | {item.status} |{' '}
        {new Date(item.created_at).toLocaleString()}
      </summary>
      <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.body}</p>
      {item.job_id && (
        <p>
          Reported job <code>{item.job_id}</code>
        </p>
      )}
      <label>
        Priority{' '}
        <select
          disabled={busy}
          value={item.priority}
          onChange={(e) => run(() => adminApi.ticketUpdate(item.id, item.status, e.target.value))}
        >
          {['normal', 'high', 'urgent'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      <label>
        {' '}
        Status{' '}
        <select
          disabled={busy}
          value={item.status}
          onChange={(e) => run(() => adminApi.ticketUpdate(item.id, e.target.value, item.priority))}
        >
          {['open', 'in_progress', 'resolved'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      {item.support_replies.map((r) => (
        <p key={r.id}>
          {new Date(r.created_at).toLocaleString()} | {r.body}
        </p>
      ))}
      <textarea
        style={{ display: 'block', width: '100%', minHeight: 90, marginBlock: 12 }}
        maxLength={4000}
        placeholder="Reply visible to the candidate"
        value={body}
        disabled={busy}
        onChange={(e) => {edit(e.target.value);reset(crypto.randomUUID())}}
      />
      <button
        className="btn btn-primary"
        disabled={busy || !body.trim()}
        onClick={() => run(() => adminApi.reply(item.id, body, key), true)}
      >
        Post reply
      </button>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
export function Support() {
  const [page, move] = useState(0),
    [status, filter] = useState(''),
    [rev, reload] = useState(0),
    [error, fail] = useState('');
  const [items, set] = useState<Ticket[]>([]),
    [mail, show] = useState<Awaited<ReturnType<typeof adminApi.mail>>>();
  const refresh = () => reload((x) => x + 1);
  useEffect(() => {
    let live = true;
    fail('');
    adminApi
      .tickets(status, page * 40)
      .then((r) => {
        if (live) set(r.items);
      })
      .catch((e) => {
        if (live) fail(e.message);
      });
    adminApi
      .mail()
      .then((m) => {
        if (live) show(m);
      })
      .catch((e) => {
        if (live) fail(e.message);
      });
    return () => {
      live = false;
    };
  }, [page, status, rev]);
  return (
    <section>
      <div className="card">
        <h2>Candidate support</h2><ReleaseSettings/>
        <select
          value={status}
          onChange={(e) => {
            filter(e.target.value);
            move(0);
          }}
        >
          <option value="">All tickets</option>
          {['open', 'in_progress', 'resolved'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <button disabled={!page} onClick={() => move(page - 1)}>
          Previous
        </button>{' '}
        {page + 1}{' '}
        <button disabled={items.length < 40} onClick={() => move(page + 1)}>
          Next
        </button>{' '}
        <button onClick={refresh}>Refresh</button>
        {error ? <p role="alert">{error}</p> : !items.length && <p>No tickets in this view.</p>}
      </div>
      {items.map((t) => (
        <Case key={t.id} item={t} refresh={refresh} />
      ))}
      <div className="card">
        <h3>Email delivery</h3>
        <p>SMTP {mail?.state || 'unconfigured'}</p>{mail?.reason&&<p role='status'>{mail.reason}</p>}
        <button
          onClick={() =>
            adminApi
              .verifyMail()
              .then(refresh)
              .catch((e) => fail(e.message))
          }
        >
          Verify connection without sending
        </button>
        {mail?.queueAvailable ? (
          <table>
            <thead>
              <tr>
                <th>Updated</th>
                <th>Type</th>
                <th>Status</th>
                <th>Attempts</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {mail.items.map((x) => (
                <tr key={x.id}>
                  <td>{new Date(x.updated_at).toLocaleString()}</td>
                  <td>{x.kind}</td>
                  <td>{x.status}</td>
                  <td>{x.attempts}</td>
                  <td>{x.last_error}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p>Delivery log unavailable</p>
        )}
      </div>
    </section>
  );
}
