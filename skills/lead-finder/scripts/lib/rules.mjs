// The pure rules. No network, no files, so every rule here is unit-tested.
//   interpretQuery   what a plain-language request means (category, place, thresholds)
//   categoryFor      which of your configured categories a found business belongs to
//   cleanPhone       a phone number as written → E.164, or null
//   extractContacts  emails, phones, WhatsApp, social links and fit signals from a web page
//   scoreProspect    the fit score out of 100 and the reasons behind it
//   matchKnown       a business you already work with (from your --exclude list)
//   buildDrafts      first-contact messages built only from facts that were found
// A value a source did not give stays null. Nothing here guesses a contact detail.

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unique = (xs) => [...new Set(xs)];
const titleCase = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Keywords are regex fragments matched as whole words, case-insensitive. */
const keywordRe = (keywords) => new RegExp(`\\b(?:${keywords.join('|')})\\b`, 'i');

/** "restaurant" matches exactly; "*_restaurant" matches any type ending in _restaurant. */
const typeMatches = (pattern, type) =>
  new RegExp(`^${pattern.split('*').map(escapeRe).join('.*')}$`).test(type);

// ─── Understanding the request ───────────────────────────────────────────────

/** First configured category whose keywords appear in the text. Order in the config matters. */
export const categoryFromText = (text, config) =>
  config.categories.find((c) => c.keywords?.length && keywordRe(c.keywords).test(text))?.id ?? null;

/** Splits "Wuse 2 Abuja" or "Old Town, Springfield" into area and city. */
export const splitPlace = (phrase, config) => {
  const country = config.search?.countryName;
  let clean = phrase.replace(/\s+/g, ' ').replace(/[.,\s]+$/, '');
  if (country) clean = clean.replace(new RegExp(`,?\\s*${escapeRe(country)}$`, 'i'), '');
  clean = clean.trim();
  if (!clean) return { city: null, area: null };
  if (clean.includes(',')) {
    const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
    return { city: titleCase(parts[parts.length - 1]), area: parts.length > 1 ? titleCase(parts.slice(0, -1).join(', ')) : null };
  }
  const lower = clean.toLowerCase();
  const city = [...(config.knownCities ?? [])].sort((a, b) => b.length - a.length)
    .find((c) => lower === c.toLowerCase() || lower.endsWith(` ${c.toLowerCase()}`));
  if (city) {
    const area = clean.slice(0, clean.length - city.length).trim();
    return { city, area: area ? titleCase(area) : null };
  }
  return { city: titleCase(clean), area: null };
};

/** Reads category, place and thresholds out of e.g. "pharmacies in Wuse 2 Abuja with 50+ reviews rated 4.2+". */
export const interpretQuery = (text, config) => {
  const q = text.replace(/\s+/g, ' ').trim();
  const reviews = q.match(/(?:at least|over|more than|minimum of|min\.?)\s*(\d{1,6})\s*reviews?/i) ?? q.match(/(\d{1,6})\s*\+?\s*(?:or more\s*)?reviews?/i);
  const rating =
    q.match(/(?:rated|rating(?: of)?|ratings?)\s*(?:at least|above|over|of)?\s*([1-5](?:\.\d)?)\s*\+?/i) ??
    q.match(/([1-5](?:\.\d)?)\s*\+?\s*(?:stars?|star rating)/i);

  // The place is whatever follows "in / around / near", up to the first threshold clause.
  const place = q.match(/\b(?:in|around|near|within)\s+(.+?)(?=\s+(?:with|that|which|who|having|rated|rating|and\s+(?:with|at least|over|rated))\b|$)/i);
  const { city, area } = place ? splitPlace(place[1], config) : { city: null, area: null };

  // Look for the category before the place, so "food in Meat Market Road" is not a butcher.
  const subject = place ? q.slice(0, place.index) : q;
  const minRating = rating ? Number(rating[1]) : null;
  return {
    category: categoryFromText(subject, config) ?? categoryFromText(q, config),
    city,
    area,
    minRating: minRating !== null && minRating >= 1 && minRating <= 5 ? minRating : null,
    minReviews: reviews ? Number(reviews[1]) : null,
  };
};

