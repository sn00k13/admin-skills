#!/usr/bin/env node
// Lead finder CLI: plain-language request → Google Places → each business's own website →
// contacts + fit score + first-contact drafts → JSON and CSV files. Nothing is ever sent.
//
//   node find-leads.mjs --query "bakeries in Lekki Lagos with 20+ reviews" [options]
//
// Options:
//   --query <text>       what to look for (required)
//   --max <n>            businesses to fetch, 1-60 (default 20). Google bills per 20.
//   --config <file>      config file (default ./lead-finder.config.json)
//   --exclude <file.csv> businesses you already know (columns: name, city, phone, email)
//   --min-score <n>      drop leads scoring below n (default 0)
//   --no-websites        skip reading business websites (faster, fewer contacts)
//   --out <dir>          where to write results (default ./lead-finder-output)
//   --stub               made-up TEST businesses, no API key needed
//   --json               print the full result as JSON to stdout instead of a summary
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, validateConfig } from './lib/config.mjs';
import { searchPlaces, maxCallsFor, MAX_RESULTS, PlacesError } from './lib/places.mjs';
import { readWebsite, mapLimit } from './lib/enrich.mjs';
import {
  interpretQuery, searchTextFor, categoryFor, cleanPhone, phoneKey, linkKind, pickEmail, scoreProspect, meetsBar,
  matchKnown, parseCsv, toCsv, buildDrafts, waNumber,
} from './lib/rules.mjs';

const SITE_CONCURRENCY = 4;

