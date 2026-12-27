import { useEffect, useState } from 'react';
import { fetchJson } from './lib/api';

const base = '/api/v1/admin/releases';

export function ReleaseSettings() {
  const [email, set] = useState('matchverseai.support@gmail.com');
  const [status, report] = useState('');

  async function refresh() {
    try {
      const data = await fetchJson<{ email: string }>(base);
      set(data.email);
    } catch {
      report('Cannot read support contact settings. Check API access.');
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function save(nextEmail: string) {
    try {
      await fetchJson(base + '/support', { method: 'PUT', body: { email: nextEmail } });
      report('Contact saved');
      await refresh();
    } catch {
      report('Save failed. Check permissions and email format.');
    }
  }

  return (
    <section>
      <h3>Support contact</h3>
      <a href={'mailto:' + email + '?subject=MatchVerse%20Support'}>{email}</a>
      <button
        onClick={() =>
          void navigator.clipboard
            .writeText(email)
            .then(() => report('Copied'))
            .catch(() => report('Copy unavailable'))
        }
      >
        Copy Email
      </button>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save(String(new FormData(e.currentTarget).get('email') || ''));
        }}
      >
        <input
          key={email}
          name="email"
          aria-label="Support email"
          type="email"
          placeholder="matchverseai.support@gmail.com"
          defaultValue={email}
          required
        />
        <button>Save contact</button>
      </form>
      <p role="status">{status}</p>
    </section>
  );
}
