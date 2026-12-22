import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { formatDate, formatTime } from '@nido/shared/format';
import { App, server, setup } from './helpers.ts';

let s: Awaited<ReturnType<typeof server>>, admin: App;
before(async () => { s = await server(); admin = await setup(s.base); });
after(() => s.clean());

const d = new Date(2026, 11, 2, 14, 5, 9), night = new Date(2026, 11, 2, 0, 7), noon = new Date(2026, 11, 2, 12, 0);
const plain = (x: string) => x.replace(/\s/g, ' ');

test('Uhrzeit: 24 oder 12 Stunden, sonst passend zur Sprache', () => {
  assert.equal(formatTime(d, 'de-DE', ''), '14:05'); assert.equal(plain(formatTime(d, 'en-US', '')), '2:05 PM');
  assert.equal(formatTime(d, 'en-US', '24'), '14:05'); assert.equal(plain(formatTime(d, 'de-DE', '12')), '2:05 PM');
  assert.equal(formatTime(night, 'en-US', '24'), '00:07', 'Mitternacht ist 00, nicht 24'); assert.equal(plain(formatTime(night, 'de-DE', '12')), '12:07 AM');
  assert.equal(plain(formatTime(noon, 'de-DE', '12')), '12:00 PM'); assert.equal(formatTime(d, 'de-DE', '24', true), '14:05:09');
});

test('Datum: ohne Wahl ausgeschrieben, mit Wahl in Zahlen', () => {
  assert.equal(formatDate(d, 'de-DE', '', 'long'), 'Mittwoch, 2. Dezember'); assert.equal(formatDate(d, 'de-DE', ''), '02.12.2026');
  assert.equal(formatDate(d, 'de-DE', 'punkt'), '02.12.2026'); assert.equal(formatDate(d, 'de-DE', 'strich'), '02/12/2026');
  assert.equal(formatDate(d, 'de-DE', 'us'), '12/02/2026'); assert.equal(formatDate(d, 'en-US', 'iso', 'long'), 'Wednesday, 2026-12-02');
});

test('Format des Zuhauses: Admin stellt es ein, alle bekommen es, Unsinn wird abgelehnt', async () => {
  await admin.ok('POST', '/api/users', { name: 'Ben', role: 'member', password: 'ben-passwort' });
  const ben = await new App(s.base).login('Ben', 'ben-passwort');
  let v = (await ben.ok('GET', '/api/snapshot')).settings; assert.equal(v.clock, ''); assert.equal(v.dateStyle, '');
  await admin.ok('PATCH', '/api/settings', { clock: '12', dateStyle: 'iso' });
  v = (await ben.ok('GET', '/api/snapshot')).settings; assert.equal(v.clock, '12'); assert.equal(v.dateStyle, 'iso');
  assert.equal((await ben.req('PATCH', '/api/settings', { clock: '24' })).status, 403);
  for (const x of [{ clock: '13' }, { clock: 24 }, { dateStyle: 'dmy' }, { dateStyle: null }]) assert.equal((await admin.req('PATCH', '/api/settings', x)).status, 400);
  await admin.ok('PATCH', '/api/settings', { clock: '', dateStyle: '' });
});
