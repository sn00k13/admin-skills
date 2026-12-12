// Outreach guardrails: bulk SMS and email that a person previews and confirms, with the safeguards
// built in. Database-agnostic: the engine talks to an `OutreachStore` you implement over your own
// tables (see schema.sql / schema.prisma) and to `Senders` (see providers.ts).
//
//   rules    smsSegments, composeSms, composeEmail, smsTemplateProblem, validateContent, skipReason
//   engine   previewBroadcast → startBroadcast → runSweep (from a scheduler) → deliverBatch
//   opt-out  optOut / optIn, stop codes, List-Unsubscribe headers
//
// Safeguards (do not remove):
//   • every message carries an opt-out link; emails also get one-click List-Unsubscribe headers
//   • a suppression list keyed by phone/email, so an opt-out survives the contact being deleted or re-imported
//   • a per-contact frequency cap and a per-channel daily cap
//   • eligibility re-checked at send time (someone who opts out after you press send is skipped)
//   • each recipient is claimed before sending, and an interrupted send is failed, never retried:
//     nobody gets the same message twice
//   • SMS only to mobiles, and limited to a set number of pages so the cost is known up front
import { randomInt } from 'node:crypto';

export type Channel = 'SMS' | 'EMAIL';
export const CHANNELS: Channel[] = ['SMS', 'EMAIL'];
export type RecipientStatus = 'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
export type BroadcastStatus = 'SENDING' | 'SENT' | 'CANCELLED';

export class OutreachError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

// ─── Configuration ───────────────────────────────────────────────────────────

export interface OutreachConfig {
  /** Sender name: SMS prefix ("Acme: ...") and email signature. */
  brand: string;
  /** Public base URL of the opt-out page, e.g. https://acme.example. Links are `${base}/stop/<code>`. */
  optOutBaseUrl: string;
  /** One sentence for the email footer: why this person is getting the message. */
  whyYouGotThis: string;
  /** Postal address for the email footer (required by CAN-SPAM in the US, good practice everywhere). */
  postalAddress?: string;
  frequencyCapHours?: number;          // default 72
  dailyCap?: Partial<Record<Channel, number>>; // default SMS 300, EMAIL 500 (counted per rolling 24 h)
  maxAudience?: number;                // default 2000
  smsMaxPages?: number;                // default 2
  limits?: Partial<{ smsBody: number; emailBody: number; emailSubject: number; name: number }>;
  /** True when the number can receive SMS. Default: any number. See isNigerianMobile for an example. */
  isMobile?: (phone: string) => boolean;
  /** Cost of one SMS page in your currency, for the preview. Null hides the estimate. */
  smsCostPerPage?: number | null;
  stuckSendingMinutes?: number;        // default 10
}

const conf = (c: OutreachConfig) => ({
  frequencyCapHours: c.frequencyCapHours ?? 72,
  dailyCap: { SMS: c.dailyCap?.SMS ?? 300, EMAIL: c.dailyCap?.EMAIL ?? 500 } as Record<Channel, number>,
  maxAudience: c.maxAudience ?? 2000,
  smsMaxPages: c.smsMaxPages ?? 2,
  limits: { smsBody: 240, emailBody: 1500, emailSubject: 120, name: 120, ...c.limits },
  isMobile: c.isMobile ?? (() => true),
  stuckMs: (c.stuckSendingMinutes ?? 10) * 60_000,
});

// ─── Contacts ────────────────────────────────────────────────────────────────

export interface Contact {
  id: string;
  /** Business or account name. */
  name: string;
  /** A person's name, if known. */
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  /** The person asked to stop. */
  optedOut: boolean;
  /** Any other reason this contact must not get marketing, e.g. "Already a customer". */
  doNotContactReason?: string | null;
}

/** Last 10 digits: one key for the same number written different ways. */
export const phoneKey = (phone?: string | null): string | null => {
  const d = String(phone ?? '').replace(/\D/g, '');
  return d.length >= 7 ? d.slice(-10) : null;
};
export const emailKey = (email?: string | null): string | null => {
  const e = String(email ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
};
export const suppressionKey = (channel: Channel, key: string) => `${channel}:${key}`;

/** Example isMobile for Nigeria: 070/080/081/090/091 ranges (last 10 digits start 7/8/9 then 0/1). */
export const isNigerianMobile = (phone: string) => /^[789][01]\d{8}$/.test(phoneKey(phone) ?? '');

// ─── SMS length ──────────────────────────────────────────────────────────────

const GSM_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'.split(''),
);
const GSM_EXTENDED = new Set('^{}\\[~]|€'.split(''));

