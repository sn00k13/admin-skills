// App version gate: the pure rules, shared by server, admin and app. No imports, no I/O.
//
// The server stores, per platform, the oldest version still allowed (`min`), the newest one in
// the store (`latest`), the store link, and what changed in `latest`. The app compares its own
// installed version against that:
//   below min     → 'required'   blocked until updated
//   below latest  → 'available'  asked once, can carry on
//   otherwise     → 'ok'
// A failed check must let the app run: being offline must never lock anyone out.

export type AppPlatform = 'android' | 'ios';
export type UpdateState = 'ok' | 'available' | 'required';

/** What GET /app-version?platform= returns. */
export interface VersionPolicy {
  min: string;
  latest: string;
  storeUrl: string | null;
  /** What changed in `latest`, one short line each. Empty when none were written. */
  notes: string[];
}

/** What the admin edits and the server stores, one per platform. */
export interface PlatformVersionSettings {
  min: string;
  latest: string;
  storeUrl: string;
  /** One change per line, as typed in the admin form. */
  releaseNotes: string;
}

export type VersionSettings = Record<AppPlatform, PlatformVersionSettings>;

export const PLATFORMS: AppPlatform[] = ['android', 'ios'];
export const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
export const RELEASE_NOTES_MAX_LENGTH = 1000;

export const DEFAULT_PLATFORM_SETTINGS: PlatformVersionSettings = { min: '0.0.0', latest: '0.0.0', storeUrl: '', releaseNotes: '' };
export const DEFAULT_VERSION_SETTINGS: VersionSettings = { android: { ...DEFAULT_PLATFORM_SETTINGS }, ios: { ...DEFAULT_PLATFORM_SETTINGS } };

const parts = (v: string) => v.split('.').map((p) => Number.parseInt(p, 10) || 0);

/** x.y.z compared by number, so 1.10.0 is newer than 1.9.0. Missing or non-numeric parts count as 0. */
export const compareVersions = (a: string, b: string): number => {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

export const isOlder = (a: string, b: string): boolean => compareVersions(a, b) < 0;

export const updateState = (policy: VersionPolicy, installed: string): UpdateState => {
  if (isOlder(installed, policy.min)) return 'required';
  if (isOlder(installed, policy.latest)) return 'available';
  return 'ok';
};

/** One change per line. A leading "-", "*" or "•" is dropped so the app draws its own bullets; blank lines are ignored. */
export const parseReleaseNotes = (raw: string): string[] =>
  raw.split(/\r?\n/).map((line) => line.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean);

export const parsePlatform = (raw: unknown): AppPlatform => (raw === 'ios' ? 'ios' : 'android');

/** Server side: the stored settings → what the app is told. */
export const policyFor = (settings: VersionSettings, platform: AppPlatform): VersionPolicy => {
  const s = settings[platform] ?? DEFAULT_PLATFORM_SETTINGS;
  return { min: s.min, latest: s.latest, storeUrl: s.storeUrl || null, notes: parseReleaseNotes(s.releaseNotes) };
};

/**
 * App side: whatever the server sent → a policy, or null when it is not one. Null means "let the app
 * run". Older servers that send no notes still work.
 */
export const readPolicy = (data: unknown): VersionPolicy | null => {
  const d = data as Record<string, unknown> | null;
  if (!d || typeof d.min !== 'string' || typeof d.latest !== 'string') return null;
  if (!VERSION_PATTERN.test(d.min) || !VERSION_PATTERN.test(d.latest)) return null;
  const notes = Array.isArray(d.notes) ? d.notes.filter((n): n is string => typeof n === 'string' && n.trim() !== '') : [];
  const storeUrl = typeof d.storeUrl === 'string' && /^https:\/\//.test(d.storeUrl) ? d.storeUrl : null;
  return { min: d.min, latest: d.latest, storeUrl, notes };
};

/**
 * Admin side: checks an edit and returns the new settings, or the first problem in plain words.
 * `body` is { android?: Partial<PlatformVersionSettings>, ios?: Partial<PlatformVersionSettings> }.
 */
export const applyVersionUpdate = (
  current: VersionSettings,
  body: unknown,
): { ok: true; settings: VersionSettings } | { ok: false; error: string } => {
  const next: VersionSettings = { android: { ...current.android }, ios: { ...current.ios } };
  const input = (body ?? {}) as Partial<Record<AppPlatform, Record<string, unknown>>>;

  for (const platform of PLATFORMS) {
    const edit = input[platform];
    if (!edit || typeof edit !== 'object') continue;
    const name = platform === 'ios' ? 'iOS' : 'Android';
    const was = current[platform];
    const s = next[platform];

    for (const key of ['min', 'latest'] as const) {
      if (edit[key] === undefined || edit[key] === null) continue;
      const raw = String(edit[key]).trim();
      if (!VERSION_PATTERN.test(raw)) return { ok: false, error: `${name} ${key === 'min' ? 'minimum' : 'latest'} version must look like 1.2.0.` };
      s[key] = raw;
    }
    if (edit.storeUrl !== undefined && edit.storeUrl !== null) {
      const raw = String(edit.storeUrl).trim();
      if (raw && !/^https:\/\/\S+$/.test(raw)) return { ok: false, error: `${name} store link must be an https link.` };
      s.storeUrl = raw;
    }
    if (typeof edit.releaseNotes === 'string') {
      const notes = edit.releaseNotes.trim();
      if (notes.length > RELEASE_NOTES_MAX_LENGTH) return { ok: false, error: `${name} release notes must be ${RELEASE_NOTES_MAX_LENGTH} characters or fewer.` };
      s.releaseNotes = notes;
    }

    if (compareVersions(s.min, s.latest) > 0) return { ok: false, error: `${name}: the minimum version cannot be higher than the latest version.` };
    // Blocking people with no way to update would lock them out for good.
    if (compareVersions(s.min, '0.0.0') > 0 && !s.storeUrl) return { ok: false, error: `${name}: add the store link before setting a minimum version.` };
    // A new latest version must say what changed in it, never reuse the last version's list.
    if (s.latest !== was.latest && (parseReleaseNotes(s.releaseNotes).length === 0 || s.releaseNotes === was.releaseNotes)) {
      return { ok: false, error: `${name}: write what changed in version ${s.latest} (new features and bugs fixed) before setting it as the latest version.` };
    }
  }
  return { ok: true, settings: next };
};
