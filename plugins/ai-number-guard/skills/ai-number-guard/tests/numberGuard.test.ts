import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractNumbers, factNumbers, markUnverified, verifyNumbers } from '../templates/numberGuard.ts';

const facts = {
  period: { from: '2026-11-01', to: '2026-11-30' },
  followers: 4700, growthPct: 4.25, reach: 1650, churnRate: 0.12, change: -5, revenue: 1234567,
  accounts: [{ name: 'IG', followers: 4700 }], note: 'Net growth was 230 followers',
};
const unverified = (text: string, f: unknown = facts) => verifyNumbers(text, f).unverified;

describe('verifyNumbers accepts figures that are in the data', () => {
  it('however they are written', () => {
    assert.deepEqual(unverified('Followers reached 4,700, up 4.25% (230 gained). Reach was 1,650.'), []);
    assert.deepEqual(unverified('₦30,000 spent', { spend: 30000 }), []);
  });
  it('rounded to the precision stated', () => {
    assert.deepEqual(unverified('About 4.3% growth'), []);
    assert.deepEqual(unverified('Roughly 4.7k followers'), []);
    assert.deepEqual(unverified('Revenue was $1.2M'), []);
    assert.deepEqual(unverified('Revenue was about 1.23m'), []);
  });
  it('a percentage against a fraction, and ignoring the sign', () => {
    assert.deepEqual(unverified('Churn was 12%'), []);
    assert.deepEqual(unverified('Visits fell 5% this month'), []);
  });
  it('numbers that appear inside strings in the data', () => {
    assert.deepEqual(unverified('We gained 230 followers'), []);
  });
});

describe('verifyNumbers flags figures the model made up', () => {
  it('wrong values and wrong precision', () => {
    assert.deepEqual(unverified('Followers hit 5,200 and reach was 1,650.'), ['5,200']);
    assert.deepEqual(unverified('Growth was 9.9%'), ['9.9%']);
    assert.deepEqual(unverified('Reach was 1,651'), ['1,651']);
    assert.deepEqual(unverified('Revenue was $2M'), ['2M']);
  });
  it('derived figures, so the reader checks them', () => {
    assert.deepEqual(unverified('That is 470 more than before'), ['470']);
  });
  it('a percentage does not match an unrelated whole number', () => {
    assert.deepEqual(unverified('Up 12% on last month', { visits: 12000 }), ['12%']);
  });
  it('de-duplicates and counts what it checked', () => {
    assert.deepEqual(verifyNumbers('999 then 999 then 4,700', facts), { checked: 3, unverified: ['999'] });
  });
});

describe('what is not a claim', () => {
  it('dates, years, times, list markers, versions and quarters', () => {
    const r = verifyNumbers('1. In 2026, between 2026-11-01 and 11/30/2026 at 10:30 am (Q4, v1.4.0), followers were 4,700.\n2) Next steps', facts);
    assert.deepEqual(r, { checked: 1, unverified: [] });
  });
  it('a year-looking number with a percent or decimals is still a claim', () => {
    assert.deepEqual(unverified('Up 2026%'), ['2026%']);
  });
  it('the allow list', () => {
    assert.deepEqual(verifyNumbers('Scored 87 out of 100', { score: 87 }, { allow: [100] }).unverified, []);
  });
});

describe('helpers', () => {
  it('extractNumbers reads suffixes and percent', () => {
    const [a, b, c] = extractNumbers('1,250 and 1.2k and 3bn and 7 %');
    assert.equal(a.value, 1250); assert.equal(b.value, 1200); assert.equal(c.value, 3e9);
    assert.equal(extractNumbers('7 %')[0].percent, true);
  });
  it('factNumbers walks nested data and survives cycles', () => {
    const cyclic: Record<string, unknown> = { a: [{ b: 3 }], c: 'saw 12 posts' };
    cyclic.self = cyclic;
    assert.deepEqual(factNumbers(cyclic).sort((x, y) => x - y), [3, 12]);
  });
  it('markUnverified splits text for highlighting, without matching inside other numbers', () => {
    assert.deepEqual(markUnverified('Reach 470, not 1,470.', ['470']), [
      { text: 'Reach ', unverified: false }, { text: '470', unverified: true }, { text: ', not 1,470.', unverified: false },
    ]);
    assert.deepEqual(markUnverified('fine', []), [{ text: 'fine', unverified: false }]);
  });
});
