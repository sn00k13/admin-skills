import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_VERSION_SETTINGS, applyVersionUpdate, compareVersions, parsePlatform, parseReleaseNotes, policyFor, readPolicy, updateState,
  type VersionSettings,
} from '../templates/shared/appVersion.ts';

const live: VersionSettings = {
  android: { min: '1.2.0', latest: '1.4.0', storeUrl: 'https://play.google.com/store/apps/details?id=x', releaseNotes: '- Faster checkout\n- Fixed login loop' },
  ios: { min: '0.0.0', latest: '1.3.0', storeUrl: '', releaseNotes: 'First iOS release' },
};

describe('compareVersions and updateState', () => {
  it('compares by number, not text', () => {
    assert.ok(compareVersions('1.10.0', '1.9.0') > 0);
    assert.equal(compareVersions('1.2', '1.2.0'), 0);
    assert.ok(compareVersions('2.0.0', '10.0.0') < 0);
  });
  it('blocks below min, asks below latest, else ok', () => {
    const p = { min: '1.2.0', latest: '1.4.0', storeUrl: null, notes: [] };
    assert.equal(updateState(p, '1.1.9'), 'required');
    assert.equal(updateState(p, '1.2.0'), 'available');
    assert.equal(updateState(p, '1.4.0'), 'ok');
    assert.equal(updateState(p, '1.5.0'), 'ok');
  });
});

describe('policyFor and readPolicy', () => {
  it('serves each platform its own settings, notes as a list, empty link as null', () => {
    assert.deepEqual(policyFor(live, 'android'), { min: '1.2.0', latest: '1.4.0', storeUrl: live.android.storeUrl, notes: ['Faster checkout', 'Fixed login loop'] });
    assert.equal(policyFor(live, 'ios').storeUrl, null);
    assert.equal(parsePlatform('ios'), 'ios');
    assert.equal(parsePlatform('windows'), 'android');
  });
  it('readPolicy accepts a good answer and older servers without notes', () => {
    assert.deepEqual(readPolicy({ min: '1.0.0', latest: '1.1.0', storeUrl: 'https://x.test' }), { min: '1.0.0', latest: '1.1.0', storeUrl: 'https://x.test', notes: [] });
    assert.deepEqual(readPolicy({ min: '1.0.0', latest: '1.1.0', notes: ['a', 3, ' '] })?.notes, ['a']);
  });
  it('readPolicy returns null for anything else, so the app runs', () => {
    for (const bad of [null, undefined, 'x', {}, { min: 1, latest: '1.0.0' }, { min: 'abc', latest: '1.0.0' }]) assert.equal(readPolicy(bad), null);
    assert.equal(readPolicy({ min: '1.0.0', latest: '1.0.0', storeUrl: 'javascript:alert(1)' })?.storeUrl, null);
  });
  it('parseReleaseNotes strips bullets and blank lines', () => {
    assert.deepEqual(parseReleaseNotes('• One\r\n\n * Two \n-Three'), ['One', 'Two', 'Three']);
  });
});

describe('applyVersionUpdate', () => {
  const update = (body: unknown) => applyVersionUpdate(live, body);
  const error = (body: unknown) => { const r = update(body); return r.ok ? null : r.error; };

  it('accepts a release with new notes and leaves the other platform alone', () => {
    const r = update({ android: { latest: '1.5.0', releaseNotes: 'Dark mode\nFixed crash on launch' } });
    assert.ok(r.ok);
    if (r.ok) { assert.equal(r.settings.android.latest, '1.5.0'); assert.deepEqual(r.settings.ios, live.ios); }
  });
  it('refuses a new latest without notes, or with last version\'s notes', () => {
    assert.match(error({ android: { latest: '1.5.0' } }) ?? '', /write what changed in version 1\.5\.0/);
    assert.match(error({ android: { latest: '1.5.0', releaseNotes: '  ' } }) ?? '', /write what changed/);
  });
  it('refuses bad versions, min above latest, and non-https links', () => {
    assert.match(error({ android: { min: '1.2' } }) ?? '', /must look like 1\.2\.0/);
    assert.match(error({ android: { min: '1.5.0' } }) ?? '', /cannot be higher/);
    assert.match(error({ ios: { storeUrl: 'http://apps.apple.com/x' } }) ?? '', /https/);
  });
  it('refuses a minimum version on a platform with no store link', () => {
    assert.match(error({ ios: { min: '1.0.0' } }) ?? '', /add the store link/);
    assert.ok(update({ ios: { min: '1.0.0', storeUrl: 'https://apps.apple.com/app/id1' } }).ok);
  });
  it('refuses overlong notes and ignores unknown input', () => {
    assert.match(error({ android: { releaseNotes: 'x'.repeat(1001) } }) ?? '', /1000 characters/);
    assert.ok(update({ windows: { min: '9.9.9' } }).ok);
    assert.ok(applyVersionUpdate(DEFAULT_VERSION_SETTINGS, null).ok);
  });
});