/** What to send to Google: the request without the rating/review clauses Google would not understand. */
export const searchTextFor = (text) =>
  text.replace(/\s+/g, ' ')
    .replace(/\b(?:with|having|and)?\s*(?:at least|over|more than|minimum of|min\.?)?\s*\d{1,6}\s*\+?\s*(?:or more\s*)?reviews?\b/gi, ' ')
    .replace(/\b(?:and\s+)?(?:rated|rating(?: of)?)\s*(?:at least|above|over|of)?\s*[1-5](?:\.\d)?\s*\+?/gi, ' ')
    .replace(/\b(?:with\s+)?[1-5](?:\.\d)?\s*\+?\s*(?:stars?|star rating)\b/gi, ' ')
    .replace(/\s+(?:with|and|that are|that have)\s*$/i, '')
    .replace(/\s+/g, ' ').trim();

// ─── Category of a found business ────────────────────────────────────────────

/** Your category for a business, from Google's types first, then from its name. Null when unclear. */
export const categoryFor = (types, primaryType, name, config) => {
  const ordered = [...(primaryType ? [primaryType] : []), ...types];
  for (const t of ordered) {
    const hit = config.categories.find((c) => (c.placeTypes ?? []).some((p) => typeMatches(p, t)));
    if (hit) return hit.id;
  }
  if (ordered.some((t) => (config.categoryNameBlockTypes ?? []).includes(t))) return null;
  return categoryFromText(name, config);
};

export const categoryLabel = (id, config) => config.categories.find((c) => c.id === id)?.label ?? id;

// ─── Phone numbers ───────────────────────────────────────────────────────────

/**
 * A phone number as written → "+<country><number>", or null if it is not a plausible number.
 * config.phone = { countryCode: "234", nationalPrefix: "0", nationalDigits: [7, 10] }
 */
export const cleanPhone = (raw, config) => {
  const { countryCode = '', nationalPrefix = '', nationalDigits = [6, 12] } = config.phone ?? {};
  const [min, max] = nationalDigits;
  const s = String(raw ?? '').trim();
  const digits = s.replace(/\D/g, '');
  const fits = (n) => n.length >= min && n.length <= max;
  if (!digits) return null;
  if (s.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.startsWith('00')) return digits.length - 2 >= 8 && digits.length - 2 <= 15 ? `+${digits.slice(2)}` : null;
  if (nationalPrefix && digits.startsWith(nationalPrefix) && fits(digits.slice(nationalPrefix.length)) && countryCode) {
    return `+${countryCode}${digits.slice(nationalPrefix.length)}`;
  }
  if (countryCode && digits.startsWith(countryCode) && fits(digits.slice(countryCode.length))) return `+${digits}`;
  if (!nationalPrefix && countryCode && fits(digits)) return `+${countryCode}${digits}`;
  return null;
};

/** wa.me expects the international number without "+". */
export const waNumber = (phone) => phone.replace(/\D/g, '');

/** Last 10 digits: enough to tell two ways of writing one number apart. */
export const phoneKey = (phone) => {
  const d = String(phone ?? '').replace(/\D/g, '');
  return d.length >= 7 ? d.slice(-10) : null;
};

