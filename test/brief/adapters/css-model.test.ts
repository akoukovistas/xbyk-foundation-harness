import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { checkModel } from '../../../src/brief/adapters/content-model.ts';
import { coloursIn, deriveTokens } from '../../../src/brief/adapters/css.ts';
import { parseContentModelMarkdown } from '../../../src/brief/adapters/model-markdown.ts';
import type { Prov } from '../../../src/brief/types.ts';
import { SALES_FIXTURE } from './helpers.ts';

const prov = (ref: string, confidence: Prov['confidence'], note?: string): Prov => ({ source: 's', ref, method: 'deterministic', confidence, ...(note ? { note } : {}) });

test('colour literals: hex, rgb(a), hsl and white/black become #rrggbb; translucent ones are left out', () => {
  assert.deepEqual(coloursIn('#abc #A1B2C3 #11223380 #112233ff rgb(255, 0, 0) rgba(0,0,0,0.5) rgb(0 128 0 / 100%) hsl(0, 100%, 50%) white transparent'),
    ['#aabbcc', '#a1b2c3', '#112233', '#ff0000', '#008000', '#ff0000', '#ffffff']);
});

test('tokens from the fixture stylesheet: fonts by role, @font-face, palette by frequency, container, breakpoints', async () => {
  const css = await readFile(path.join(SALES_FIXTURE, '.scratch', 'crawl', 'assets', 'site--a1b2c3d4e5f6.css'), 'utf8');
  const { tokens, confidence, warnings } = deriveTokens([{ label: 'site.css', text: css }, { label: 'inline', text: '.hero { background-color: #0a2540; }' }], prov, 7);
  const t = tokens as Record<string, any>;
  assert.equal(t.kind, 'design-tokens');
  assert.deepEqual(t.fontFamilies.map((f: any) => [f.family, f.role, f.hasFontFace]), [['Northwind Sans', 'body', true], ['Georgia', 'heading', false], ['fontello', 'icon', true]]);
  assert.equal(t.fontFamilies[0].stack, '"Northwind Sans", Arial, sans-serif');
  assert.equal(t.fontFamilies[0]._prov.confidence, 'high');
  assert.deepEqual(t.fontFaces.map((f: any) => [f.family, f.weight]), [['Northwind Sans', '400 700'], ['fontello', '400']]);
  assert.ok(t.palette.length >= 8, `palette has ${t.palette.length} colours`);
  assert.equal(t.palette[0].hex, '#ffffff');
  assert.equal(t.palette.find((p: any) => p.hex === '#0b5fff').cssVar, '--brand');
  assert.ok(!t.palette.some((p: any) => p.hex === '#000000'), 'rgba(0,0,0,.5) is not a palette colour');
  // .container 1200 (unconditioned, container-named, = --container) beats .wide-wrapper 1400 (min-width query only)
  assert.equal(t.layout.container.px, 1200);
  assert.deepEqual(t.layout.breakpoints, [{ kind: 'max', px: 768 }, { kind: 'min', px: 1440 }]);
  assert.deepEqual(t.typeScale.map((s: any) => [s.selector, s.px]), [['html', 16], ['h2', 32], ['h1', 48]]);
  assert.equal(confidence, 'medium');
  assert.deepEqual(warnings, []);
});

test('the font shorthand: a bare number is the weight, never the size (found on a real site)', () => {
  const { tokens } = deriveTokens([{ label: 'x', text: 'body { font: 400 16px/1.5 "Segoe UI", -apple-system, sans-serif } h1 { font: bold large Georgia, serif }' }], prov, 1);
  assert.deepEqual((tokens as any).fontFamilies.map((f: any) => [f.family, f.role, f.stack]), [['Segoe UI', 'body', '"Segoe UI", -apple-system, sans-serif'], ['Georgia', 'heading', 'Georgia, serif']]);
});

test('no stylesheet worth the name: low confidence and warnings, never invented values', () => {
  const { tokens, confidence, warnings } = deriveTokens([{ label: 'x', text: 'p { margin: 0 }' }], prov, 1);
  assert.equal(confidence, 'low');
  assert.deepEqual((tokens as any).palette, []);
  assert.equal((tokens as any).layout.container, undefined);
  assert.deepEqual(warnings, ['no font family is declared in the captured CSS', 'no container width found in the captured CSS']);
});

