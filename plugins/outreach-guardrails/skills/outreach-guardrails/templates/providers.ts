// Senders for outreach.ts. Each throws on failure with the provider's own reason, so the reason is
// recorded against the recipient. Uses fetch (Node 18+). Keys come from the environment, never code.
// Phone numbers are masked in anything you log: logs often end up in third-party tools.
//
//   const senders = { sms: termiiSms(), email: resendEmail({ from: 'Acme <hello@acme.example>' }) };

import type { ComposedEmail } from './outreach';

export const maskPhone = (phone: string) => { const d = phone.replace(/\D/g, ''); return d.length > 4 ? `***${d.slice(-4)}` : '***'; };

const providerError = async (res: Response, name: string) => {
  const body = await res.text().catch(() => '');
  let reason = body.slice(0, 200);
  try { const j = JSON.parse(body); reason = j.message ?? j.error?.message ?? j.error ?? reason; } catch { /* keep text */ }
  return new Error(`${name}: ${String(reason || `HTTP ${res.status}`).slice(0, 180)}`);
};

/** E.164 digits for a local number, e.g. 0803… → 234803… for countryCode "234". */
export const toInternational = (phone: string, countryCode: string, nationalPrefix = '0') => {
  let d = phone.replace(/\D/g, '');
  if (phone.trim().startsWith('+')) return d;
  if (d.startsWith('00')) return d.slice(2);
  if (nationalPrefix && d.startsWith(nationalPrefix)) d = d.slice(nationalPrefix.length);
  return d.startsWith(countryCode) ? d : `${countryCode}${d}`;
};

/**
 * Termii (Nigeria and other African markets). Marketing goes on the 'generic' route; the 'dnd'
 * route is for transactional messages (OTPs) only. Generic messages are not delivered to numbers
 * on the NCC Do-Not-Disturb list. That is expected, not a bug to route around.
 * Env: TERMII_API_KEY, TERMII_SENDER_ID (an approved sender ID).
 */
export const termiiSms = (opts: { baseUrl?: string; countryCode?: string } = {}) => async (to: string, text: string) => {
  const apiKey = process.env.TERMII_API_KEY;
  const from = process.env.TERMII_SENDER_ID;
  if (!apiKey || !from) throw new Error('Termii is not configured');
  const res = await fetch(`${opts.baseUrl ?? 'https://api.ng.termii.com/api'}/sms/send`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ to: toInternational(to, opts.countryCode ?? '234'), from, sms: text, type: 'plain', channel: 'generic', api_key: apiKey }),
  });
  if (!res.ok) throw await providerError(res, 'Termii');
  const data = await res.json().catch(() => ({}));
  if (data?.code && data.code !== 'ok') throw new Error(`Termii: ${String(data.message ?? data.code).slice(0, 180)}`);
};

/**
 * Twilio. US/Canada marketing SMS needs A2P 10DLC registration (or a verified toll-free number)
 * and prior express written consent under the TCPA. Do not send to purchased or scraped lists.
 * Env: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_MESSAGING_SERVICE_SID or TWILIO_FROM.
 */
export const twilioSms = (opts: { countryCode: string }) => async (to: string, text: string) => {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const service = process.env.TWILIO_MESSAGING_SERVICE_SID;
  const fromNumber = process.env.TWILIO_FROM;
  if (!sid || !token || (!service && !fromNumber)) throw new Error('Twilio is not configured');
  const form = new URLSearchParams({ To: `+${toInternational(to, opts.countryCode)}`, Body: text });
  if (service) form.set('MessagingServiceSid', service); else form.set('From', fromNumber!);
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST', signal: AbortSignal.timeout(15_000), body: form,
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` },
  });
  if (!res.ok) throw await providerError(res, 'Twilio');
};

/**
 * Resend. The sending domain must be verified (SPF + DKIM, and a DMARC record): Gmail and Yahoo
 * reject bulk mail without them. The List-Unsubscribe headers from composeEmail are passed through.
 * Env: RESEND_API_KEY.
 */
export const resendEmail = (opts: { from: string; replyTo?: string }) => async (to: string, m: ComposedEmail) => {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('Resend is not configured');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST', signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: opts.from, to: [to], subject: m.subject, html: m.html, text: m.text, headers: m.headers, ...(opts.replyTo ? { reply_to: opts.replyTo } : {}) }),
  });
  if (!res.ok) throw await providerError(res, 'Resend');
};
