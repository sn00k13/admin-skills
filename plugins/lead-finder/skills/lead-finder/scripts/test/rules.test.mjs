import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildDrafts, categoryFor, cleanPhone, extractContacts, interpretQuery, linkKind, matchKnown, meetsBar, normalizeName,
  parseCsv, phoneKey, pickEmail, scoreProspect, searchTextFor, splitPlace, toCsv, waNumber,
} from '../lib/rules.mjs';
import { isPrivateAddress } from '../lib/enrich.mjs';
import { fromGoogle, maxCallsFor } from '../lib/places.mjs';
import { DEFAULT_CONFIG, validateConfig } from '../lib/config.mjs';

const ng = JSON.parse(fs.readFileSync(new URL('../../presets/nigeria-delivery.json', import.meta.url), 'utf8'));
ng.business = { ...ng.business, name: 'Acme', senderName: 'Ada Obi', link: 'https://acme.example/join' };
const us = { ...DEFAULT_CONFIG, phone: { countryCode: '1', nationalPrefix: '', nationalDigits: [10, 10] } };
const noSignals = { offersDelivery: null, fitKeywordsFound: [], competitors: [], ordersViaChat: false, websiteRead: false };

describe('interpretQuery', () => {
  it('reads category, area, city and both thresholds from one sentence', () => {
    assert.deepEqual(interpretQuery('pharmacies in Wuse 2 Abuja with 50+ reviews rated 4.2+', ng), {
      category: 'pharmacy', city: 'Abuja', area: 'Wuse 2', minRating: 4.2, minReviews: 50,
    });
  });
  it('handles a comma-separated place and a multi-word city', () => {
    const q = interpretQuery('Restaurants in GRA Phase 2, Port Harcourt', ng);
    assert.equal(q.category, 'restaurant'); assert.equal(q.city, 'Port Harcourt'); assert.equal(q.area, 'Gra Phase 2');
    assert.equal(interpretQuery('bakeries around Rumuola Port Harcourt', ng).area, 'Rumuola');
  });
  it('leaves what was not said as null', () => {
    assert.deepEqual(interpretQuery('supermarkets', ng), { category: 'grocery', city: null, area: null, minRating: null, minReviews: null });
    assert.equal(interpretQuery('anything in Uyo', ng).category, null);
  });
  it('takes the category from the subject, not from a word inside the place name', () => {
    assert.equal(interpretQuery('food in Meat Market Road Aba', ng).category, 'restaurant');
  });
  it('ignores impossible ratings and strips the country name', () => {
    assert.equal(interpretQuery('wine shops in Lekki rated 9', ng).minRating, null);
    assert.deepEqual(splitPlace('Ikeja, Nigeria', ng), { city: 'Ikeja', area: null });
    assert.deepEqual(splitPlace('', ng), { city: null, area: null });
  });
  it('searchTextFor drops the thresholds Google would not understand', () => {
    assert.equal(searchTextFor('pharmacies in Wuse 2 Abuja with 50+ reviews rated 4.2+'), 'pharmacies in Wuse 2 Abuja');
    assert.equal(searchTextFor('butchers in Enugu with 4 stars'), 'butchers in Enugu');
    assert.equal(searchTextFor('bakeries in Austin'), 'bakeries in Austin');
  });
});

describe('categoryFor', () => {
  it('prefers the provider primary type, then other types (with wildcards), then the name', () => {
    assert.equal(categoryFor(['store', 'food'], 'pharmacy', 'Health Plus', ng), 'pharmacy');
    assert.equal(categoryFor(['nigerian_restaurant', 'food'], null, 'Bole King', ng), 'restaurant');
    assert.equal(categoryFor(['store'], null, 'Chidi Cooking Gas Depot', ng), 'gas');
  });
  it('honours blocked types and stays null when unclear', () => {
    assert.equal(categoryFor(['gas_station'], 'gas_station', 'Total Gas Station', ng), null);
    assert.equal(categoryFor(['point_of_interest'], null, 'Emeka and Sons', ng), null);
  });
});

