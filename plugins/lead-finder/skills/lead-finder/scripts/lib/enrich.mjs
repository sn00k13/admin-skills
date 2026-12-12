// Reads a business's own public website for contact details: the home page and at most one
// contact/about page. Addresses come from a third party, so every hop (including redirects) is
// checked to be a public internet host before it is requested.
import dns from 'node:dns';
import net from 'node:net';
import { extractContacts } from './rules.mjs';

const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 3;

/** True for loopback, private, link-local and other addresses that are not the public internet. */
export const isPrivateAddress = (ip) => {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]);
  return v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith('ff');
};

const assertPublic = async (url) => {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Not a web address');
  if (url.username || url.password) throw new Error('Address carries credentials');
  if (url.port && !['80', '443'].includes(url.port)) throw new Error('Unusual port');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new Error('Not a public address');
    return;
  }
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) throw new Error('Not a public host');
  const addresses = await dns.promises.lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) throw new Error('Not a public address');
};

/** Reads at most MAX_BYTES of a response body as text. */
const readCapped = async (res) => {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
};

const fetchHtml = async (start, userAgent) => {
  let url = new URL(start);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublic(url);
    const res = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'User-Agent': userAgent, Accept: 'text/html,application/xhtml+xml' },
    });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    if (res.status !== 200 || !/html/i.test(res.headers.get('content-type') ?? '')) {
      await res.body?.cancel();
      return null;
    }
    const html = await readCapped(res);
    return html === null ? null : { html, url: url.toString() };
  }
  return null;
};

const merge = (a, b) => ({
  emails: [...new Set([...a.emails, ...b.emails])].slice(0, 5),
  phones: [...new Set([...a.phones, ...b.phones])].slice(0, 5),
  whatsapp: a.whatsapp ?? b.whatsapp,
  instagram: a.instagram ?? b.instagram,
  facebook: a.facebook ?? b.facebook,
  tiktok: a.tiktok ?? b.tiktok,
  twitter: a.twitter ?? b.twitter,
  youtube: a.youtube ?? b.youtube,
  contactPage: a.contactPage,
  fitKeywordsFound: [...new Set([...a.fitKeywordsFound, ...b.fitKeywordsFound])],
  competitors: [...new Set([...a.competitors, ...b.competitors])],
  ordersViaChat: a.ordersViaChat || b.ordersViaChat,
});

/** Contact details from a business website, or null when it could not be read. Never throws. */
export const readWebsite = async (website, config) => {
  try {
    const home = await fetchHtml(website, config.userAgent);
    if (!home) return null;
    let contacts = extractContacts(home.html, home.url, config);
    if (contacts.emails.length === 0 && contacts.contactPage) {
      const page = await fetchHtml(contacts.contactPage, config.userAgent).catch(() => null);
      if (page) contacts = merge(contacts, extractContacts(page.html, page.url, config));
    }
    return contacts;
  } catch {
    return null;
  }
};

/** Runs `fn` over `items`, at most `limit` at a time, keeping order. */
export const mapLimit = async (items, limit, fn) => {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
};