/** Pages a message costs: 160/153 characters in plain GSM text, 70/67 once it holds emoji or other characters outside GSM. */
export const smsSegments = (text: string): { pages: number; length: number; unicode: boolean } => {
  let units = 0;
  let unicode = false;
  for (const ch of text) {
    if (GSM_BASIC.has(ch)) units += 1;
    else if (GSM_EXTENDED.has(ch)) units += 2;
    else { unicode = true; break; }
  }
  if (unicode) {
    const length = text.length; // UTF-16 code units: how a unicode SMS is counted
    return { pages: length === 0 ? 0 : length <= 70 ? 1 : Math.ceil(length / 67), length, unicode };
  }
  return { pages: units === 0 ? 0 : units <= 160 ? 1 : Math.ceil(units / 153), length: units, unicode };
};

// ─── Composing ───────────────────────────────────────────────────────────────

const firstWord = (s: string) => s.trim().split(/\s+/)[0] ?? '';

/** {{name}} = the person's first name, else the business name; {{business}} = the business name. */
export const personalize = (text: string, c: Pick<Contact, 'name' | 'contactName'>): string => {
  const person = firstWord(c.contactName ?? '');
  const business = c.name.trim().slice(0, 40);
  return text
    .replace(/\{\{\s*name\s*\}\}/gi, () => (person || business || 'there').slice(0, 40))
    .replace(/\{\{\s*business\s*\}\}/gi, () => business || 'your business');
};

