// Express wiring for the version gate. Adapt `loadSettings` / `saveSettings` to the project's
// settings storage (a settings table row, a JSON column, a key-value store). Keep the rules in
// shared/appVersion.ts: copy that file into the backend and import from it.
import { Router, type Request, type Response, type NextFunction } from 'express';
import {
  DEFAULT_VERSION_SETTINGS, applyVersionUpdate, parsePlatform, policyFor, type VersionSettings,
} from './appVersion';

// ─── Storage: replace with the project's own ─────────────────────────────────
// e.g. Prisma: const row = await prisma.setting.findUnique({ where: { key: 'appVersion' } });
//              return { ...DEFAULT_VERSION_SETTINGS, ...(row?.value as VersionSettings) };
declare function loadSettings(): Promise<VersionSettings | null>;
declare function saveSettings(settings: VersionSettings, changedBy: string): Promise<void>;

const current = async (): Promise<VersionSettings> => {
  const s = await loadSettings();
  return { android: { ...DEFAULT_VERSION_SETTINGS.android, ...s?.android }, ios: { ...DEFAULT_VERSION_SETTINGS.ios, ...s?.ios } };
};

// ─── Public: GET /app-version?platform=android|ios ───────────────────────────
// No auth: a phone too old to sign in must still be able to ask. Rate-limit it like other public
// reads, and let it be cached briefly (a minute) if traffic is high.
export const appVersionRouter = Router();
appVersionRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.set('Cache-Control', 'public, max-age=60');
    res.json(policyFor(await current(), parsePlatform(req.query.platform)));
  } catch (err) {
    next(err);
  }
});

// ─── Admin: GET and PATCH the settings ───────────────────────────────────────
// Mount behind the project's admin auth middleware, e.g.
//   app.use('/admin/app-version', requireAdmin, adminAppVersionRouter);
export const adminAppVersionRouter = Router();
adminAppVersionRouter.get('/', async (_req, res, next) => {
  try { res.json(await current()); } catch (err) { next(err); }
});
adminAppVersionRouter.patch('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = applyVersionUpdate(await current(), req.body);
    if (!result.ok) return res.status(400).json({ error: result.error });
    // Record who changed it: forcing an update affects every user, so it belongs in the audit log.
    await saveSettings(result.settings, String((req as Request & { user?: { id?: string } }).user?.id ?? 'unknown'));
    return res.json(result.settings);
  } catch (err) {
    return next(err);
  }
});

// In server.ts:
//   app.use('/api/v1/app-version', publicLimiter, appVersionRouter);
//   app.use('/api/v1/admin/app-version', requireAdmin, adminAppVersionRouter);
