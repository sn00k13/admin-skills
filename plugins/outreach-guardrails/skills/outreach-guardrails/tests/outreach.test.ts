import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  type Broadcast, type BroadcastStatus, type Channel, type Contact, type NewRecipient, type OutreachConfig, type OutreachStore,
  type PendingRecipient, type RecipientStatus, type Senders,
  OutreachError, cancelBroadcast, composeEmail, composeSms, deliverBatch, emailKey, isNigerianMobile, isStopCode, newStopCode, optIn, optOut,
  personalize, phoneKey, previewBroadcast, runSweep, skipReason, smsSegments, smsTemplateProblem, startBroadcast, validateContent,
} from '../templates/outreach.ts';

// ─── In-memory store: also a reference for implementing OutreachStore ───────

interface Row { id: string; broadcastId: string; contactId: string; channel: Channel; status: RecipientStatus; error: string | null; createdAt: Date; updatedAt: Date; sentAt: Date | null }

class MemoryStore implements OutreachStore {
  contacts = new Map<string, Contact>();
  suppressions = new Map<string, string>();
  broadcasts = new Map<string, Broadcast>();
  rows: Row[] = [];
  codes = new Map<string, string>();
  clock = () => new Date();
  private seq = 0;
  private id = (p: string) => `${p}${++this.seq}`;

  async suppressedKeys(channel: Channel, keys: string[]) { return new Set(keys.filter((k) => this.suppressions.has(`${channel}:${k}`))); }
  async recentlySent(ids: string[], since: Date, exclude?: string) {
    return new Set(this.rows.filter((r) => ids.includes(r.contactId) && r.status === 'SENT' && r.sentAt! >= since && r.broadcastId !== exclude).map((r) => r.contactId));
  }
  async countQueuedOrSentSince(channel: Channel, since: Date) {
    return this.rows.filter((r) => r.channel === channel && ['PENDING', 'SENDING', 'SENT'].includes(r.status) && r.createdAt >= since).length;
  }
  async createBroadcast(b: Omit<Broadcast, 'id' | 'status'>, recipients: NewRecipient[]) {
    const broadcast: Broadcast = { ...b, id: this.id('b'), status: 'SENDING' };
    this.broadcasts.set(broadcast.id, broadcast);
    const now = this.clock();
    for (const r of recipients) this.rows.push({ id: this.id('r'), broadcastId: broadcast.id, ...r, createdAt: now, updatedAt: now, sentAt: null });
    return broadcast;
  }
  async getBroadcast(id: string) { return this.broadcasts.get(id) ?? null; }
  async listSendingBroadcasts() { return [...this.broadcasts.values()].filter((b) => b.status === 'SENDING'); }
  async setBroadcastStatus(id: string, from: BroadcastStatus, to: BroadcastStatus) { const b = this.broadcasts.get(id); if (b?.status === from) b.status = to; }
  async pendingRecipients(id: string, limit: number): Promise<PendingRecipient[]> {
    return this.rows.filter((r) => r.broadcastId === id && r.status === 'PENDING').slice(0, limit)
      .map((r) => ({ id: r.id, channel: r.channel, contact: { ...this.contacts.get(r.contactId)! } }));
  }
  async claimRecipient(id: string) {
    const r = this.rows.find((x) => x.id === id);
    if (!r || r.status !== 'PENDING') return false;
    r.status = 'SENDING'; r.updatedAt = this.clock();
    return true;
  }
  async finishRecipient(id: string, status: 'SENT' | 'FAILED' | 'SKIPPED', error: string | null, at: Date) {
    const r = this.rows.find((x) => x.id === id)!;
    Object.assign(r, { status, error, updatedAt: at, sentAt: status === 'SENT' ? at : null });
  }
  async failStuckRecipients(before: Date) {
    let n = 0;
    for (const r of this.rows) {
      if (r.status === 'SENDING' && r.updatedAt < before && this.broadcasts.get(r.broadcastId)?.status === 'SENDING') {
        Object.assign(r, { status: 'FAILED', error: 'Interrupted during send' }); n++;
      }
    }
    return n;
  }
  async countUnfinished(id: string) { return this.rows.filter((r) => r.broadcastId === id && (r.status === 'PENDING' || r.status === 'SENDING')).length; }
  async stopCodeFor(contactId: string) { if (!this.codes.has(contactId)) this.codes.set(contactId, newStopCode()); return this.codes.get(contactId)!; }
  async contactIdForStopCode(code: string) { return [...this.codes].find(([, c]) => c === code)?.[0] ?? null; }
  async getContact(id: string) { return this.contacts.get(id) ?? null; }
  async addSuppressions(e: Array<{ channel: Channel; key: string; reason: string }>) { for (const x of e) if (!this.suppressions.has(`${x.channel}:${x.key}`)) this.suppressions.set(`${x.channel}:${x.key}`, x.reason); }
  async removeSuppressions(e: Array<{ channel: Channel; key: string }>) { for (const x of e) this.suppressions.delete(`${x.channel}:${x.key}`); }
  async setOptedOut(id: string, v: boolean) { this.contacts.get(id)!.optedOut = v; }
  async skipPendingFor(id: string, reason: string) { for (const r of this.rows) if (r.contactId === id && r.status === 'PENDING') Object.assign(r, { status: 'SKIPPED', error: reason }); }
}