/** Phone-looking runs in page text. Loose by design; cleanPhone decides. */
const textPhones = (text, config) => {
  const { countryCode = '', nationalPrefix = '' } = config.phone ?? {};
  return (text.match(/(?<![\d])(?:\+|00)?\(?\d[\d\s\-.()]{6,18}\d(?![\d])/g) ?? []).filter((raw) => {
    const r = raw.trim();
    if (r.startsWith('+') || r.startsWith('00')) return true;
    if (nationalPrefix && r.startsWith(nationalPrefix)) return true;
    // Bare digit runs are often prices, dates or order numbers: ask for phone-like grouping.
    return (r.match(/[\s\-.()]/g) ?? []).length >= 2 || (countryCode && r.startsWith(countryCode) && /[\s\-.]/.test(r));
  });
};

// ─── Social profiles ─────────────────────────────────────────────────────────

const HANDLE = /^[A-Za-z0-9_.]{2,30}$/;

/** A profile link → the canonical https profile URL, or null when it is a post, share button or another site. */
export const normalizeSocial = (platform, input) => {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  let url;
  try { url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^(www|m|web|mobile)\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  const first = parts[0] ?? '';
  switch (platform) {
    case 'instagram':
      if (host !== 'instagram.com' || !HANDLE.test(first)) return null;
      if (['p', 'reel', 'reels', 'explore', 'accounts', 'stories', 'tv'].includes(first.toLowerCase())) return null;
      return `https://www.instagram.com/${first}`;
    case 'tiktok':
      if (host !== 'tiktok.com' || !first.startsWith('@') || !HANDLE.test(first.slice(1))) return null;
      return `https://www.tiktok.com/${first}`;
    case 'twitter':
      if (host !== 'x.com' && host !== 'twitter.com') return null;
      if (!HANDLE.test(first) || ['share', 'intent', 'home', 'search', 'i', 'hashtag'].includes(first.toLowerCase())) return null;
      return `https://x.com/${first}`;
    case 'facebook':
      if (host !== 'facebook.com' && host !== 'fb.com') return null;
      if (!first || ['sharer', 'sharer.php', 'share', 'dialog', 'plugins', 'tr', 'login', 'groups', 'events', 'watch', 'marketplace'].includes(first.toLowerCase())) return null;
      if (first === 'profile.php') {
        const id = url.searchParams.get('id');
        return id && /^\d{5,20}$/.test(id) ? `https://www.facebook.com/profile.php?id=${id}` : null;
      }
      return /^[A-Za-z0-9_.\-]{2,80}$/.test(first) ? `https://www.facebook.com/${first}` : null;
    case 'youtube':
      if (host !== 'youtube.com') return null;
      if (first.startsWith('@') && HANDLE.test(first.slice(1))) return `https://www.youtube.com/${first}`;
      if (['channel', 'c', 'user'].includes(first) && /^[A-Za-z0-9_\-]{2,60}$/.test(parts[1] ?? '')) return `https://www.youtube.com/${first}/${parts[1]}`;
      return null;
    default:
      return null;
  }
};

/** Many small businesses list a social profile as their "website". Those are recorded, not fetched. */
export const linkKind = (url) => {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return 'site'; }
  if (/(^|\.)instagram\.com$/.test(host)) return 'instagram';
  if (/(^|\.)(facebook|fb)\.com$/.test(host)) return 'facebook';
  if (/(^|\.)tiktok\.com$/.test(host)) return 'tiktok';
  if (host === 'x.com' || /(^|\.)twitter\.com$/.test(host)) return 'twitter';
  if (/(^|\.)youtube\.com$/.test(host) || host === 'youtu.be') return 'youtube';
  if (host === 'wa.me' || /(^|\.)whatsapp\.com$/.test(host)) return 'whatsapp';
  return 'site';
};

// ─── Reading a web page ──────────────────────────────────────────────────────

const JUNK_EMAIL = /\.(png|jpe?g|gif|svg|webp|css|js)$|@(example|domain|email|yourdomain|sentry|wixpress|sentry-next)\.|^(you|name|email|user|your)@|@\dx\./i;

/** Pulls contact details and fit signals out of a page's HTML. */
export const extractContacts = (html, baseUrl, config) => {
  const hrefs = [...html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1].replace(/&amp;/g, '&').trim());
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#64;|&commat;/g, '@')
    .replace(/\s+/g, ' ');

  const emails = unique([
    ...hrefs.filter((h) => /^mailto:/i.test(h)).map((h) => decode(h.slice(7).split('?')[0])),
    ...(text.match(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi) ?? []),
  ].map((e) => e.trim().toLowerCase().replace(/[.,;:]+$/, '')))
    .filter((e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(e) && !JUNK_EMAIL.test(e) && e.length <= 100);

  const phones = unique([
    ...hrefs.filter((h) => /^tel:/i.test(h)).map((h) => decode(h.slice(4))),
    ...textPhones(text, config),
  ].map((p) => cleanPhone(p, config)).filter(Boolean));

  let whatsapp = null;
  for (const h of hrefs) {
    const m = h.match(/(?:wa\.me\/|whatsapp\.com\/send\/?\?(?:.*&)?phone=)\+?(\d{8,15})/i);
    if (m) { whatsapp = `+${m[1]}`; break; }
  }

  const absolute = hrefs.filter((h) => /^https?:\/\//i.test(h));
  const profile = (platform) => {
    for (const h of absolute) { const u = normalizeSocial(platform, h); if (u) return u; }
    return null;
  };

  let contactPage = null;
  try {
    const base = new URL(baseUrl);
    for (const h of hrefs) {
      if (!/contact|about|reach-us|get-in-touch/i.test(h) || /^(mailto|tel|javascript|#)/i.test(h)) continue;
      const u = new URL(h, base);
      if (u.host === base.host && u.pathname !== base.pathname) { u.hash = ''; contactPage = u.toString(); break; }
    }
  } catch { /* unparseable base: no contact page */ }

  const haystack = `${text} ${hrefs.join(' ')}`;
  return {
    emails: emails.slice(0, 5),
    phones: phones.slice(0, 5),
    whatsapp,
    instagram: profile('instagram'),
    facebook: profile('facebook'),
    tiktok: profile('tiktok'),
    twitter: profile('twitter'),
    youtube: profile('youtube'),
    contactPage,
    fitKeywordsFound: (config.fitKeywords ?? []).filter((k) => keywordRe([k]).test(text)),
    competitors: (config.competitors ?? []).filter((c) => new RegExp(c.pattern, 'i').test(haystack)).map((c) => c.name),
    ordersViaChat: Boolean(whatsapp) && /\border(s|ing)?\b/i.test(text),
  };
};

/** The best address to write to: one on the business's own domain first, then the first found. */
export const pickEmail = (emails, website) => {
  if (!emails.length) return null;
  let host = '';
  try { host = website ? new URL(website).hostname.toLowerCase().replace(/^www\./, '') : ''; } catch { /* keep '' */ }
  return (host && emails.find((e) => e.endsWith(`@${host}`))) || emails[0];
};

// ─── Fit score ───────────────────────────────────────────────────────────────

/**
 * Fit score out of 100: category 20, location 10, popularity 30, fit signals 25, reachable 15.
 * Reasons with 0 points are kept so a reviewer sees what was missing, not only what counted.
 */
export const scoreProspect = (p, target, config) => {
  if (p.businessStatus && p.businessStatus !== 'OPERATIONAL') {
    return { score: 0, reasons: [{ label: p.businessStatus === 'CLOSED_PERMANENTLY' ? 'Closed permanently' : 'Temporarily closed', points: 0 }] };
  }
  const reasons = [];
  const add = (label, points) => reasons.push({ label, points });

  add(p.category ? `${categoryLabel(p.category, config)}: a category you target` : 'Category unclear', p.category ? 20 : 0);

  if (target.city) {
    const where = `${p.city ?? ''} ${p.address ?? ''}`.toLowerCase();
    const inCity = where.includes(target.city.toLowerCase());
    add(inCity ? `In ${target.city}` : `Not clearly in ${target.city}`, inCity ? 10 : 0);
  }

  if (p.rating === null) add('Rating not recorded', 0);
  else add(`Rated ${p.rating.toFixed(1)}`, p.rating >= 4.5 ? 15 : p.rating >= 4 ? 12 : p.rating >= 3.5 ? 6 : 0);
  if (p.reviewCount === null) add('Review count not recorded', 0);
  else add(`${p.reviewCount.toLocaleString('en')} review${p.reviewCount === 1 ? '' : 's'}`,
    p.reviewCount >= 200 ? 15 : p.reviewCount >= 50 ? 11 : p.reviewCount >= 10 ? 6 : p.reviewCount >= 1 ? 2 : 0);

  const s = p.signals;
  if (s.offersDelivery === true) add('Listed on Google as offering delivery', 10);
  else if (s.fitKeywordsFound.length) add(`Website mentions ${s.fitKeywordsFound.slice(0, 3).join(', ')}`, 10);
  if (s.competitors.length) add(`Already uses ${s.competitors.join(', ')}`, 10);
  if (s.ordersViaChat || p.whatsapp) add(s.ordersViaChat ? 'Takes orders on WhatsApp' : 'Has a WhatsApp number', 5);

  add(p.phone ? 'Phone number found' : 'No phone number found', p.phone ? 10 : 0);
  add(p.email ? 'Email found' : 'No email found', p.email ? 5 : 0);

  return { score: Math.min(100, reasons.reduce((sum, r) => sum + r.points, 0)), reasons };
};

/** A business passes the user's bar. A threshold cannot be met by a value nobody recorded. */
export const meetsBar = (place, criteria) => {
  if (place.businessStatus === 'CLOSED_PERMANENTLY') return false;
  if (criteria.minRating !== null && (place.rating === null || place.rating < criteria.minRating)) return false;
  if (criteria.minReviews !== null && (place.reviewCount === null || place.reviewCount < criteria.minReviews)) return false;
  return true;
};

// ─── Businesses you already know ─────────────────────────────────────────────

/** Name reduced for comparison: lower case, no punctuation, no company suffixes. */
export const normalizeName = (name) =>
  name.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(ltd|limited|llc|inc|plc|gmbh|enterprises?|ventures?|and sons|co|company|the)\b/g, ' ').replace(/\s+/g, ' ').trim();

/** The known business this one is, if any: same phone, same email, or same name in the same city. */
export const matchKnown = (p, known) => {
  const name = normalizeName(p.name);
  const where = `${p.city ?? ''} ${p.address ?? ''}`.toLowerCase();
  return known.find((k) =>
    (k.phoneKey && p.phoneKeys.includes(k.phoneKey)) ||
    (k.email && p.emails.includes(k.email.toLowerCase())) ||
    (name.length >= 4 && normalizeName(k.name) === name && (!k.city || where.includes(k.city.toLowerCase()))),
  ) ?? null;
};

/** Minimal CSV reader (quoted fields, commas and newlines inside quotes). First row is the header. */
export const parseCsv = (src) => {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [header = [], ...body] = rows.filter((r) => r.some((f) => f.trim()));
  const keys = header.map((h) => h.trim().toLowerCase());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
};

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows, columns) =>
  [columns.join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n';

// ─── First-contact messages ──────────────────────────────────────────────────

const fill = (template, vars) => template.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? '') || '').replace(/\s+([.,])/g, '$1').replace(/ {2,}/g, ' ').trim();

/**
 * Standard messages built only from facts held about the business. The user edits and sends
 * them; nothing here sends anything. Every draft says where the business was found and how to decline.
 */
export const buildDrafts = (p, config) => {
  const b = config.business;
  const firstWord = (b.senderName ?? '').trim().split(/\s+/)[0] ?? '';
  const who = firstWord ? `${firstWord} from ${b.name}` : `the ${b.name} team`;
  const place = p.area ?? p.city;
  const cat = p.category ? config.categories.find((c) => c.id === p.category) : null;
  const vars = { name: p.name, place: place ?? '', city: p.city ?? '', category: cat?.plural ?? 'local businesses', brand: b.name, link: b.link ?? '' };
  const pitch = fill(b.pitch, vars);
  const cta = fill(b.callToAction ?? 'You can find out more here: {link}', vars);
  const praise = p.rating !== null && p.rating >= 4 && p.reviewCount !== null && p.reviewCount >= 10
    ? `Your ${p.rating.toFixed(1)} rating from ${p.reviewCount.toLocaleString('en')} Google reviews stood out. `
    : '';
  const alongside = p.competitors?.length ? `You can keep using ${p.competitors.join(' and ')} and add us alongside. ` : '';

  return {
    whatsapp:
      `Hello, this is ${who}. I found ${p.name} on Google. ${praise}${pitch} ${alongside}${cta}\n\n` +
      'If you would rather not hear from us, reply STOP and I will not message again.',
    emailSubject: fill(b.emailSubject ?? '{name} and {brand}', vars),
    emailBody:
      `Hello,\n\n${firstWord ? `My name is ${firstWord} and I work with ${b.name}` : `I am writing from ${b.name}`}. ` +
      `I found ${p.name} on Google and wanted to reach out. ${praise}\n\n${pitch} ${alongside}\n\n${cta}\n` +
      'Or reply to this email and I will get in touch to walk you through it.\n\n' +
      `If this is not of interest, reply to say so and we will not contact you again.\n\nThank you,\n${firstWord ? `${b.senderName.trim()}\n${b.name}` : `The ${b.name} team`}`,
    callScript: [
      `Greet and confirm you are speaking to the owner or manager of ${p.name}.`,
      `Say who you are: ${who}. Say you found them on Google.`,
      praise ? `Mention their ${p.rating.toFixed(1)} rating from ${p.reviewCount.toLocaleString('en')} reviews.` : null,
      p.competitors?.length ? `They already use ${p.competitors.join(', ')}: ask how that is going.` : null,
      `Offer: ${pitch}`,
      `Next step: ${cta}`,
      'If they are not interested, thank them, note it, and do not call again.',
    ].filter(Boolean).map((line, i) => `${i + 1}. ${line}`).join('\n'),
  };
};