describe('phones', () => {
  it('cleans Nigerian formats to E.164', () => {
    assert.equal(cleanPhone('0803 123 4567', ng), '+2348031234567');
    assert.equal(cleanPhone('+234 (803) 123-4567', ng), '+2348031234567');
    assert.equal(cleanPhone('234 803 123 4567', ng), '+2348031234567');
    assert.equal(cleanPhone('12345', ng), null);
  });
  it('cleans US formats with no national prefix', () => {
    assert.equal(cleanPhone('(415) 555-0100', us), '+14155550100');
    assert.equal(cleanPhone('1 415 555 0100', us), '+14155550100');
    assert.equal(cleanPhone('555-0100', us), null);
  });
  it('waNumber and phoneKey', () => {
    assert.equal(waNumber('+2348031234567'), '2348031234567');
    assert.equal(phoneKey('0803 123 4567'), phoneKey('+234 803 123 4567'));
    assert.equal(phoneKey(''), null);
  });
});

describe('extractContacts', () => {
  const html = `
    <html><head><style>.a{color:red}</style><script>var e="tracker@sentry.io"</script></head><body>
      <a href="mailto:Orders@MamaPut.ng?subject=Hi">Email us</a> or info@mamaput.ng. Logo: hero@2x.png
      <a href="tel:+234 803 123 4567">Call</a> Also 0802-555-1234 and 12345. Price 2500 naira, order no 20261112.
      <a href="https://wa.me/2348031234567?text=I%20want%20to%20order">Order on WhatsApp</a>
      <a href="https://www.instagram.com/mamaput_ph/">IG</a> <a href="https://instagram.com/p/abc123">post</a>
      <a href="https://facebook.com/sharer/sharer.php?u=x">share</a> <a href="https://web.facebook.com/mamaputph">FB</a>
      <a href="https://www.tiktok.com/@mamaput_ph?lang=en">TT</a> <a href="https://twitter.com/intent/tweet?text=x">tweet</a>
      <a href="/contact-us#form">Contact</a>
      We offer home delivery. Find us on Chowdeck and Glovo.
    </body></html>`;
  const c = extractContacts(html, 'https://mamaput.ng/', ng);

  it('finds real emails and drops asset names and tracker addresses', () => {
    assert.deepEqual(c.emails, ['orders@mamaput.ng', 'info@mamaput.ng']);
  });
  it('finds numbers from links and text, not prices or order numbers', () => {
    assert.deepEqual(c.phones, ['+2348031234567', '+2348025551234']);
  });
  it('finds WhatsApp, profile links (not posts or share buttons) and the contact page', () => {
    assert.equal(c.whatsapp, '+2348031234567');
    assert.equal(c.instagram, 'https://www.instagram.com/mamaput_ph');
    assert.equal(c.facebook, 'https://www.facebook.com/mamaputph');
    assert.equal(c.tiktok, 'https://www.tiktok.com/@mamaput_ph');
    assert.equal(c.twitter, null);
    assert.equal(c.contactPage, 'https://mamaput.ng/contact-us');
  });
  it('reads fit signals from the config', () => {
    assert.deepEqual(c.fitKeywordsFound, ['deliver(y|ies|ed|s|ing)?']);
    assert.deepEqual(c.competitors, ['Chowdeck', 'Glovo']);
    assert.equal(c.ordersViaChat, true);
  });
  it('returns empty results, not guesses, for a page with nothing on it', () => {
    assert.deepEqual(extractContacts('<p>Welcome</p>', 'https://x.ng', ng), {
      emails: [], phones: [], whatsapp: null, instagram: null, facebook: null, tiktok: null, twitter: null, youtube: null,
      contactPage: null, fitKeywordsFound: [], competitors: [], ordersViaChat: false,
    });
  });
});

