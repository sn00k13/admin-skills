// Next.js App Router wiring for the version gate.
//   app/api/app-version/route.ts         → the public GET below
//   app/api/admin/app-version/route.ts   → the admin GET/PATCH below (behind the project's admin auth)
// Copy shared/appVersion.ts into the project (e.g. lib/appVersion.ts) and import from it.
import { NextResponse, type NextRequest } from 'next/server';
import { DEFAULT_VERSION_SETTINGS, applyVersionUpdate, parsePlatform, policyFor, type VersionSettings } from '@/lib/appVersion';

// ─── Storage and auth: replace with the project's own ────────────────────────
declare function loadSettings(): Promise<VersionSettings | null>;
declare function saveSettings(settings: VersionSettings, changedBy: string): Promise<void>;
declare function requireAdmin(req: NextRequest): Promise<{ id: string } | null>;

const current = async (): Promise<VersionSettings> => {
  const s = await loadSettings();
  return { android: { ...DEFAULT_VERSION_SETTINGS.android, ...s?.android }, ios: { ...DEFAULT_VERSION_SETTINGS.ios, ...s?.ios } };
};

// ─── app/api/app-version/route.ts ────────────────────────────────────────────
// Public, no auth: a phone too old to sign in must still be able to ask.
export async function GET(req: NextRequest) {
  const policy = policyFor(await current(), parsePlatform(req.nextUrl.searchParams.get('platform')));
  return NextResponse.json(policy, { headers: { 'Cache-Control': 'public, max-age=60' } });
}

// ─── app/api/admin/app-version/route.ts ──────────────────────────────────────
export async function adminGET(req: NextRequest) {
  if (!(await requireAdmin(req))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  return NextResponse.json(await current());
}

export async function adminPATCH(req: NextRequest) {
  const admin = await requireAdmin(req);
  if (!admin) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const result = applyVersionUpdate(await current(), await req.json().catch(() => null));
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
  await saveSettings(result.settings, admin.id);
  return NextResponse.json(result.settings);
}
// In the admin route file, export these as `GET` and `PATCH`.
