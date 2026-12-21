import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Words, pickLang } from '@nido/shared/i18n';
import { App, server, setup } from './helpers.ts';

let s: Awaited<ReturnType<typeof server>>, admin: App;
before(async () => { s = await server(); admin = await setup(s.base); });
after(() => s.clean());

test('Übersetzen: Schlüssel ist der deutsche Text, Platzhalter auch in fertigen Meldungen', () => {
  const en = new Words('en', { 'Gerät entfernen': 'Remove device', '{0} Geräte': '{0} devices', 'Die Platte in {0} von {1} ist {2} °C warm.': 'The drive in {0} of {1} is {2} °C warm.', 'Schacht {0}': 'Bay {0}', 'In „{0}“ fehlen plötzlich {1} Fotos.': '{1} photos are suddenly missing in “{0}”.' });
  assert.equal(en.t('Gerät entfernen'), 'Remove device');
  assert.equal(en.t('{0} Geräte', 3), '3 devices');
  assert.equal(en.t('Gibt es nicht'), 'Gibt es nicht', 'Fehlt die Übersetzung, bleibt Deutsch');
  assert.equal(en.tr('Die Platte in Schacht 2 von NAS ist 61 °C warm.'), 'The drive in Bay 2 of NAS is 61 °C warm.', 'Eingesetzte Werte werden mit übersetzt');
  assert.equal(en.tr('In „Fotos“ fehlen plötzlich 12 Fotos.'), '12 photos are suddenly missing in “Fotos”.', 'Reihenfolge der Platzhalter darf sich ändern');
  assert.equal(new Words('de', { a: 'b' }).t('a'), 'a');
  assert.equal(pickLang('fr-FR', 'en-GB'), 'en'); assert.equal(pickLang(undefined, ''), 'de');
});

test('Server: Fehler in der Sprache der Anfrage, Sprache des Zuhauses, Texte für die Apps', async () => {
  const r = await fetch(`${s.base}/api/snapshot`, { headers: { 'X-Nido': '1', 'X-Nido-Lang': 'en' } });
  assert.equal(r.status, 401); assert.equal(((await r.json()) as any).error, 'Please sign in');
  const de = await fetch(`${s.base}/api/snapshot`, { headers: { 'X-Nido': '1', 'Accept-Language': 'de-AT,de;q=0.9' } });
  assert.equal(((await de.json()) as any).error, 'Bitte anmelden');
  const dict = await new App(s.base).ok('GET', '/api/i18n/en');
  assert.equal(dict['Bitte anmelden'], 'Please sign in');
  assert.equal(dict['Philips Hue'] ?? 'Philips Hue', 'Philips Hue');
  assert.equal((await fetch(`${s.base}/api/i18n/xx`)).status, 404);
  assert.equal((await admin.req('PATCH', '/api/settings', { language: 'xx' })).status, 400);
  await admin.ok('PATCH', '/api/settings', { language: 'en' });
  assert.equal((await new App(s.base).ok('GET', '/api/info')).lang, 'en');
  // Ohne Wunsch der Anfrage gilt die Sprache des Zuhauses
  const home = await fetch(`${s.base}/api/snapshot`, { headers: { 'X-Nido': '1' } });
  assert.equal(((await home.json()) as any).error, 'Please sign in');
});
