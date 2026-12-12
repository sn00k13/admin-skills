// Where businesses come from: Google Places Text Search (New). A clearly labelled stub (--stub)
// lets you try the whole flow without a key; every stub business is named "TEST ...".

/** @typedef {{ placeId: string, name: string, address: string|null, city: string|null, area: string|null,
 *   lat: number|null, lng: number|null, types: string[], primaryType: string|null, rating: number|null,
 *   reviewCount: number|null, phone: string|null, website: string|null, mapsUrl: string|null,
 *   businessStatus: string|null, offersDelivery: boolean|null }} Place */

export class PlacesError extends Error {}

const PAGE_SIZE = 20;
export const MAX_RESULTS = 60; // Text Search returns at most 3 pages of 20.

const FIELD_MASK = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.addressComponents', 'places.location', 'places.types',
  'places.primaryType', 'places.rating', 'places.userRatingCount', 'places.nationalPhoneNumber', 'places.internationalPhoneNumber',
  'places.websiteUri', 'places.googleMapsUri', 'places.businessStatus', 'places.delivery', 'nextPageToken',
].join(',');

const component = (cs, ...types) => {
  for (const t of types) {
    const hit = cs?.find((c) => c.types?.includes(t))?.longText;
    if (hit) return hit;
  }
  return null;
};

/** Pure: Google's place shape → ours. Missing values stay null. @returns {Place} */
export const fromGoogle = (g) => ({
  placeId: g.id,
  name: g.displayName?.text?.trim() || 'Unnamed business',
  address: g.formattedAddress ?? null,
  city: component(g.addressComponents, 'locality', 'administrative_area_level_2', 'administrative_area_level_1'),
  area: component(g.addressComponents, 'sublocality_level_1', 'sublocality', 'neighborhood'),
  lat: g.location?.latitude ?? null,
  lng: g.location?.longitude ?? null,
  types: g.types ?? [],
  primaryType: g.primaryType ?? null,
  rating: typeof g.rating === 'number' ? g.rating : null,
  reviewCount: typeof g.userRatingCount === 'number' ? g.userRatingCount : null,
  phone: g.internationalPhoneNumber ?? g.nationalPhoneNumber ?? null,
  website: g.websiteUri ?? null,
  mapsUrl: g.googleMapsUri ?? null,
  businessStatus: g.businessStatus ?? null,
  offersDelivery: typeof g.delivery === 'boolean' ? g.delivery : null,
});

const searchGoogle = async (query, maxResults, { apiKey, regionCode, languageCode }) => {
  const places = [];
  let calls = 0;
  let pageToken;
  while (places.length < maxResults) {
    calls++;
    let data;
    try {
      const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': FIELD_MASK },
        body: JSON.stringify({
          textQuery: query, pageSize: PAGE_SIZE,
          ...(regionCode ? { regionCode } : {}), ...(languageCode ? { languageCode } : {}), ...(pageToken ? { pageToken } : {}),
        }),
      });
      data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
    } catch (err) {
      // Keep what earlier pages returned; only a failed first page fails the run.
      if (places.length) break;
      throw new PlacesError(`Google Places request failed: ${err.message}`);
    }
    places.push(...(data.places ?? []).map(fromGoogle));
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }
  return { places: places.slice(0, maxResults), calls };
};

/** Made-up businesses for trying the tool. Every name says TEST so a stub row is never mistaken for a real one. */
const searchStub = async (query, maxResults) => {
  const slug = query.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  const base = (i, o) => ({
    placeId: `stub-${slug}-${i}`, name: `TEST Business ${i}`, address: '1 Test Road, Testville', city: 'Testville', area: 'Old Town',
    lat: null, lng: null, types: ['restaurant'], primaryType: 'restaurant', rating: null, reviewCount: null, phone: null, website: null,
    mapsUrl: null, businessStatus: 'OPERATIONAL', offersDelivery: null, ...o,
  });
  const places = [
    base(1, { name: 'TEST Corner Kitchen', rating: 4.6, reviewCount: 320, phone: '+1 555 010 0001', offersDelivery: true }),
    base(2, { name: 'TEST Corner Pharmacy', types: ['pharmacy'], primaryType: 'pharmacy', rating: 4.1, reviewCount: 48, phone: '+1 555 010 0002' }),
    base(3, { name: 'TEST Sweet Crumbs Bakery', types: ['bakery'], primaryType: 'bakery', rating: 3.2, reviewCount: 4, website: 'https://instagram.com/test_sweet_crumbs' }),
    base(4, { name: 'TEST No Details Store', types: ['store'], primaryType: 'store' }),
    base(5, { name: 'TEST Closed Grill', rating: 4.8, reviewCount: 900, phone: '+1 555 010 0005', businessStatus: 'CLOSED_PERMANENTLY' }),
  ];
  return { places: places.slice(0, maxResults), calls: 0 };
};

export const searchPlaces = async (query, maxResults, opts) => {
  const limit = Math.min(MAX_RESULTS, Math.max(1, maxResults));
  if (opts.stub) return searchStub(query, limit);
  if (!opts.apiKey) throw new PlacesError('Set GOOGLE_PLACES_API_KEY (or run with --stub to try it with made-up TEST data).');
  return searchGoogle(query, limit, opts);
};

/** Most billable requests a search of this size can make. */
export const maxCallsFor = (maxResults) => Math.ceil(Math.min(MAX_RESULTS, Math.max(1, maxResults)) / PAGE_SIZE);