const cfg: OutreachConfig = {
  brand: 'Acme', optOutBaseUrl: 'https://acme.example/', whyYouGotThis: 'You are getting this because Acme listed your shop.',
  postalAddress: '1 Market St, Lagos', isMobile: isNigerianMobile, smsCostPerPage: 4, dailyCap: { SMS: 5, EMAIL: 5 },
};
const contact = (id: string, o: Partial<Contact> = {}): Contact => ({ id, name: `Shop ${id}`, contactName: null, phone: '0803 000 000' + id.slice(-1), email: `${id}@shop.test`, optedOut: false, ...o });
const smsOnly = { channels: ['SMS'] as Channel[], body: 'Hi {{name}}, list {{business}} with us.', emailSubject: null, ctaUrl: null };
const both = { channels: ['SMS', 'EMAIL'] as Channel[], body: 'Hi {{name}}, list {{business}} with us.', emailSubject: 'For {{business}}', ctaUrl: 'https://acme.example/join' };

let store: MemoryStore;
let sent: Array<{ channel: Channel; to: string; text: string }>;
let senders: Senders;
beforeEach(() => {
  store = new MemoryStore();
  for (const c of [contact('c1'), contact('c2'), contact('c3')]) store.contacts.set(c.id, c);
  sent = [];
  senders = {
    sms: async (to, text) => { sent.push({ channel: 'SMS', to, text }); },
    email: async (to, m) => { sent.push({ channel: 'EMAIL', to, text: m.text }); },
  };
});
const audience = () => [...store.contacts.values()];

