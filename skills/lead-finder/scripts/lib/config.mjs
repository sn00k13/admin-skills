// Loads lead-finder.config.json and fills in defaults. A missing config falls back to a generic
// setup, with a warning, so --stub runs work out of the box.
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CONFIG = {
  business: {
    name: 'Your Company',
    senderName: '',
    pitch: 'We help {category} in {place} reach more customers.',
    callToAction: 'You can find out more here: {link}',
    emailSubject: '{name} and {brand}',
    link: 'https://example.com',
  },
  search: { regionCode: '', languageCode: 'en', countryName: '' },
  phone: { countryCode: '', nationalPrefix: '', nationalDigits: [6, 12] },
  categories: [
    { id: 'restaurant', label: 'Restaurant', plural: 'restaurants', keywords: ['restaurants?', 'eater(y|ies)', 'food', 'cafes?', 'diners?'], placeTypes: ['restaurant', '*_restaurant', 'cafe', 'meal_takeaway', 'meal_delivery', 'fast_food'] },
    { id: 'bakery', label: 'Bakery', plural: 'bakeries', keywords: ['baker(y|ies)', 'cakes?', 'pastr(y|ies)'], placeTypes: ['bakery', 'pastry_shop', 'cake_shop', 'dessert_shop'] },
    { id: 'pharmacy', label: 'Pharmacy', plural: 'pharmacies', keywords: ['pharmac(y|ies)', 'chemists?', 'drug ?stores?'], placeTypes: ['pharmacy', 'drugstore'] },
    { id: 'grocery', label: 'Grocery', plural: 'grocery stores', keywords: ['super ?markets?', 'grocer(y|ies)', 'convenience stores?'], placeTypes: ['supermarket', 'grocery_store', 'convenience_store'] },
  ],
  categoryNameBlockTypes: [],
  knownCities: [],
  competitors: [],
  fitKeywords: ['deliver(y|ies|s|ing)?', 'order online'],
  userAgent: 'LeadFinder/1.0 (+https://github.com/sn00k13/lead-finder-skill)',
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const deepMerge = (base, over) => {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) out[k] = isObj(v) && isObj(base[k]) ? deepMerge(base[k], v) : v;
  return out;
};

/** Problems that would make results or drafts wrong. Empty array = fine. */
export const validateConfig = (c) => {
  const errs = [];
  if (!c.business?.name) errs.push('business.name is required');
  if (!c.business?.pitch) errs.push('business.pitch is required');
  if (!Array.isArray(c.categories)) errs.push('categories must be a list');
  for (const cat of c.categories ?? []) {
    if (!cat.id) errs.push('every category needs an id');
    for (const k of cat.keywords ?? []) { try { new RegExp(k); } catch { errs.push(`category ${cat.id}: bad keyword pattern ${k}`); } }
  }
  for (const comp of c.competitors ?? []) { try { new RegExp(comp.pattern, 'i'); } catch { errs.push(`competitor ${comp.name}: bad pattern`); } }
  return errs;
};

export const loadConfig = (file) => {
  const candidates = file ? [file] : ['lead-finder.config.json'];
  for (const f of candidates) {
    const full = path.resolve(f);
    if (fs.existsSync(full)) {
      const raw = JSON.parse(fs.readFileSync(full, 'utf8'));
      return { config: deepMerge(DEFAULT_CONFIG, raw), source: full };
    }
    if (file) throw new Error(`Config not found: ${full}`);
  }
  return { config: DEFAULT_CONFIG, source: null };
};