describe('contact helpers', () => {
  it('pickEmail prefers the address on the business domain', () => {
    assert.equal(pickEmail(['owner@gmail.com', 'info@shop.ng'], 'https://www.shop.ng/home'), 'info@shop.ng');
    assert.equal(pickEmail([], 'https://shop.ng'), null);
  });
  it('linkKind spots social profiles used as a website', () => {
    assert.equal(linkKind('https://www.instagram.com/shop'), 'instagram');
    assert.equal(linkKind('https://wa.me/2348031234567'), 'whatsapp');
    assert.equal(linkKind('https://x.com/shop'), 'twitter');
    assert.equal(linkKind('https://shop.ng'), 'site');
    assert.equal(linkKind('not a url'), 'site');
  });
});

describe('scoreProspect', () => {
  const base = { category: 'restaurant', city: 'Port Harcourt', address: '1 Aba Rd, Port Harcourt', rating: 4.6, reviewCount: 320, phone: '+2348031234567', email: 'a@b.ng', whatsapp: '+2348031234567', businessStatus: 'OPERATIONAL', signals: { ...noSignals, offersDelivery: true, competitors: ['Chowdeck'], ordersViaChat: true } };
  const score = (p, city = 'Port Harcourt') => scoreProspect(p, { city }, ng);

  it('gives a strong, reachable business in the right city the full 100', () => {
    const r = score(base);
    assert.equal(r.score, 100);
    assert.deepEqual(r.reasons.map((x) => x.points), [20, 10, 15, 15, 10, 10, 5, 10, 5]);
  });
  it('scores missing readings as 0 and says they were not recorded', () => {
    const r = score({ ...base, rating: null, reviewCount: null, phone: null, email: null, whatsapp: null, signals: noSignals });
    assert.equal(r.score, 30);
    for (const label of ['Rating not recorded', 'Review count not recorded', 'No phone number found', 'No email found']) {
      assert.ok(r.reasons.some((x) => x.label === label), label);
    }
  });
  it('gives nothing for the wrong city or unclear category; skips the city test when none was asked', () => {
    assert.equal(score({ ...base, city: 'Aba', address: '5 Market Rd, Aba' }).score, 90);
    assert.equal(score({ ...base, category: null }).score, 80);
    assert.equal(score(base, null).score, 90);
  });
  it('counts website keywords when Google says nothing about delivery', () => {
    assert.equal(score({ ...base, signals: { ...noSignals, fitKeywordsFound: ['deliver'] }, whatsapp: null }).score, 85);
  });
  it('scores a closed business 0 whatever else is true', () => {
    assert.deepEqual(score({ ...base, businessStatus: 'CLOSED_PERMANENTLY' }), { score: 0, reasons: [{ label: 'Closed permanently', points: 0 }] });
  });
  it('meetsBar: a threshold cannot be met by a missing value', () => {
    const crit = { minRating: 4, minReviews: null };
    assert.equal(meetsBar({ rating: null, reviewCount: 5, businessStatus: 'OPERATIONAL' }, crit), false);
    assert.equal(meetsBar({ rating: 4.2, reviewCount: null, businessStatus: 'OPERATIONAL' }, crit), true);
    assert.equal(meetsBar({ rating: 4.9, reviewCount: 9, businessStatus: 'CLOSED_PERMANENTLY' }, { minRating: null, minReviews: null }), false);
  });
});

