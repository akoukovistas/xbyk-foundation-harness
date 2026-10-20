import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { formatFrontMatter, parseFrontMatter } from '../../src/brief/frontmatter.ts';
import { initBrief, slugOf } from '../../src/brief/init.ts';
import { BriefError, computeBriefHash, loadBrief, validateBriefDocument } from '../../src/brief/load.ts';
import { MINIMAL_MODEL, readJsonFile, tempDir, writeJsonFile } from './helpers.ts';

const PROV = { source: 'poc-run', method: 'deterministic', confidence: 'high' };

test('_prov is required on routes, archetypes and content front matter, and closed', () => {
  const route = { routeKey: 'home', pageKey: 'home', archetype: 'home', parentRouteKey: null, inSitemap: true, container: false, variants: { 'en-US': { path: '/', title: 'Home' } } };
  assert.deepEqual(validateBriefDocument('routes', { schemaVersion: 1, routes: [{ ...route, _prov: PROV }] }), []);
  assert.match(validateBriefDocument('routes', { schemaVersion: 1, routes: [route] }).join('\n'), /_prov/);
  assert.match(validateBriefDocument('routes', { schemaVersion: 1, routes: [{ ...route, _prov: { ...PROV, guess: true } }] }).join('\n'), /additional properties/);
  assert.match(validateBriefDocument('routes', { schemaVersion: 1, routes: [{ ...route, _prov: { ...PROV, method: 'magic' } }] }).join('\n'), /allowed values/);
  assert.match(validateBriefDocument('routes', { schemaVersion: 1, routes: [{ ...route, variants: { english: { path: '/', title: 'x' } }, _prov: PROV }] }).join('\n'), /property name/);
  assert.match(validateBriefDocument('archetypes', { schemaVersion: 1, archetypes: [{ id: 'home', status: 'drawn', _prov: PROV }] }).join('\n'), /allowed values/);
  assert.deepEqual(validateBriefDocument('content-front-matter', { pageKey: 'home', culture: 'en-US', _prov: PROV }), []);
  assert.match(validateBriefDocument('content-front-matter', { pageKey: 'Home Page', culture: 'en-US', _prov: PROV }).join('\n'), /pattern/);
});

test('feature sections are an open list: any pack id, any data object', () => {
  assert.deepEqual(validateBriefDocument('feature', { schemaVersion: 1, id: 'kentico.forms', data: { forms: [{ notificationEmails: ['a@b.c'] }] } }), []);
  assert.match(validateBriefDocument('feature', { schemaVersion: 1, id: 'Forms!', data: {} }).join('\n'), /pattern/);
});

test('sourceUrl is optional on the brief and must be an absolute URL when given', () => {
  const brief = { schemaVersion: 1, kind: 'foundation-brief', project: { brand: 'B', prefix: 'Acme', slug: 'b' }, sources: [], sections: {}, features: [] };
  assert.deepEqual(validateBriefDocument('brief', brief), []);
  assert.match(validateBriefDocument('brief', { ...brief, project: { ...brief.project, sourceUrl: 'not a url' } }).join('\n'), /format/);
});

test('the content model is validated with the POC schema', () => {
  assert.deepEqual(validateBriefDocument('content-model', MINIMAL_MODEL), []);
  assert.match(validateBriefDocument('content-model', { ...MINIMAL_MODEL, contentTypes: [] }).join('\n'), /fewer than 1/);
});

test('init scaffolds a schema-valid empty brief and refuses bad input', async (t) => {
  const root = await tempDir(t);
  const dir = path.join(root, 'b');
  await initBrief(dir, { brand: 'Café Ünïcode Ltd', prefix: 'Cafe', sourceUrl: 'https://cafe.example.org' });
  const loaded = await loadBrief(dir);
  assert.deepEqual(loaded.problems, []);
  assert.deepEqual(loaded.manifest.project, { brand: 'Café Ünïcode Ltd', prefix: 'Cafe', slug: 'cafe-unicode-ltd', sourceUrl: 'https://cafe.example.org', primaryLanguage: 'en-US' });
  assert.equal(loaded.scope!.contentRights.decision, 'unconfirmed');
  assert.match(await readFile(path.join(dir, 'scope', 'instructions.md'), 'utf8'), /## pack:<id>/);
  await assert.rejects(initBrief(dir, { brand: 'X', prefix: 'Xx' }), /not empty/);
  await assert.rejects(initBrief(path.join(root, 'c'), { brand: 'X', prefix: 'lower' }), /PascalCase/);
  await assert.rejects(initBrief(path.join(root, 'c'), { brand: ' ', prefix: 'Good' }), /--brand/);
  await assert.rejects(initBrief(path.join(root, 'c'), { brand: 'X', prefix: 'Good', sourceUrl: 'nope' }), /absolute URL/);
  assert.equal(slugOf('!!!'), 'site');
  await assert.rejects(loadBrief(path.join(root, 'none')), BriefError);
});

test('front matter round-trips, keeps the body byte for byte and reads hand-written values', () => {
  const body = '# Home\r\n\r\nCopy with "quotes": and a colon.\n';
  const text = formatFrontMatter({ pageKey: 'home', culture: 'en-US', title: 'Say "hi": now', _prov: PROV }) + body;
  const parsed = parseFrontMatter(text);
  assert.deepEqual(parsed.data, { pageKey: 'home', culture: 'en-US', title: 'Say "hi": now', _prov: PROV });
  assert.equal(parsed.body, body);
  const hand = parseFrontMatter('---\r\npageKey: about\r\ntitle: About us\r\nnavOrder: 2\r\n_prov:\r\n  source: human\r\n  method: human\r\n  confidence: high\r\n---\r\nBody\r\n');
  assert.deepEqual(hand.data, { pageKey: 'about', title: 'About us', navOrder: 2, _prov: { source: 'human', method: 'human', confidence: 'high' } });
  assert.equal(hand.body, 'Body\r\n');
  assert.equal(parseFrontMatter('no front matter').data, null);
  assert.match(parseFrontMatter('---\nkey: x\n').error!, /closing/);
});

test('the brief hash ignores the readiness block and readiness/, and sees every other edit', async (t) => {
  const root = await tempDir(t);
  const dir = path.join(root, 'b');
  await initBrief(dir, { brand: 'Acme', prefix: 'Acme' });
  const before = await computeBriefHash(dir);
  const manifest = await readJsonFile(path.join(dir, 'brief.json'));
  await writeJsonFile(path.join(dir, 'brief.json'), { ...manifest, readiness: { verdict: 'ready', briefHash: before } });
  await writeJsonFile(path.join(dir, 'readiness', 'READINESS.json'), { anything: true });
  assert.equal(await computeBriefHash(dir), before);
  await writeJsonFile(path.join(dir, 'compiled', 'stages.json'), {}); // compiled/ is output for a brief that is not precompiled
  assert.equal(await computeBriefHash(dir), before);
  await writeJsonFile(path.join(dir, 'readiness', 'CONFLICTS.json'), { schemaVersion: 1, conflicts: [] }); // an input
  const withConflicts = await computeBriefHash(dir);
  assert.notEqual(withConflicts, before);
  const scope = await readJsonFile(path.join(dir, 'scope', 'scope.json'));
  await writeJsonFile(path.join(dir, 'scope', 'scope.json'), { ...scope, placeholderPolicy: 'accept' });
  assert.notEqual(await computeBriefHash(dir), withConflicts);
});
