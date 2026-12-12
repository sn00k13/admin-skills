// AI number guard: an AI model may only state numbers that are in the data it was given.
// Every figure in its reply that cannot be found there is returned as `unverified`, so the app
// can flag it to the reader instead of presenting it as fact. Pure, no imports.
//
//   const { unverified } = verifyNumbers(replyText, factsSentToTheModel);
//
// A figure counts as verified when some number in the facts, rounded to the precision the reply
// states it with, equals it: "4.3%" matches 4.25; "4.7k" matches 4,700; "$1.2M" matches 1,234,567.
// A percentage also matches a fraction (12% ↔ 0.12). A sign is ignored ("down 5%" ↔ -5).
// Derived figures (sums, differences, ratios the model worked out) are NOT verified on purpose:
// the reader should check those.

export interface Claimed {
  /** The figure as written in the text. */
  raw: string;
  value: number;
  /** Decimal places the text states it to; 0 for 4.7k-style abbreviations. */
  decimals: number;
  percent: boolean;
  /** Significant figures implied by an abbreviation like 4.7k (null when written out in full). */
  sigFigs: number | null;
}

export interface VerifyOptions {
  /** Allow "12%" to match 0.12 in the facts. Default true. */
  fractionPercent?: boolean;
  /** Extra numbers the reply may always use (e.g. 100 for "out of 100"). */
  allow?: number[];
}

export interface VerifyResult {
  /** How many figures in the text were checked. */
  checked: number;
  /** Figures not found in the facts, as written, de-duplicated. */
  unverified: string[];
}

const SUFFIX: Record<string, number> = { k: 1e3, m: 1e6, mn: 1e6, b: 1e9, bn: 1e9 };

/**
 * Numbers a reader would take as claims. Dates, years, clock times, list markers and version-like
 * strings are not claims. Handles 1,250  4.25%  ₦30,000  $1.2M  1.2k  3bn  -5.
 */
export const extractNumbers = (text: string): Claimed[] => {
  const cleaned = text
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+Z?)?\b/g, ' ')         // ISO dates and timestamps
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, ' ')                     // 12/31/2026, 31/12/26
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\s?(?:am|pm)?\b/gi, ' ')        // clock times
    .replace(/\b(?:19|20)\d{2}\b(?![.,]\d|\s?%)/g, ' ')                 // years
    .replace(/\bv?\d+\.\d+\.\d+\b/g, ' ')                               // versions like 1.4.0
    .replace(/^\s*\d{1,2}[.)]\s+/gm, ' ')                               // "1. " / "2) " list markers
    .replace(/\b(?:Q[1-4]|H[12])\b/g, ' ');                              // quarters and halves
  const out: Claimed[] = [];
  const re = /(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s?(bn|mn|[kKmMbB])?(?![A-Za-z])(\s?%)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned))) {
    const intPart = m[1].replace(/,/g, '');
    const dec = m[2] ?? '';
    const suffix = m[3]?.toLowerCase();
    let value = Number(dec ? `${intPart}.${dec}` : intPart);
    if (suffix) value *= SUFFIX[suffix];
    if (!Number.isFinite(value)) continue;
    const digits = (intPart.replace(/^0+/, '') + dec).length || 1;
    out.push({ raw: m[0].trim(), value, decimals: suffix ? 0 : dec.length, percent: Boolean(m[4]), sigFigs: suffix ? digits : null });
  }
  return out;
};

/** Every number anywhere in a JSON-like value, including numbers written inside strings. */
export const factNumbers = (facts: unknown): number[] => {
  const out: number[] = [];
  const seen = new WeakSet<object>();
  const walk = (v: unknown) => {
    if (typeof v === 'number' && Number.isFinite(v)) out.push(v);
    else if (typeof v === 'bigint') out.push(Number(v));
    else if (typeof v === 'string') for (const n of extractNumbers(v)) out.push(n.value);
    else if (v && typeof v === 'object') {
      if (seen.has(v)) return;
      seen.add(v);
      (Array.isArray(v) ? v : Object.values(v as Record<string, unknown>)).forEach(walk);
    }
  };
  walk(facts);
  return out;
};

const roundTo = (x: number, decimals: number) => { const p = 10 ** decimals; return Math.round(x * p) / p; };
const roundSig = (x: number, sig: number) => (x === 0 ? 0 : Number(x.toPrecision(sig)));

const matches = (c: Claimed, fact: number, opts: VerifyOptions): boolean => {
  const candidates = [Math.abs(fact)];
  if (c.percent && opts.fractionPercent !== false && Math.abs(fact) <= 1) candidates.push(Math.abs(fact) * 100);
  return candidates.some((f) =>
    Math.abs(f - c.value) < 1e-9 ||
    roundTo(f, c.decimals) === c.value ||
    (c.sigFigs !== null && roundSig(f, c.sigFigs) === c.value));
};

/** Figures in `text` that are not present (to the precision stated) in `facts`. */
export const verifyNumbers = (text: string, facts: unknown, opts: VerifyOptions = {}): VerifyResult => {
  const known = [...factNumbers(facts), ...(opts.allow ?? [])];
  const claims = extractNumbers(text);
  const unverified = claims.filter((c) => !known.some((f) => matches(c, f, opts))).map((c) => c.raw);
  return { checked: claims.length, unverified: [...new Set(unverified)] };
};

/**
 * The text split into plain and unverified parts, for highlighting in a UI:
 *   segments.map(s => s.unverified ? <mark title="Not in the data">{s.text}</mark> : s.text)
 */
export const markUnverified = (text: string, unverified: string[]): Array<{ text: string; unverified: boolean }> => {
  if (!unverified.length) return [{ text, unverified: false }];
  const escaped = [...unverified].sort((a, b) => b.length - a.length).map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(?<![\\d.,])(${escaped.join('|')})(?![\\d])`, 'g');
  const out: Array<{ text: string; unverified: boolean }> = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index), unverified: false });
    out.push({ text: m[0], unverified: true });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), unverified: false });
  return out;
};
