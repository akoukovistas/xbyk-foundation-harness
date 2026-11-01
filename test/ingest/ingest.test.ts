// The ingest of an existing project (src/ingest/): the C# reading, platform detection, the KX13 code adapter on the
// synthetic fixtures/kx13-mini solution, the ingest gates and kfb ingest.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { main } from '../../src/cli/main.ts';
import { assemblyAttributes, classesIn, splitArguments, stringLiteral, stripComments } from '../../src/ingest/csharp.ts';
import { inventoryRefs, runIngestGates, type SourceMapping } from '../../src/ingest/gates.ts';
import { configKeys } from '../../src/ingest/platforms/kentico/code.ts';
import { readSourceCode } from '../../src/ingest/read-source.ts';
import { REPO_ROOT } from '../../src/packs/loader.ts';
import { quiet } from '../brief/helpers.ts';

const MINI = path.join(REPO_ROOT, 'fixtures', 'kx13-mini');

describe('reading C#', () => {
  it('blanks comments but keeps strings that look like them', () => {
    const text = stripComments('var a = "// not a comment"; // gone\n/* gone\n too */ var b = @"x""/*y";');
    assert.match(text, /"\/\/ not a comment"/);
    assert.equal(text.includes('gone'), false);
    assert.match(text, /@"x""\/\*y"/);
    assert.equal(text.split('\n').length, 3);
  });

  it('splits arguments at top-level commas only, and reads string literals', () => {
    assert.deepEqual(splitArguments('A.ID, typeof(Dictionary<string, int>), "a, b", Order = 1'), ['A.ID', 'typeof(Dictionary<string, int>)', '"a, b"', 'Order = 1']);
    assert.equal(stringLiteral('"say \\"hi\\""'), 'say "hi"');
    assert.equal(stringLiteral('@"C:\\path ""q"""'), 'C:\\path "q"');
    assert.equal(stringLiteral('Foo.BAR'), null);
  });

  it('reads multi-line assembly attributes, positional and named arguments, and skips commented ones', () => {
    const text = '// [assembly: RegisterWidget("x")]\n[assembly: RegisterWidget(W.ID,\n  typeof(W),\n  "Name", IconClass = "i")]\n[assembly: A(1), B(2)]';
    const found = assemblyAttributes(text);
    assert.deepEqual(found.map((a) => a.name), ['RegisterWidget', 'A', 'B']);
    assert.deepEqual(found[0].positional, ['W.ID', 'typeof(W)', '"Name"']);
    assert.deepEqual(found[0].named, { IconClass: '"i"' });
  });

  it('reads classes with their constants, bases and attributed auto-properties', () => {
    const [cls] = classesIn('namespace N { public class P : Base, IWidgetProperties { public const string ID = "n.p";\n [EditingComponent(X.IDENTIFIER, Label = "L", Order = 2)]\n public string Title { get; set; } = "t";\n public int Count { get; private set; } } }', 'p.cs');
    assert.equal(cls.name, 'P');
    assert.equal(cls.namespace, 'N');
    assert.deepEqual(cls.bases, ['Base', 'IWidgetProperties']);
    assert.deepEqual(cls.constants, { ID: 'n.p' });
    assert.deepEqual(cls.properties.map((p) => [p.name, p.type, p.initializer ?? null, p.attributes.map((a) => a.name)]), [['Title', 'string', '"t"', ['EditingComponent']], ['Count', 'int', null, []]]);
  });
});