test('the fixture Markdown model maps faithfully onto the content-model schema and the validator rules', async () => {
  const text = await readFile(path.join(SALES_FIXTURE, '.scratch', 'content-model.md'), 'utf8');
  const parsed = parseContentModelMarkdown(text, 'content-model.md');
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(checkModel(parsed.model), { schema: [], rules: [] });
  assert.equal(parsed.namespace, 'Northwind');
  assert.equal(parsed.site, 'Northwind Studio');
  assert.deepEqual(parsed.inferred, ['Northwind.JournalPost.JournalPostTitle', 'Northwind.JournalPost.JournalPostDate', 'Northwind.JournalPost.JournalPostText', 'Northwind.NavigationItem.NavigationItemName', 'Northwind.NavigationItem.NavigationItemLink']);
  const model = parsed.model as Record<string, any>;
  const byName = (name: string) => model.contentTypes.find((t: any) => t.name === name);
  assert.deepEqual(model.contentTypes.map((t: any) => `${t.name}/${t.useFor}`), [
    'Northwind.Image/Reusable content', 'Northwind.Service/Reusable content', 'Northwind.Home/Pages', 'Northwind.ContentPage/Pages',
    'Northwind.ServicesSection/Pages', 'Northwind.ServicePage/Pages', 'Northwind.JournalPost/Pages', 'Northwind.NavigationItem/Pages',
  ]);
  assert.deepEqual(byName('Northwind.Service').fields.map((f: any) => [f.name, f.dataType, f.required]), [
    ['ServiceName', 'text', true], ['ServiceSummary', 'longtext', true], ['ServiceImage', 'contentitemreference', false], ['ServiceFormat', 'text', false],
  ]);
  assert.deepEqual(byName('Northwind.Service').fields[2].formComponentConfiguration, { allowedTypes: ['Northwind.Image'], minimumNumberOfSelectedItems: 0, maximumNumberOfSelectedItems: 1 });
  assert.deepEqual(byName('Northwind.Service').fields[3].options, ['On-site', 'Remote']);
  assert.equal(byName('Northwind.Service').contentFolder, '/Services');
  assert.deepEqual(byName('Northwind.ServicePage').fields[0].formComponentConfiguration, { minimumNumberOfSelectedItems: 0, allowedTypes: ['Northwind.Service'], maximumNumberOfSelectedItems: 1 });
  assert.deepEqual(byName('Northwind.ServicePage').reusableFieldSchemas, ['Northwind.Seo']);
  assert.deepEqual(byName('Northwind.ServicesSection').allowedChildren, ['Northwind.ServicePage']);
  assert.equal(model.reusableFieldSchemas[0].fields.length, 3);
  assert.deepEqual(model.taxonomies, [{ name: 'Northwind.Topic', terms: [{ title: 'Research', children: [] }, { title: 'Interface design', children: [] }, { title: 'Training', children: [] }], appliedTo: ['Northwind.Service'] }]);
  assert.deepEqual(model.pageBuilder.templates.map((t: any) => [t.name, t.contentTypes, t.editableAreas]), [['Northwind.HomeTemplate', ['Northwind.Home'], ['Main']], ['Northwind.ContentTemplate', ['Northwind.ContentPage'], ['Main']]]);
  assert.deepEqual(model.pageBuilder.widgets.map((w: any) => w.name), ['Northwind.HeroImageWidget', 'Northwind.ServicesWidget', 'Northwind.CTAButton']);
  assert.deepEqual(model.pageBuilder.sections.map((s: any) => s.name), ['Northwind.SingleColumnSection', 'Northwind.TwoColumnSection']);
  assert.equal(model.requirements.languages.primary, 'en-US');
  assert.deepEqual(model.requirements.assumptions, [{ statement: 'The journal has more posts than the one captured; one page type covers them.' }]);
  assert.ok(model.relationships.some((r: any) => r.from === 'Northwind.ServicePage.ServicePageService' && r.to === 'Northwind.Service' && r.cardinality === '0..1'));
});

test('what the Markdown does not say is a problem, not a guess', async () => {
  const text = await readFile(path.join(SALES_FIXTURE, '.scratch', 'content-model.md'), 'utf8');
  const broken = text
    .replace('Combined content selector (`Northwind.Image`, max 1) | no | Landscape', 'Combined content selector (`Northwind.Image`) | no | Landscape')
    .replace('| `ImageShortDescription` | Text |', '| `ImageShortDescription` | Geo point |')
    .replace('`JournalPostDate`, ', '`JournalPostDate`, `JournalPostMood`, ')
    .replace('## Assumptions', '## Integrations\n- CRM\n\n## Assumptions');
  const { problems } = parseContentModelMarkdown(broken, 'content-model.md');
  assert.deepEqual(problems, [
    'unknown section "## Integrations": not mapped',
    'Northwind.Image.ImageShortDescription: data type \'Geo point\' has no Xperience equivalent in the mapping',
    'Northwind.Service.ServiceImage: the selector states no maximum number of items (the P2 selector-limit repair decides it)',
    'Northwind.JournalPost.JournalPostMood: own field with no stated type, and its name does not tell',
  ]);
});