describe('rules', () => {
  it('smsSegments counts GSM, extension and unicode pages', () => {
    assert.deepEqual(smsSegments('a'.repeat(160)), { pages: 1, length: 160, unicode: false });
    assert.equal(smsSegments('a'.repeat(161)).pages, 2);
    assert.equal(smsSegments('€'.repeat(80)).pages, 1);  // 160 units
    assert.equal(smsSegments('a'.repeat(70) + '😀').unicode, true);
    assert.equal(smsSegments('a'.repeat(69) + '😀').pages, 2); // 71 UTF-16 units
  });
  it('personalize falls back from the person to the business', () => {
    assert.equal(personalize('Hi {{name}} at {{ business }}', { name: 'Mama Put', contactName: 'Ada Obi' }), 'Hi Ada at Mama Put');
    assert.equal(personalize('Hi {{name}}', { name: 'Mama Put', contactName: null }), 'Hi Mama Put');
  });
  it('every SMS has the brand and the opt-out link', () => {
    assert.equal(composeSms(cfg, smsOnly.body, contact('c1'), 'abcdefghjk'), 'Acme: Hi Shop c1, list Shop c1 with us. Opt out: acme.example/stop/abcdefghjk');
  });
  it('every email has the why, the address, the link and one-click unsubscribe headers', () => {
    const e = composeEmail(cfg, { body: 'Hello <b>{{name}}</b>', emailSubject: 'Hi {{business}}', ctaUrl: 'https://acme.example/join' }, contact('c1'), 'abcdefghjk');
    assert.equal(e.subject, 'Hi Shop c1');
    assert.match(e.text, /listed your shop\. Acme, 1 Market St, Lagos/);
    assert.match(e.text, /https:\/\/acme\.example\/stop\/abcdefghjk/);
    assert.match(e.html, /Hello &lt;b&gt;Shop c1&lt;\/b&gt;/);
    assert.deepEqual(e.headers, { 'List-Unsubscribe': '<https://acme.example/stop/abcdefghjk>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
  });
  it('smsTemplateProblem checks the worst case with the link added', () => {
    assert.equal(smsTemplateProblem(cfg, 'Short message'), null);
    assert.equal(smsTemplateProblem(cfg, 'x'.repeat(240)), null); // 284 characters with brand and link: 2 pages
    assert.match(smsTemplateProblem({ ...cfg, smsMaxPages: 1 }, 'x'.repeat(130)) ?? '', /2 SMS pages/);
    assert.match(smsTemplateProblem(cfg, `${'x'.repeat(225)}{{business}}`) ?? '', /3 SMS pages/); // worst-case name pushes it over
    assert.match(smsTemplateProblem(cfg, '😀'.repeat(60)) ?? '', /emoji/);
    assert.match(smsTemplateProblem(cfg, ' ') ?? '', /Write the SMS/);
  });
  it('validateContent', () => {
    assert.deepEqual(validateContent(cfg, { channels: ['SMS', 'SMS', 'FAX'], body: ' Hi ' }), { channels: ['SMS'], body: 'Hi', emailSubject: null, ctaUrl: null });
    assert.throws(() => validateContent(cfg, { channels: [], body: 'x' }), /Choose SMS/);
    assert.throws(() => validateContent(cfg, { channels: ['EMAIL'], body: 'x' }), /subject/);
    assert.throws(() => validateContent(cfg, { channels: ['EMAIL'], body: 'x', emailSubject: 's', ctaUrl: 'http://x' }), /https/);
  });
  it('skipReason', () => {
    const ctx = { suppressed: new Set(['SMS:8030000001']), recentlyMessaged: new Set(['c3']) };
    assert.equal(skipReason(cfg, contact('c1'), 'SMS', ctx), 'Opted out');
    assert.equal(skipReason(cfg, contact('c1'), 'EMAIL', ctx), null);
    assert.equal(skipReason(cfg, contact('c2', { phone: '01 234 5678' }), 'SMS', ctx), 'Not a mobile number');
    assert.equal(skipReason(cfg, contact('c2', { email: 'nope' }), 'EMAIL', ctx), 'No email');
    assert.equal(skipReason(cfg, contact('c2', { doNotContactReason: 'Already a customer' }), 'SMS', ctx), 'Already a customer');
    assert.equal(skipReason(cfg, contact('c3'), 'EMAIL', ctx), 'Messaged recently');
    assert.equal(skipReason(cfg, contact('c2', { optedOut: true }), 'EMAIL', ctx), 'Opted out');
  });
  it('keys and codes', () => {
    assert.equal(phoneKey('+234 803 000 0001'), phoneKey('0803 000 0001'));
    assert.equal(emailKey(' A@B.co '), 'a@b.co');
    assert.ok(isStopCode(newStopCode()));
    assert.ok(!isStopCode('short') && !isStopCode('../../etc/x'));
  });
});

describe('engine', () => {
  it('preview shows who is skipped and why, pages, cost and a sample, and sends nothing', async () => {
    store.contacts.get('c2')!.optedOut = true;
    const { preview } = await previewBroadcast(store, cfg, audience(), both);
    assert.equal(preview.matched, 3);
    assert.deepEqual(preview.channels.SMS, { willSend: 2, skipped: { 'Opted out': 1 }, dailyCap: 5, dailyRemaining: 5, pages: 2, estimatedCost: 8 });
    assert.equal(preview.sample.length, 2);
    assert.match(preview.sample[0].sms!, /Opt out: acme\.example\/stop\/XXXXXXXXXX/);
    assert.equal(sent.length, 0);
  });
  it('sends once to each eligible contact and finishes the broadcast', async () => {
    const { broadcast, queued } = await startBroadcast(store, cfg, { name: 'Launch', audience: audience(), content: both, createdBy: 'staff1' });
    assert.equal(queued, 6);
    await runSweep(store, cfg, senders);
    assert.equal(sent.length, 6);
    assert.equal(store.broadcasts.get(broadcast.id)!.status, 'SENT');
    await runSweep(store, cfg, senders);
    assert.equal(sent.length, 6, 'a second sweep sends nothing again');
  });
  it('someone who opts out after the broadcast starts is not messaged', async () => {
    await startBroadcast(store, cfg, { name: 'x', audience: audience(), content: smsOnly, createdBy: 's' });
    await optOut(store, 'c1', 'Used the opt-out link');
    await runSweep(store, cfg, senders);
    assert.deepEqual(sent.map((s) => s.to).sort(), ['0803 000 0002', '0803 000 0003']);
    assert.equal(store.suppressions.get('SMS:8030000001'), 'Used the opt-out link');
  });
  it('suppression survives the contact being deleted and re-imported', async () => {
    await optOut(store, 'c1', 'Asked staff to stop');
    store.contacts.delete('c1');
    store.contacts.set('c9', contact('c9', { phone: '+234 803 000 0001', email: 'c1@shop.test' }));
    const { preview } = await previewBroadcast(store, cfg, [store.contacts.get('c9')!], both);
    assert.equal(preview.channels.SMS!.willSend, 0);
    assert.equal(preview.channels.EMAIL!.willSend, 0);
  });
  it('a suppression added between start and send is caught at send time', async () => {
    await startBroadcast(store, cfg, { name: 'x', audience: audience(), content: smsOnly, createdBy: 's' });
    store.suppressions.set('SMS:8030000002', 'complaint');
    await runSweep(store, cfg, senders);
    assert.equal(sent.length, 2);
    assert.equal(store.rows.find((r) => r.contactId === 'c2')!.error, 'Opted out');
  });
  it('the frequency cap stops a second broadcast to the same people', async () => {
    await startBroadcast(store, cfg, { name: 'first', audience: audience(), content: smsOnly, createdBy: 's' });
    await runSweep(store, cfg, senders);
    await assert.rejects(startBroadcast(store, cfg, { name: 'second', audience: audience(), content: smsOnly, createdBy: 's' }), /None of these contacts/);
  });
  it('the daily cap refuses a broadcast that would exceed it', async () => {
    for (let i = 4; i <= 9; i++) store.contacts.set(`c${i}`, contact(`c${i}`));
    await assert.rejects(startBroadcast(store, cfg, { name: 'big', audience: audience(), content: smsOnly, createdBy: 's' }),
      (e: unknown) => e instanceof OutreachError && e.status === 429 && /allows 5 more/.test(e.message));
  });
  it('a provider failure is recorded, not retried', async () => {
    const failing: Senders = { sms: async () => { throw new Error('No units left'); } };
    await startBroadcast(store, cfg, { name: 'x', audience: audience(), content: smsOnly, createdBy: 's' });
    await runSweep(store, cfg, failing);
    assert.deepEqual([...new Set(store.rows.map((r) => `${r.status}:${r.error}`))], ['FAILED:No units left']);
  });
  it('two workers never send the same recipient twice', async () => {
    const { broadcast } = await startBroadcast(store, cfg, { name: 'x', audience: audience(), content: smsOnly, createdBy: 's' });
    await Promise.all([deliverBatch(store, cfg, senders, broadcast.id), deliverBatch(store, cfg, senders, broadcast.id)]);
    assert.equal(sent.length, 3);
  });
  it('an interrupted send is failed, never resent', async () => {
    const { broadcast } = await startBroadcast(store, cfg, { name: 'x', audience: audience(), content: smsOnly, createdBy: 's' });
    const r = store.rows.find((x) => x.broadcastId === broadcast.id)!;
    await store.claimRecipient(r.id);
    r.updatedAt = new Date(Date.now() - 11 * 60_000);
    await runSweep(store, cfg, senders);
    assert.equal(r.status, 'FAILED');
    assert.equal(sent.length, 2);
  });
  it('a cancelled broadcast sends nothing more', async () => {
    const { broadcast } = await startBroadcast(store, cfg, { name: 'x', audience: audience(), content: smsOnly, createdBy: 's' });
    await cancelBroadcast(store, broadcast.id);
    await runSweep(store, cfg, senders);
    assert.equal(sent.length, 0);
    await assert.rejects(cancelBroadcast(store, broadcast.id), /still sending/);
  });
  it('start refuses empty names and audiences over the maximum', async () => {
    await assert.rejects(startBroadcast(store, cfg, { name: ' ', audience: audience(), content: smsOnly, createdBy: 's' }), /name/);
    await assert.rejects(startBroadcast(store, { ...cfg, maxAudience: 2 }, { name: 'x', audience: audience(), content: smsOnly, createdBy: 's' }), /more than 2/);
  });
  it('the opt-out link code resolves, and only optIn lifts the suppression', async () => {
    await startBroadcast(store, cfg, { name: 'x', audience: audience(), content: smsOnly, createdBy: 's' });
    await runSweep(store, cfg, senders);
    const code = sent[0].text.match(/stop\/(\w+)$/)![1];
    const id = await store.contactIdForStopCode(code);
    assert.ok(id);
    await optOut(store, id!, 'Used the opt-out link');
    assert.equal(store.contacts.get(id!)!.optedOut, true);
    await optIn(store, id!);
    assert.equal(store.contacts.get(id!)!.optedOut, false);
    assert.equal(store.suppressions.size, 0);
  });
});