describe('the KX13 code adapter (fixtures/kx13-mini)', async () => {
  const inventory = await readSourceCode({ root: MINI });

  it('recognises KX13 at the highest version any project references', () => {
    assert.equal(inventory.source.platform, 'kx13');
    assert.equal(inventory.source.version, '13.0.204');
    assert.deepEqual(inventory.coverage, { code: true, database: false });
  });

  it('reads widgets with their properties (inherited ones too), defaults and views; never a commented or shipped registration', () => {
    assert.deepEqual(inventory.components.map((c) => `${c.kind}:${c.identifier}`), ['page-template:Acme.ArticleTemplate', 'section:Acme.Sections.TwoColumns', 'widget:Acme.Widgets.Hero']);
    const hero = inventory.components.find((c) => c.identifier === 'Acme.Widgets.Hero')!;
    assert.equal(hero.name, 'Hero banner');
    assert.equal(hero.description, 'A full-width banner, "with" a heading');
    assert.equal(hero.implementation, 'HeroViewComponent');
    assert.deepEqual(hero.views, ['Acme.Web/Views/Shared/Components/Hero/Default.cshtml']);
    assert.deepEqual(hero.properties.map((p) => [p.name, p.editor, p.label, p.order, p.defaultValue]), [
      ['SpacingTop', 'DropDownComponent.IDENTIFIER', 'Top spacing', 90, '"none"'],
      ['Heading', 'TextInputComponent.IDENTIFIER', 'Heading', 0, null],
      ['Internal', null, null, null, null],
      ['Image', 'MediaFilesSelector.IDENTIFIER', 'Image', 1, 'new List<MediaFilesSelectorItem>()'],
    ]);
    assert.deepEqual(hero.properties[0].settings, { DataSource: 'none\r\nsmall\r\nlarge' });
    assert.deepEqual(inventory.components.find((c) => c.kind === 'section')!.views, ['Acme.Web/Views/Shared/Sections/_TwoColumns.cshtml']);
    assert.deepEqual(inventory.components.find((c) => c.kind === 'page-template')!.views, ['Acme.Web/Views/Article/Index.cshtml']);
  });

  it('reads page routes, attribute routes, generated types, tasks, modules and the shipped-folder finding', () => {
    const pageRoute = inventory.routes.find((r) => r.kind === 'page-route')!;
    assert.deepEqual([pageRoute.contentType, pageRoute.controller, pageRoute.action], ['Acme.Article', 'ArticleController', 'Index']);
    assert.ok(inventory.routes.some((r) => r.kind === 'attribute-route' && r.pattern === 'api/articles/{id}'));
    assert.deepEqual(inventory.contentTypes.map((t) => [t.codeName, t.kind, t.renderedBy]), [['Acme.Article', 'page', ['ArticleController.Index']], ['acme.pricelist', 'module-class', []]]);
    assert.deepEqual(inventory.tasks.map((t) => `${t.kind}:${t.name}`).sort(), ['event-handler:PricingImportTask: DocumentEvents.Insert.After', 'module:AcmeModule', 'scheduled-task:PricingImportTask']);
    assert.deepEqual(inventory.modules.map((m) => [m.codeName, m.custom, m.code]), [['Acme.Pricing', true, ['Acme.Web/PricingImportTask.cs', 'CMS/CustomModules/AcmePricingUi.cs']]]);
    assert.match(inventory.findings[0].message, /1 file\(s\) in the admin folders Kentico ships/);
  });

  it('reads projects, configuration key names only, integrations and the frontend', () => {
    assert.deepEqual(inventory.projects.map((p) => [p.name, p.role, p.targetFrameworks]), [['Acme.Models', 'library', ['netstandard2.0']], ['Acme.Web', 'web', ['net8.0']], ['CMSApp', 'admin', ['net48']]]);
    const config = inventory.config.find((c) => c.file === 'Acme.Web/appsettings.json')!;
    assert.deepEqual(config.secretKeys, ['ConnectionStrings:CMSConnectionString', 'Cloudinary:ApiSecret']);
    assert.equal(JSON.stringify(inventory).includes('not-a-real-secret'), false);
    assert.deepEqual(inventory.integrations.map((i) => [i.name, i.category]), [['Cloudinary', 'dam']]);
    assert.deepEqual(inventory.frontend.map((f) => [f.root, f.frameworks, f.styleRoots]), [['Acme.Web/webassets', ['react', 'sass', 'webpack'], ['Acme.Web/webassets/sass']]]);
  });

  it('reads key names from XML configuration too', () => {
    const entry = configKeys('web.config', '<configuration><appSettings><add key="CMSTrialKey" value="x"/><add key="Theme" value="y"/></appSettings><connectionStrings><add name="CMSConnectionString" connectionString="z"/></connectionStrings></configuration>');
    assert.deepEqual(entry, { file: 'web.config', keys: ['appSettings:CMSTrialKey', 'appSettings:Theme', 'connectionStrings:CMSConnectionString'], secretKeys: ['connectionStrings:CMSConnectionString'] });
  });

  it('gates: the database is required, every entry needs a decision, and only the owner drops or defers', () => {
    const refs = inventoryRefs(inventory);
    assert.deepEqual(refs, ['content-type:Acme.Article', 'content-type:acme.pricelist', 'page-template:Acme.ArticleTemplate', 'section:Acme.Sections.TwoColumns', 'widget:Acme.Widgets.Hero', 'module:Acme.Pricing', 'scheduled-task:PricingImportTask', 'integration:Cloudinary']);
    const empty = runIngestGates(inventory, null);
    assert.equal(empty.passed, false);
    assert.deepEqual([...new Set(empty.findings.map((f) => f.id))], ['I-03', 'M-01']);
    assert.equal(empty.findings.filter((f) => f.id === 'M-01').length, refs.length);

    const mapping: SourceMapping = {
      schemaVersion: 1,
      kind: 'source-mapping',
      decisions: [
        ...refs.slice(0, 6).map((ref) => ({ ref, decision: 'map' as const, target: 'foundation', by: 'agent' as const })),
        { ref: 'scheduled-task:PricingImportTask', decision: 'drop', reason: 'the price list is maintained by hand', by: 'agent' },
        { ref: 'integration:Cloudinary', decision: 'defer', by: 'owner' },
        { ref: 'widget:Acme.Widgets.Gone', decision: 'map', target: 'x', by: 'agent' },
      ],
    };
    const decided = runIngestGates({ ...inventory, coverage: { code: true, database: true } }, mapping);
    assert.deepEqual(decided.findings.map((f) => `${f.id} ${f.ref}`), [
      'I-08 content-type:Acme.Article',
      'M-05 scheduled-task:PricingImportTask',
      'M-04 integration:Cloudinary',
      'M-06 widget:Acme.Widgets.Gone',
    ]);
    assert.deepEqual(decided.counts, { blockers: 2, minors: 2, refs: 8, decided: 8 });
  });
});

describe('kfb ingest', () => {
  it('writes the inventory and the checks, refuses to write into the source, and states its exit code', async (t) => {
    const out = await mkdtemp(path.join(tmpdir(), 'kfb-ingest-'));
    t.after(() => rm(out, { recursive: true, force: true }));
    const { value, out: stdout } = await quiet(() => main(['ingest', '--source', MINI, '--out', out, '--json']));
    const result = JSON.parse(stdout);
    assert.equal(value, 1);
    assert.deepEqual([result.kind, result.exitCode, result.platform, result.counts.refs], ['kfb-ingest', 1, 'kx13', 8]);
    assert.equal(JSON.parse(await readFile(path.join(out, 'inventory', 'source-inventory.json'), 'utf8')).kind, 'source-inventory');
    assert.match(await readFile(path.join(out, 'INGEST-CHECKS.md'), 'utf8'), /## M-01 Every entry of the source is mapped, dropped or deferred \(8, blocker\)/);

    const refused = await quiet(() => main(['ingest', '--source', MINI, '--out', path.join(MINI, 'out'), '--json']));
    assert.equal(refused.value, 2);
    assert.match(JSON.parse(refused.out).error, /outside the source project/);
  });
});