describe('matchKnown and CSV', () => {
  const known = [
    { name: 'Mama Put Kitchen Ltd', city: 'Port Harcourt', phoneKey: '8031234567', email: 'owner@mamaput.ng' },
    { name: 'Corner Pharmacy', city: 'Aba', phoneKey: null, email: null },
  ];
  const p = (o) => ({ name: 'Somewhere Else', city: 'Port Harcourt', address: null, phoneKeys: [], emails: [], ...o });

  it('matches on phone, email, or same name in the same city', () => {
    assert.equal(matchKnown(p({ phoneKeys: ['8031234567'] }), known)?.name, 'Mama Put Kitchen Ltd');
    assert.equal(matchKnown(p({ emails: ['owner@mamaput.ng'] }), known)?.name, 'Mama Put Kitchen Ltd');
    assert.equal(matchKnown(p({ name: 'MAMA PUT KITCHEN' }), known)?.name, 'Mama Put Kitchen Ltd');
  });
  it('does not match the same name in a different city', () => {
    assert.equal(matchKnown(p({ name: 'Corner Pharmacy' }), known), null);
  });
  it('normalizeName ignores case, punctuation and company suffixes', () => {
    assert.equal(normalizeName("Chidi's Grill & Bar Limited"), 'chidi s grill and bar');
  });
  it('parseCsv handles quotes and toCsv round-trips', () => {
    const rows = parseCsv('Name,City,Phone\n"Grill, Bar & Co","Lagos",0803 123 4567\r\n\n');
    assert.deepEqual(rows, [{ name: 'Grill, Bar & Co', city: 'Lagos', phone: '0803 123 4567' }]);
    assert.deepEqual(parseCsv(toCsv(rows, ['name', 'city', 'phone'])), rows);
  });
});

describe('buildDrafts', () => {
  const business = { name: 'Mama Put Kitchen', category: 'restaurant', city: 'Port Harcourt', area: 'GRA Phase 2', rating: 4.6, reviewCount: 320, competitors: ['Chowdeck'] };
  const d = buildDrafts(business, ng);

  it('uses only facts held: name, place, rating, link, sender', () => {
    assert.match(d.whatsapp, /this is Ada from Acme/);
    assert.match(d.whatsapp, /4\.6 rating from 320 Google reviews/);
    assert.match(d.whatsapp, /serving GRA Phase 2/);
    assert.match(d.whatsapp, /https:\/\/acme\.example\/join/);
    assert.match(d.whatsapp, /keep using Chowdeck/);
    assert.equal(d.emailSubject, 'Listing Mama Put Kitchen on Acme');
  });
  it('speaks as the team when there is no sender name', () => {
    const team = buildDrafts(business, { ...ng, business: { ...ng.business, senderName: '' } });
    assert.match(team.whatsapp, /Hello, this is the Acme team\. I found/);
    assert.ok(team.emailBody.trim().endsWith('The Acme team'));
  });
  it('always offers a way to decline', () => {
    assert.match(d.whatsapp, /reply STOP/);
    assert.match(d.emailBody, /will not contact you again/);
  });
  it('says nothing about a missing or weak rating, and never prints null', () => {
    const plain = buildDrafts({ ...business, rating: null, reviewCount: null, competitors: [], category: null, area: null, city: null }, ng);
    assert.doesNotMatch(plain.whatsapp + plain.emailBody + plain.callScript, /rating|reviews|null|undefined/);
    assert.doesNotMatch(buildDrafts({ ...business, rating: 3.1 }, ng).emailBody, /rating/);
  });
});

describe('places, config and network guards', () => {
  it('fromGoogle keeps missing values null', () => {
    const p = fromGoogle({ id: 'abc', displayName: { text: 'Shop' }, addressComponents: [{ longText: 'Lagos', types: ['locality'] }] });
    assert.equal(p.city, 'Lagos'); assert.equal(p.rating, null); assert.equal(p.phone, null); assert.equal(p.offersDelivery, null);
  });
  it('maxCallsFor counts pages of 20, capped at three', () => {
    assert.deepEqual([1, 20, 21, 60, 500].map(maxCallsFor), [1, 1, 2, 3, 3]);
  });
  it('isPrivateAddress blocks internal ranges and allows public ones', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.187', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
      assert.equal(isPrivateAddress(ip), true, ip);
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '102.89.0.1', '2606:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);
  });
  it('the shipped preset and defaults are valid', () => {
    assert.deepEqual(validateConfig(ng), []);
    assert.deepEqual(validateConfig(DEFAULT_CONFIG), []);
    assert.ok(validateConfig({ business: {}, categories: [] }).length >= 2);
  });
});
