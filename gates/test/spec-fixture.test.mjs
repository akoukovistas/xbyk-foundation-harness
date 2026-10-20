// The fixture spec is what every gate test reads, so it has to be a spec ingest could really emit.
// This checks it against the frozen schema's own constraints — read out of the schema file rather than
// restated here, so tightening the schema tightens this test.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { spec } from './helpers/fixture.mjs';

const SCHEMA = fileURLToPath(new URL('../../schemas/stage-spec.v1.schema.json', import.meta.url));

async function schema() {
  return JSON.parse(await readFile(SCHEMA, 'utf8'));
}

function def(s, name) {
  return s.$defs[name];
}

function matches(pattern, value) {
  return new RegExp(pattern).test(String(value));
}

test('the fixture spec has every property the schema requires', async () => {
  const s = await schema();
  const value = await spec();
  for (const key of s.required) {
    assert.ok(Object.hasOwn(value, key), `the fixture spec is missing the required property '${key}'`);
  }
  assert.equal(value.schemaVersion, s.properties.schemaVersion.const);
  assert.ok(matches(s.properties.stageId.pattern, value.stageId));
  assert.ok(s.properties.stageNumber.enum.includes(value.stageNumber));
  assert.ok(matches(s.properties.prefix.pattern, value.prefix));
});

test('every culture, channel and content type matches its pattern', async () => {
  const s = await schema();
  const value = await spec();
  const culture = def(s, 'culture').pattern;
  assert.ok(matches(culture, value.primaryLanguage));
  for (const language of value.languages) {
    assert.ok(matches(culture, language.culture), `bad culture '${language.culture}'`);
    assert.ok(def(s, 'language').enum === undefined);
    assert.ok(def(s, 'language').properties.source.enum.includes(language.source));
    if (language.mode) assert.ok(def(s, 'language').properties.mode.enum.includes(language.mode));
  }
  for (const channel of value.channels) {
    for (const key of def(s, 'channel').required) assert.ok(Object.hasOwn(channel, key), `channel is missing '${key}'`);
    assert.ok(matches(def(s, 'channel').properties.codeName.pattern, channel.codeName));
    assert.ok(def(s, 'channel').properties.portRole.enum.includes(channel.portRole));
    for (const language of channel.languages) assert.ok(matches(culture, language));
  }
  for (const type of value.contentTypes ?? []) {
    assert.ok(matches(def(s, 'contentType').properties.codeName.pattern, type.codeName), `bad content type '${type.codeName}'`);
    assert.ok(def(s, 'contentType').properties.kind.enum.includes(type.kind));
  }
});

test('every route matches the route definition', async () => {
  const s = await schema();
  const value = await spec();
  const route = def(s, 'route');
  const culture = def(s, 'culture').pattern;
  for (const entry of value.routes) {
    for (const key of route.required) assert.ok(Object.hasOwn(entry, key), `route '${entry.routeKey}' is missing '${key}'`);
    assert.ok(matches(route.properties.routeKey.pattern, entry.routeKey), `bad route key '${entry.routeKey}'`);
    assert.ok(route.properties.archetype.enum.includes(entry.archetype), `bad archetype '${entry.archetype}'`);
    assert.ok(Object.keys(entry.variants).length >= route.properties.variants.minProperties);
    for (const [code, variant] of Object.entries(entry.variants)) {
      assert.ok(matches(culture, code), `bad variant culture '${code}'`);
      for (const key of route.properties.variants.additionalProperties.required) {
        assert.ok(Object.hasOwn(variant, key), `variant ${entry.routeKey}/${code} is missing '${key}'`);
      }
      assert.ok(matches(route.properties.variants.additionalProperties.properties.path.pattern, variant.path));
    }
  }
});

test('every acceptance item names a gate the schema knows, with a valid id and severity', async () => {
  const s = await schema();
  const value = await spec();
  const acceptance = def(s, 'acceptance');
  const ids = new Set();
  for (const item of value.acceptance) {
    for (const key of acceptance.required) assert.ok(Object.hasOwn(item, key), `acceptance item is missing '${key}'`);
    assert.ok(matches(acceptance.properties.id.pattern, item.id), `bad acceptance id '${item.id}'`);
    assert.ok(acceptance.properties.gate.enum.includes(item.gate), `acceptance ${item.id} names gate '${item.gate}', which the schema's enum does not have`);
    assert.ok(acceptance.properties.severity.enum.includes(item.severity));
    assert.ok(item.text.length >= acceptance.properties.text.minLength);
    assert.ok(!ids.has(item.id), `acceptance id ${item.id} appears twice`);
    ids.add(item.id);
  }
});

test('designFiles stays within the cap the builder prompt can carry', async () => {
  const s = await schema();
  const value = await spec();
  assert.ok(value.designFiles.length <= s.properties.designFiles.maxItems);
  for (const entry of value.designFiles) {
    for (const key of s.properties.designFiles.items.required) assert.ok(Object.hasOwn(entry, key));
  }
});

test('the expected counts agree with the routes they are derived from', async () => {
  const value = await spec();
  for (const channel of value.channels) {
    const routes = value.routes.filter((route) => route.channel === channel.codeName);
    assert.equal(
      value.expected.pageItemsPerChannel[channel.codeName],
      routes.length,
      `expected.pageItemsPerChannel[${channel.codeName}] does not match the number of routes declared for it`,
    );
    assert.equal(value.expected.routesPerChannelLanguage[channel.codeName], routes.length);
  }
});