export const STOP_CODE_LENGTH = 10;
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Unguessable code for an opt-out link. Store one per contact. */
export const newStopCode = () => Array.from({ length: STOP_CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
export const isStopCode = (code: unknown): code is string =>
  typeof code === 'string' && code.length === STOP_CODE_LENGTH && /^[A-Za-z0-9]+$/.test(code);

export const stopUrl = (cfg: OutreachConfig, code: string) => `${cfg.optOutBaseUrl.replace(/\/+$/, '')}/stop/${code}`;
/** Shown in SMS: no scheme, shorter, and phones still make it tappable. */
export const stopLinkForSms = (cfg: OutreachConfig, code: string) => stopUrl(cfg, code).replace(/^https?:\/\//i, '');

export const composeSms = (cfg: OutreachConfig, body: string, c: Pick<Contact, 'name' | 'contactName'>, code: string) =>
  `${cfg.brand}: ${personalize(body.trim(), c)} Opt out: ${stopLinkForSms(cfg, code)}`;

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface ComposedEmail { subject: string; text: string; html: string; headers: Record<string, string> }

/** The email with its footer (why, who, address, opt-out) and one-click unsubscribe headers (RFC 8058). */
export const composeEmail = (
  cfg: OutreachConfig, content: { body: string; emailSubject: string; ctaUrl?: string | null; ctaLabel?: string },
  c: Pick<Contact, 'name' | 'contactName'>, code: string,
): ComposedEmail => {
  const url = stopUrl(cfg, code);
  const body = personalize(content.body.trim(), c);
  const footer = [cfg.whyYouGotThis, cfg.postalAddress ? `${cfg.brand}, ${cfg.postalAddress}` : cfg.brand].join(' ');
  const cta = content.ctaUrl ? `${content.ctaLabel ?? 'Learn more'}: ${content.ctaUrl}\n\n` : '';
  return {
    subject: personalize(content.emailSubject.trim(), c),
    text: `${body}\n\n${cta}--\n${footer}\nDon't want these emails? ${url}`,
    html: `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.6;color:#222;max-width:560px">
<p style="white-space:pre-wrap;margin:0">${escapeHtml(body)}</p>
${content.ctaUrl ? `<p style="margin:24px 0 0"><a href="${escapeHtml(content.ctaUrl)}">${escapeHtml(content.ctaLabel ?? 'Learn more')}</a></p>` : ''}
<p style="margin:32px 0 0;font-size:12px;color:#777">${escapeHtml(footer)} <a href="${escapeHtml(url)}" style="color:#777">Stop these emails</a>.</p>
</div>`,
    headers: { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
};

// ─── Checking content before anyone sends it ─────────────────────────────────

export interface BroadcastContent { channels: Channel[]; body: string; emailSubject: string | null; ctaUrl: string | null }

const WORST_CASE: Pick<Contact, 'name' | 'contactName'> = { name: 'N'.repeat(40), contactName: null };

/** Checks an SMS template with the longest names and the opt-out link added. Returns a problem or null. */
export const smsTemplateProblem = (cfg: OutreachConfig, body: string): string | null => {
  const k = conf(cfg);
  const text = body.trim();
  if (!text) return 'Write the SMS message.';
  if (text.length > k.limits.smsBody) return `The SMS must be ${k.limits.smsBody} characters or fewer.`;
  const { pages } = smsSegments(composeSms(cfg, text, WORST_CASE, 'X'.repeat(STOP_CODE_LENGTH)));
  if (pages > k.smsMaxPages) {
    return `With the sender name and opt-out link added, this would use ${pages} SMS pages. Shorten it to ${k.smsMaxPages} or fewer (emoji and accents make messages longer).`;
  }
  return null;
};

export const validateContent = (cfg: OutreachConfig, raw: Record<string, unknown>): BroadcastContent => {
  const k = conf(cfg);
  const channels = [...new Set(Array.isArray(raw.channels) ? raw.channels : [])].filter((c): c is Channel => CHANNELS.includes(c as Channel));
  if (!channels.length) throw new OutreachError('Choose SMS, email or both.');
  const body = typeof raw.body === 'string' ? raw.body.trim() : '';
  if (!body) throw new OutreachError('Write the message.');
  if (channels.includes('SMS')) { const p = smsTemplateProblem(cfg, body); if (p) throw new OutreachError(p); }
  if (channels.includes('EMAIL') && body.length > k.limits.emailBody) throw new OutreachError(`The email must be ${k.limits.emailBody} characters or fewer.`);
  const emailSubject = typeof raw.emailSubject === 'string' ? raw.emailSubject.trim() : '';
  if (channels.includes('EMAIL') && !emailSubject) throw new OutreachError('Write the email subject.');
  if (emailSubject.length > k.limits.emailSubject) throw new OutreachError(`The subject must be ${k.limits.emailSubject} characters or fewer.`);
  const ctaUrl = typeof raw.ctaUrl === 'string' && raw.ctaUrl.trim() ? raw.ctaUrl.trim() : null;
  if (ctaUrl && !/^https:\/\/\S+$/.test(ctaUrl)) throw new OutreachError('The link must start with https://');
  return { channels, body, emailSubject: emailSubject || null, ctaUrl };
};

// ─── Who may be messaged ─────────────────────────────────────────────────────

export interface SkipContext {
  /** suppressionKey(channel, key) for every suppressed phone/email. */
  suppressed: Set<string>;
  /** Contact ids messaged within the frequency window. */
  recentlyMessaged: Set<string>;
}

/** Why this contact must NOT get a message on this channel now, or null when it may. */
export const skipReason = (cfg: OutreachConfig, c: Contact, channel: Channel, ctx: SkipContext): string | null => {
  if (c.optedOut) return 'Opted out';
  if (c.doNotContactReason) return c.doNotContactReason;
  if (channel === 'SMS') {
    const key = phoneKey(c.phone);
    if (!c.phone || !key) return 'No phone number';
    if (!conf(cfg).isMobile(c.phone)) return 'Not a mobile number';
    if (ctx.suppressed.has(suppressionKey('SMS', key))) return 'Opted out';
  } else {
    const key = emailKey(c.email);
    if (!key) return 'No email';
    if (ctx.suppressed.has(suppressionKey('EMAIL', key))) return 'Opted out';
  }
  if (ctx.recentlyMessaged.has(c.id)) return 'Messaged recently';
  return null;
};

export const tallyReasons = (reasons: Array<string | null>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const r of reasons) if (r) out[r] = (out[r] ?? 0) + 1;
  return out;
};

// ─── Storage and sending: implement these over your own database and providers ─

export interface Broadcast {
  id: string; name: string; channels: Channel[]; body: string; emailSubject: string | null; ctaUrl: string | null;
  status: BroadcastStatus; createdBy: string;
}
export interface NewRecipient { contactId: string; channel: Channel; status: 'PENDING' | 'SKIPPED'; error: string | null }
export interface PendingRecipient { id: string; channel: Channel; contact: Contact }

export interface OutreachStore {
  /** Which of these keys are on the suppression list for the channel. */
  suppressedKeys(channel: Channel, keys: string[]): Promise<Set<string>>;
  /** Contacts with a SENT message since `since` (optionally ignoring one broadcast). */
  recentlySent(contactIds: string[], since: Date, excludeBroadcastId?: string): Promise<Set<string>>;
  /** Recipients on this channel created since `since` with status PENDING, SENDING or SENT. */
  countQueuedOrSentSince(channel: Channel, since: Date): Promise<number>;
  /** Creates the broadcast and all its recipient rows in ONE transaction; also writes your audit log. */
  createBroadcast(b: Omit<Broadcast, 'id' | 'status'>, recipients: NewRecipient[]): Promise<Broadcast>;
  getBroadcast(id: string): Promise<Broadcast | null>;
  listSendingBroadcasts(): Promise<Broadcast[]>;
  setBroadcastStatus(id: string, from: BroadcastStatus, to: BroadcastStatus): Promise<void>;
  pendingRecipients(broadcastId: string, limit: number): Promise<PendingRecipient[]>;
  /** Atomically PENDING → SENDING. False when someone else claimed it first. (UPDATE ... WHERE status='PENDING') */
  claimRecipient(id: string): Promise<boolean>;
  finishRecipient(id: string, status: 'SENT' | 'FAILED' | 'SKIPPED', error: string | null, at: Date): Promise<void>;
  /** SENDING rows older than `before`, in SENDING broadcasts → FAILED "Interrupted during send". Returns how many. */
  failStuckRecipients(before: Date): Promise<number>;
  countUnfinished(broadcastId: string): Promise<number>;
  /** The contact's stop code, creating and saving one (newStopCode) if it has none. */
  stopCodeFor(contactId: string): Promise<string>;
  contactIdForStopCode(code: string): Promise<string | null>;
  getContact(id: string): Promise<Contact | null>;
  /** Upsert: keep the first reason. */
  addSuppressions(entries: Array<{ channel: Channel; key: string; reason: string }>): Promise<void>;
  removeSuppressions(entries: Array<{ channel: Channel; key: string }>): Promise<void>;
  setOptedOut(contactId: string, optedOut: boolean, at: Date): Promise<void>;
  /** PENDING recipients of this contact → SKIPPED with this reason. */
  skipPendingFor(contactId: string, reason: string): Promise<void>;
}

/** Each throws on failure (the message is recorded against the recipient). */
export interface Senders {
  sms?: (to: string, text: string) => Promise<void>;
  email?: (to: string, message: ComposedEmail) => Promise<void>;
}

// ─── Engine ──────────────────────────────────────────────────────────────────

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const loadContext = async (store: OutreachStore, cfg: OutreachConfig, contacts: Contact[], now: Date, excludeBroadcastId?: string): Promise<SkipContext> => {
  const suppressed = new Set<string>();
  const phones = contacts.map((c) => phoneKey(c.phone)).filter((k): k is string => Boolean(k));
  const emails = contacts.map((c) => emailKey(c.email)).filter((k): k is string => Boolean(k));
  if (phones.length) (await store.suppressedKeys('SMS', phones)).forEach((k) => suppressed.add(suppressionKey('SMS', k)));
  if (emails.length) (await store.suppressedKeys('EMAIL', emails)).forEach((k) => suppressed.add(suppressionKey('EMAIL', k)));
  const since = new Date(now.getTime() - conf(cfg).frequencyCapHours * HOUR);
  const recentlyMessaged = await store.recentlySent(contacts.map((c) => c.id), since, excludeBroadcastId);
  return { suppressed, recentlyMessaged };
};

export interface ChannelPreview {
  willSend: number;
  skipped: Record<string, number>;
  dailyCap: number;
  dailyRemaining: number;
  pages?: number;
  estimatedCost?: number | null;
}
export interface BroadcastPreview {
  matched: number;
  capped: boolean;
  channels: Partial<Record<Channel, ChannelPreview>>;
  sample: Array<{ contactId: string; name: string; sms?: string; email?: { subject: string; text: string } }>;
}

/** Who would be reached, who is skipped and why, pages and cost. Sends nothing. `audience` comes from your own query. */
export const previewBroadcast = async (store: OutreachStore, cfg: OutreachConfig, audience: Contact[], content: BroadcastContent, now = new Date()) => {
  const k = conf(cfg);
  const capped = audience.length > k.maxAudience;
  const contacts = audience.slice(0, k.maxAudience);
  const context = await loadContext(store, cfg, contacts, now);
  const placeholder = 'X'.repeat(STOP_CODE_LENGTH);

  const channels: BroadcastPreview['channels'] = {};
  for (const channel of content.channels) {
    const reasons = contacts.map((c) => skipReason(cfg, c, channel, context));
    const used = await store.countQueuedOrSentSince(channel, new Date(now.getTime() - DAY));
    const entry: ChannelPreview = {
      willSend: reasons.filter((r) => r === null).length,
      skipped: tallyReasons(reasons),
      dailyCap: k.dailyCap[channel],
      dailyRemaining: Math.max(0, k.dailyCap[channel] - used),
    };
    if (channel === 'SMS') {
      entry.pages = contacts.reduce((sum, c, i) => (reasons[i] === null ? sum + smsSegments(composeSms(cfg, content.body, c, placeholder)).pages : sum), 0);
      entry.estimatedCost = cfg.smsCostPerPage == null ? null : Math.round(entry.pages * cfg.smsCostPerPage * 100) / 100;
    }
    channels[channel] = entry;
  }

  const sample = contacts.filter((c) => content.channels.some((ch) => skipReason(cfg, c, ch, context) === null)).slice(0, 3).map((c) => {
    const s: BroadcastPreview['sample'][number] = { contactId: c.id, name: c.name };
    if (content.channels.includes('SMS')) s.sms = composeSms(cfg, content.body, c, placeholder);
    if (content.channels.includes('EMAIL') && content.emailSubject) {
      const e = composeEmail(cfg, { body: content.body, emailSubject: content.emailSubject, ctaUrl: content.ctaUrl }, c, placeholder);
      s.email = { subject: e.subject, text: e.text };
    }
    return s;
  });

  return { preview: { matched: contacts.length, capped, channels, sample } as BroadcastPreview, contacts, context };
};

/** Queues a broadcast after re-running the preview. Refuses when too big, empty, or over the daily cap. */
export const startBroadcast = async (
  store: OutreachStore, cfg: OutreachConfig,
  input: { name: string; audience: Contact[]; content: BroadcastContent; createdBy: string }, now = new Date(),
) => {
  const k = conf(cfg);
  const name = input.name.trim().slice(0, k.limits.name);
  if (!name) throw new OutreachError('Give the broadcast a name.');
  const { preview, contacts, context } = await previewBroadcast(store, cfg, input.audience, input.content, now);
  if (preview.capped) throw new OutreachError(`That is more than ${k.maxAudience} contacts. Narrow the audience and send in parts.`);
  const total = Object.values(preview.channels).reduce((a, c) => a + (c?.willSend ?? 0), 0);
  if (total === 0) throw new OutreachError('None of these contacts can be messaged. Check the skipped reasons in the preview.');
  for (const channel of input.content.channels) {
    const c = preview.channels[channel]!;
    if (c.willSend > c.dailyRemaining) {
      throw new OutreachError(`The daily ${channel === 'SMS' ? 'SMS' : 'email'} limit allows ${c.dailyRemaining} more in the next 24 hours, but this would send ${c.willSend}. Narrow the audience or wait.`, 429);
    }
  }
  const recipients: NewRecipient[] = [];
  for (const c of contacts) {
    for (const channel of input.content.channels) {
      const reason = skipReason(cfg, c, channel, context);
      recipients.push({ contactId: c.id, channel, status: reason ? 'SKIPPED' : 'PENDING', error: reason });
    }
  }
  const broadcast = await store.createBroadcast({ name, ...input.content, createdBy: input.createdBy }, recipients);
  return { broadcast, queued: total };
};

const deliver = async (cfg: OutreachConfig, store: OutreachStore, senders: Senders, b: Broadcast, r: PendingRecipient) => {
  const code = await store.stopCodeFor(r.contact.id);
  if (r.channel === 'SMS') {
    if (!senders.sms) throw new OutreachError('SMS is not set up');
    await senders.sms(r.contact.phone!, composeSms(cfg, b.body, r.contact, code));
  } else {
    if (!senders.email) throw new OutreachError('Email is not set up');
    await senders.email(r.contact.email!, composeEmail(cfg, { body: b.body, emailSubject: b.emailSubject ?? cfg.brand, ctaUrl: b.ctaUrl }, r.contact, code));
  }
};

/** Sends up to `limit` pending recipients of one broadcast. Claims each first and re-checks eligibility at send time. */
export const deliverBatch = async (store: OutreachStore, cfg: OutreachConfig, senders: Senders, broadcastId: string, limit = 50, now = new Date()) => {
  const b = await store.getBroadcast(broadcastId);
  if (!b || b.status !== 'SENDING') return 0;
  const pending = await store.pendingRecipients(broadcastId, limit);
  if (!pending.length) return 0;
  const context = await loadContext(store, cfg, pending.map((p) => p.contact), now, broadcastId);

  let processed = 0;
  for (const r of pending) {
    if (!(await store.claimRecipient(r.id))) continue;
    processed++;
    const reason = skipReason(cfg, r.contact, r.channel, context);
    if (reason) { await store.finishRecipient(r.id, 'SKIPPED', reason, new Date()); continue; }
    try {
      await deliver(cfg, store, senders, b, r);
      await store.finishRecipient(r.id, 'SENT', null, new Date());
    } catch (err) {
      await store.finishRecipient(r.id, 'FAILED', (err instanceof Error ? err.message : 'Send failed').slice(0, 200), new Date());
    }
  }
  return processed;
};

const sweeping = new WeakSet<OutreachStore>();

/** One tick of the scheduled job (run every minute or so). Fails interrupted sends, sends within a time budget, closes finished broadcasts. */
export const runSweep = async (store: OutreachStore, cfg: OutreachConfig, senders: Senders, opts: { now?: Date; budgetMs?: number; batchSize?: number } = {}) => {
  if (sweeping.has(store)) return;
  sweeping.add(store);
  const now = opts.now ?? new Date();
  const budget = opts.budgetMs ?? 45_000;
  const started = Date.now();
  try {
    // Interrupted sends are failed rather than retried, so nobody gets a message twice.
    await store.failStuckRecipients(new Date(now.getTime() - conf(cfg).stuckMs));
    for (const b of await store.listSendingBroadcasts()) {
      while (Date.now() - started < budget) {
        if ((await deliverBatch(store, cfg, senders, b.id, opts.batchSize ?? 50, now)) === 0) break;
      }
      if ((await store.countUnfinished(b.id)) === 0) await store.setBroadcastStatus(b.id, 'SENDING', 'SENT');
      if (Date.now() - started >= budget) break;
    }
  } finally {
    sweeping.delete(store);
  }
};

export const cancelBroadcast = async (store: OutreachStore, id: string) => {
  const b = await store.getBroadcast(id);
  if (!b) throw new OutreachError('Broadcast not found.', 404);
  if (b.status !== 'SENDING') throw new OutreachError('Only a broadcast that is still sending can be cancelled.');
  await store.setBroadcastStatus(id, 'SENDING', 'CANCELLED');
};

// ─── Opting out and back in ──────────────────────────────────────────────────

/** Stops all marketing to a contact: flags it, suppresses its phone and email for good, skips anything queued. */
export const optOut = async (store: OutreachStore, contactId: string, reason: string, now = new Date()) => {
  const c = await store.getContact(contactId);
  if (!c) throw new OutreachError('Contact not found.', 404);
  const entries: Array<{ channel: Channel; key: string; reason: string }> = [];
  const pk = phoneKey(c.phone);
  const ek = emailKey(c.email);
  if (pk) entries.push({ channel: 'SMS', key: pk, reason });
  if (ek) entries.push({ channel: 'EMAIL', key: ek, reason });
  if (entries.length) await store.addSuppressions(entries);
  if (!c.optedOut) await store.setOptedOut(contactId, true, now);
  await store.skipPendingFor(contactId, 'Opted out');
};

/** Only the person can opt back in (from their own link). Never offer this to staff. */
export const optIn = async (store: OutreachStore, contactId: string, now = new Date()) => {
  const c = await store.getContact(contactId);
  if (!c) throw new OutreachError('Contact not found.', 404);
  const entries: Array<{ channel: Channel; key: string }> = [];
  const pk = phoneKey(c.phone);
  const ek = emailKey(c.email);
  if (pk) entries.push({ channel: 'SMS', key: pk });
  if (ek) entries.push({ channel: 'EMAIL', key: ek });
  if (entries.length) await store.removeSuppressions(entries);
  await store.setOptedOut(contactId, false, now);
};
