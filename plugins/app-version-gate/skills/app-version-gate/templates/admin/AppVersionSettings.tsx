'use client';
// Admin form for the version gate: one column per platform. Plain React and HTML, so restyle it
// with the admin's own components. Saves with PATCH and shows the server's error word for word:
// the rules (and their messages) live in shared/appVersion.ts.
import { useEffect, useState } from 'react';

type Platform = 'android' | 'ios';
interface PlatformVersionSettings { min: string; latest: string; storeUrl: string; releaseNotes: string }
type VersionSettings = Record<Platform, PlatformVersionSettings>;

const LABEL: Record<Platform, string> = { android: 'Android', ios: 'iOS' };

export function AppVersionSettings({ endpoint = '/api/admin/app-version' }: { endpoint?: string }) {
  const [saved, setSaved] = useState<VersionSettings | null>(null);
  const [form, setForm] = useState<VersionSettings | null>(null);
  const [status, setStatus] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(endpoint, { credentials: 'include' }).then((r) => r.json()).then((s) => { setSaved(s); setForm(s); })
      .catch(() => setStatus({ kind: 'error', text: 'Could not load the version settings.' }));
  }, [endpoint]);

  if (!form || !saved) return <p>{status?.text ?? 'Loading…'}</p>;

  const set = (p: Platform, key: keyof PlatformVersionSettings, value: string) =>
    setForm({ ...form, [p]: { ...form[p], [key]: value } });

  const save = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch(endpoint, {
        method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form),
      });
      const body = await res.json();
      if (!res.ok) { setStatus({ kind: 'error', text: body.error ?? 'Could not save.' }); return; }
      setSaved(body); setForm(body);
      setStatus({ kind: 'ok', text: 'Saved. Apps pick this up the next time they open.' });
    } catch {
      setStatus({ kind: 'error', text: 'Could not save. Check your connection and try again.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="app-version-title">
      <h2 id="app-version-title">App versions</h2>
      <p>
        Below the <strong>minimum</strong>, the app is blocked until the person updates. Below the <strong>latest</strong>,
        it asks once and lets them carry on. Set the latest only once the new version is live in that store.
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 24 }}>
        {(['android', 'ios'] as const).map((p) => {
          const newLatest = form[p].latest !== saved[p].latest;
          return (
            <fieldset key={p} style={{ display: 'grid', gap: 12 }}>
              <legend>{LABEL[p]}</legend>
              <label>Latest version
                <input value={form[p].latest} onChange={(e) => set(p, 'latest', e.target.value)} placeholder="1.4.0" inputMode="decimal" />
              </label>
              <label>Minimum version (blocks older apps)
                <input value={form[p].min} onChange={(e) => set(p, 'min', e.target.value)} placeholder="1.2.0" inputMode="decimal" />
              </label>
              <label>Store link
                <input value={form[p].storeUrl} onChange={(e) => set(p, 'storeUrl', e.target.value)} placeholder="https://" type="url" />
              </label>
              <label>What's new in {form[p].latest || 'this version'} (one change per line)
                <textarea rows={5} maxLength={1000} value={form[p].releaseNotes} onChange={(e) => set(p, 'releaseNotes', e.target.value)}
                  placeholder={'Added dark mode\nFixed a crash when opening orders'} />
              </label>
              {newLatest && form[p].releaseNotes === saved[p].releaseNotes && (
                <p role="note">You changed the latest version. Write what changed in it before saving.</p>
              )}
            </fieldset>
          );
        })}
      </div>
      <button type="button" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      {status && <p role={status.kind === 'error' ? 'alert' : 'status'}>{status.text}</p>}
    </section>
  );
}
