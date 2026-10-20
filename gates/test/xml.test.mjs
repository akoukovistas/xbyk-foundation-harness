import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseXml, documentElement, childText, childrenNamed, reference, findAll, decodeEntities } from '../lib/xml.mjs';

test('parses a declaration, a BOM and nested elements', () => {
  const document = parseXml('﻿<?xml version="1.0" encoding="utf-8"?>\n<a><b>one</b><b>two</b></a>');
  const root = documentElement(document);
  assert.equal(root.name, 'a');
  assert.deepEqual(childrenNamed(root, 'b').map((node) => node.text), ['one', 'two']);
});

test('reads CDATA as text and trims the surrounding whitespace Xperience writes', () => {
  const root = documentElement(parseXml('<x>\n  <SEORouteKey>\n    <![CDATA[news/spring-launch]]>\n  </SEORouteKey>\n</x>'));
  assert.equal(childText(root, 'SEORouteKey'), 'news/spring-launch');
});

test('decodes the predefined entities and numeric references', () => {
  assert.equal(decodeEntities('a &amp; b &lt;c&gt; &#65; &#x42;'), 'a & b <c> A B');
  const root = documentElement(parseXml('<x><t>Caf&#233; &amp; co</t></x>'));
  assert.equal(childText(root, 't'), 'Café & co');
});

test('handles self-closing elements and attributes', () => {
  const root = documentElement(parseXml('<x><SEOCanonicalUrl /><field column="SEORouteKey" enabled="true" /></x>'));
  assert.equal(childText(root, 'SEOCanonicalUrl'), '');
  assert.equal(childrenNamed(root, 'field')[0].attrs.column, 'SEORouteKey');
  assert.equal(childrenNamed(root, 'field')[0].attrs.enabled, 'true');
});

test('skips comments without losing the elements around them', () => {
  const root = documentElement(parseXml('<x><a>1</a><!-- <a>2</a> --><a>3</a></x>'));
  assert.deepEqual(childrenNamed(root, 'a').map((node) => node.text), ['1', '3']);
});

test('reads an object reference, including its parent', () => {
  const root = documentElement(
    parseXml(`<cms.webpageitem>
      <WebPageItemWebsiteChannelID>
        <GUID>g-1</GUID>
        <ObjectType>cms.websitechannel</ObjectType>
        <Parent>
          <CodeName>AcmeWeb</CodeName>
          <GUID>g-0</GUID>
          <ObjectType>cms.channel</ObjectType>
        </Parent>
      </WebPageItemWebsiteChannelID>
    </cms.webpageitem>`),
  );
  const found = reference(root, 'WebPageItemWebsiteChannelID');
  assert.equal(found.guid, 'g-1');
  assert.equal(found.objectType, 'cms.websitechannel');
  assert.equal(found.parentCodeName, 'AcmeWeb');
});

test('a greater-than inside an attribute value does not end the tag', () => {
  const root = documentElement(parseXml('<x><field caption="a > b" column="c" /></x>'));
  assert.equal(childrenNamed(root, 'field')[0].attrs.column, 'c');
});

test('findAll reaches every depth', () => {
  const root = documentElement(parseXml('<a><b><c>1</c></b><c>2</c></a>'));
  assert.deepEqual(findAll(root, 'c').map((node) => node.text), ['1', '2']);
});