const { values: args } = parseArgs({
  options: {
    query: { type: 'string', short: 'q' },
    max: { type: 'string', default: '20' },
    config: { type: 'string' },
    exclude: { type: 'string' },
    'min-score': { type: 'string', default: '0' },
    'no-websites': { type: 'boolean', default: false },
    out: { type: 'string', default: 'lead-finder-output' },
    stub: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const fail = (msg) => { console.error(`lead-finder: ${msg}`); process.exit(1); };

if (args.help || !args.query) {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 17).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(args.help ? 0 : 1);
}

const maxResults = Number(args.max);
if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > MAX_RESULTS) fail(`--max must be a whole number from 1 to ${MAX_RESULTS}`);
const minScore = Number(args['min-score']);
if (!Number.isFinite(minScore)) fail('--min-score must be a number');

let config, configSource;
try { ({ config, source: configSource } = loadConfig(args.config)); } catch (e) { fail(e.message); }
const problems = validateConfig(config);
if (problems.length) fail(`config problems:\n  - ${problems.join('\n  - ')}`);
if (!configSource) console.error('lead-finder: no lead-finder.config.json found, using generic defaults. Drafts will say "Your Company" until you add one.');

let known = [];
if (args.exclude) {
  if (!fs.existsSync(args.exclude)) fail(`exclude list not found: ${args.exclude}`);
  known = parseCsv(fs.readFileSync(args.exclude, 'utf8')).map((r) => ({
    name: r.name ?? r['business name'] ?? '', city: r.city || null, phoneKey: phoneKey(r.phone), email: (r.email || '').toLowerCase() || null,
  })).filter((k) => k.name || k.phoneKey || k.email);
}

const criteria = interpretQuery(args.query, config);
const textQuery = searchTextFor(args.query) || args.query;

const buildLead = async (place) => {
  const kind = place.website ? linkKind(place.website) : null;
  const page = kind === 'site' && !args['no-websites'] ? await readWebsite(place.website, config) : null;

  const placePhone = place.phone ? cleanPhone(place.phone, config) ?? place.phone : null;
  const waFromLink = kind === 'whatsapp' ? place.website.match(/(\d{8,15})/)?.[1] : null;
  const whatsapp = (waFromLink ? `+${waFromLink}` : null) ?? page?.whatsapp ?? null;
  const phone = placePhone ?? page?.phones[0] ?? whatsapp;
  const emails = page?.emails ?? [];
  const email = pickEmail(emails, kind === 'site' ? place.website : null);
  const category = categoryFor(place.types, place.primaryType, place.name, config) ?? criteria.category;

  const signals = {
    offersDelivery: place.offersDelivery,
    fitKeywordsFound: page?.fitKeywordsFound ?? [],
    competitors: page?.competitors ?? [],
    ordersViaChat: page?.ordersViaChat ?? false,
    websiteRead: Boolean(page),
  };
  const { score, reasons } = scoreProspect(
    { category, city: place.city, address: place.address, rating: place.rating, reviewCount: place.reviewCount, phone, email, whatsapp, businessStatus: place.businessStatus, signals },
    { city: criteria.city }, config,
  );

  const phoneKeys = [phone, whatsapp, ...(page?.phones ?? [])].map(phoneKey).filter(Boolean);
  const knownMatch = matchKnown({ name: place.name, city: place.city, address: place.address, phoneKeys, emails }, known);
  const social = (k) => (kind === k ? place.website : page?.[k] ?? null);

  return {
    name: place.name, category, score, reasons,
    phone, email, whatsapp, whatsappLink: whatsapp ? `https://wa.me/${waNumber(whatsapp)}` : null,
    website: kind === 'site' ? place.website : null,
    instagram: social('instagram'), facebook: social('facebook'), tiktok: social('tiktok'), twitter: social('twitter'), youtube: social('youtube'),
    address: place.address, area: place.area, city: place.city, mapsUrl: place.mapsUrl,
    rating: place.rating, reviewCount: place.reviewCount, businessStatus: place.businessStatus,
    signals, otherEmails: emails.filter((e) => e !== email), otherPhones: (page?.phones ?? []).filter((p) => p !== phone),
    alreadyKnown: knownMatch ? knownMatch.name || knownMatch.email || 'yes' : null,
    placeId: place.placeId, test: args.stub,
    drafts: buildDrafts({ name: place.name, category, city: place.city, area: place.area, rating: place.rating, reviewCount: place.reviewCount, competitors: signals.competitors }, config),
  };
};

const main = async () => {
  const calls = maxCallsFor(maxResults);
  console.error(`lead-finder: searching "${textQuery}" (up to ${maxResults} businesses, ${args.stub
    ? 'STUB: made-up TEST data, no Google requests'
    : `at most ${calls} billable Google request${calls === 1 ? '' : 's'}`})`);
  let found;
  try {
    found = await searchPlaces(textQuery, maxResults, {
      stub: args.stub, apiKey: process.env.GOOGLE_PLACES_API_KEY, regionCode: config.search.regionCode, languageCode: config.search.languageCode,
    });
  } catch (e) {
    fail(e instanceof PlacesError ? e.message : `search failed: ${e.message}`);
  }

  const passing = found.places.filter((p) => meetsBar(p, criteria));
  const leads = await mapLimit(passing, SITE_CONCURRENCY, buildLead);
  const known_ = leads.filter((l) => l.alreadyKnown);
  const fresh = leads.filter((l) => !l.alreadyKnown && l.score >= minScore).sort((a, b) => b.score - a.score);

  const result = {
    query: args.query, searchedFor: textQuery, understood: criteria, stub: args.stub, generatedAt: new Date().toISOString(),
    googleRequests: found.calls, counts: { found: found.places.length, belowBar: found.places.length - passing.length, alreadyKnown: known_.length, belowMinScore: leads.length - known_.length - fresh.length, leads: fresh.length },
    leads: fresh, alreadyKnown: known_.map((l) => ({ name: l.name, matched: l.alreadyKnown })),
  };

  fs.mkdirSync(args.out, { recursive: true });
  const stamp = result.generatedAt.replace(/[:.]/g, '-').slice(0, 19);
  const base = path.join(args.out, `leads-${stamp}`);
  fs.writeFileSync(`${base}.json`, JSON.stringify(result, null, 2));
  const rows = fresh.map((l) => ({ ...l, reasons: l.reasons.filter((r) => r.points > 0).map((r) => r.label).join('; '), whatsappDraft: l.drafts.whatsapp, emailSubject: l.drafts.emailSubject, emailDraft: l.drafts.emailBody }));
  fs.writeFileSync(`${base}.csv`, toCsv(rows, ['score', 'name', 'category', 'phone', 'email', 'whatsapp', 'whatsappLink', 'website', 'instagram', 'facebook', 'tiktok', 'twitter', 'address', 'city', 'rating', 'reviewCount', 'mapsUrl', 'reasons', 'emailSubject', 'emailDraft', 'whatsappDraft', 'test']));

  if (args.json) { console.log(JSON.stringify(result, null, 2)); return; }
  const c = result.counts;
  console.log(`Found ${c.found}; ${c.belowBar} below your rating/review bar or closed; ${c.alreadyKnown} already known; ${c.belowMinScore} below min score; ${c.leads} leads.`);
  console.log(`Understood: category=${criteria.category ?? 'any'} city=${criteria.city ?? 'any'} area=${criteria.area ?? 'any'} minRating=${criteria.minRating ?? '-'} minReviews=${criteria.minReviews ?? '-'}`);
  console.log('');
  console.log('| Score | Business | Phone | Email | Rating |');
  console.log('|---|---|---|---|---|');
  for (const l of fresh) {
    console.log(`| ${l.score} | ${l.name} | ${l.phone ?? 'No phone found'} | ${l.email ?? 'No email found'} | ${l.rating === null ? 'Not recorded' : `${l.rating.toFixed(1)} (${l.reviewCount ?? 0})`} |`);
  }
  console.log('');
  console.log(`Saved: ${path.resolve(base)}.json and .csv`);
};

main().catch((e) => fail(e.stack ?? String(e)));
