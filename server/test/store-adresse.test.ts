import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { App, server, setup } from './helpers.ts';

let s: Awaited<ReturnType<typeof server>>, admin: App;
const adresse = async () => (await admin.ok('GET', '/api/snapshot')).settings.storeUrl;
before(async () => { s = await server(); admin = await setup(s.base); });
after(() => s.clean());

test('Gespeicherte alte Store-Adresse wird ersetzt, eine eigene bleibt', async () => {
  assert.equal(await adresse(), 'https://nidohome.org/store/catalog.json');
  await admin.ok('PATCH', '/api/settings', { storeUrl: 'https://nidohome.io/store/catalog.json' });
  assert.equal(await adresse(), 'https://nidohome.org/store/catalog.json');
  await admin.ok('PATCH', '/api/settings', { storeUrl: 'https://store.example/katalog.json' });
  assert.equal(await adresse(), 'https://store.example/katalog.json');
});
