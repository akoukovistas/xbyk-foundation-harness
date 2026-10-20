// Ported from the POC's scripts/tests/workspace.Tests.ps1: Describe 'Expand-PromptTemplate', 'SiteAccess template' and
// 'Builder-facing shell commands', plus the PowerShell rendering details the port has to keep.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';

import { REPO_ROOT } from '../../src/packs/loader.ts';
import { expandPromptTemplate, expandPromptTemplateFile } from '../../src/template/expand.ts';
import { getSpecValue } from '../../src/template/spec-value.ts';
import { parseJson } from '../../src/core/json.ts';
import { northwindSpec } from '../spec/northwind-spec.ts';

describe('Expand-PromptTemplate', () => {
  const spec = northwindSpec();

  it('replaces a named placeholder', () => {
    assert.equal(expandPromptTemplate('Brand: {{BRAND}}', { values: { BRAND: 'Northwind Bikes' } }), 'Brand: Northwind Bikes');
  });

  it('renders an empty list in the spec as [] rather than as a hole', () => {
    // associationsite stage 06: tierB.languages is empty on a single-language site and the template refused to render.
    const withEmpty = { adminLocalization: { tierB: { enabled: false, languages: [] } } };
    assert.equal(expandPromptTemplate('Tier B for {{spec:adminLocalization.tierB.languages}}.', { spec: withEmpty }), 'Tier B for [].');
  });

  it('throws on a placeholder no value fills', () => {
    assert.throws(() => expandPromptTemplate('Hello {{MISSING}}', { values: {} }), /\{\{MISSING\}\}/);
  });

  it('reports every unreplaced placeholder at once', () => {
    assert.throws(() => expandPromptTemplate('{{ONE}} {{TWO}}', { values: {} }), /\{\{ONE\}\}.*\{\{TWO\}\}/);
  });

  it('leaves a documented placeholder syntax alone', () => {
    // The e2e table templates carry a literal {{spec:<path>}} in a comment.
    assert.equal(expandPromptTemplate('see {{spec:<path>}}', { values: {} }), 'see {{spec:<path>}}');
  });

  it('resolves a scalar spec path verbatim', () => {
    assert.equal(expandPromptTemplate('{{spec:primaryLanguage}}', { values: {}, spec }), 'en-US');
  });

  it('resolves an indexed spec path', () => {
    assert.equal(expandPromptTemplate('{{spec:channels.0.codeName}}', { values: {}, spec }), 'NorthwindWeb');
  });

  it('renders a one-element spec collection as a JSON array', () => {
    const rendered = expandPromptTemplate('{{spec:routes}}', { values: {}, spec });
    assert.ok(rendered.trimStart().startsWith('['));
    assert.equal((JSON.parse(rendered) as unknown[]).length, 1);
  });

  it('throws when a spec path does not resolve', () => {
    assert.throws(() => expandPromptTemplate('{{spec:secondChannel.codeName}}', { values: {}, spec }), /secondChannel\.codeName/);
  });

  // Port-specific: the PowerShell details behind the golden prompts.
  it('names the template in the error, sorted and without duplicates, ignoring lowercase braces', () => {
    assert.throws(() => expandPromptTemplate('{{b}} {{ZED}} {{A_1}} {{ZED}}', { source: 'x.md.tmpl' }), {
      message: 'Unreplaced placeholders in x.md.tmpl: {{A_1}}, {{ZED}}',
    });
  });

  it('warns instead of throwing when unresolved placeholders are allowed', () => {
    const warnings: string[] = [];
    const out = expandPromptTemplate('{{MISSING}}', { allowUnresolved: true, onWarning: (m) => warnings.push(m) });
    assert.equal(out, '{{MISSING}}');
    assert.deepEqual(warnings, ['Unreplaced placeholders in <inline template>: {{MISSING}}']);
  });

  it('renders values as PowerShell strings: booleans as True/False, lists joined with commas, null as nothing', () => {
    const out = expandPromptTemplate('{{A}}|{{B}}|{{C}}|{{D}}|{{spec:flag}}', { values: { A: true, B: ['x', 2, false], C: null, D: 1.5 }, spec: { flag: false } });
    assert.equal(out, 'True|x, 2, False||1.5|False');
  });

  it('replaces spec placeholders before named ones, and named ones in map order', () => {
    const out = expandPromptTemplate('{{spec:brand}} {{FIRST}}', { values: new Map<string, unknown>([['FIRST', '{{SECOND}}'], ['SECOND', 'two'], ['BRAND', 'b']]), spec: { brand: '{{BRAND}}' } });
    assert.equal(out, 'b two');
  });

  it('renders spec objects as PowerShell ConvertTo-Json does', () => {
    const spec2 = parseJson('{"o":{"ratio":1.0,"lat":52.95623,"tiny":1e-5,"big":1e17,"text":"a\\u2028b"}}', { preserveNumbers: true });
    assert.equal(getSpecValue(spec2, 'o', { eol: '\n' }), '{\n  "ratio": 1.0,\n  "lat": 52.95623,\n  "tiny": 1E-05,\n  "big": 1E+17,\n  "text": "a\\u2028b"\n}');
    assert.equal(getSpecValue(spec2, 'o.ratio'), '1');
    assert.equal(getSpecValue({ list: [1, 2] }, 'list.Count'), '2');
    assert.equal(getSpecValue({ Brand: 'x' }, 'brand'), null);
  });

  it('reads a template file and drops its BOM', async () => {
    const out = await expandPromptTemplateFile(path.join(REPO_ROOT, 'agent-resources', 'project', 'SiteAccess.cs.template'), { values: { PROJECT_NAME: 'Demo' } });
    assert.ok(!out.startsWith('﻿'));
  });
});

describe('SiteAccess template', () => {
  it('renders with the project name and is registered in Program.cs', async () => {
    const projectTemplates = path.join(REPO_ROOT, 'agent-resources', 'project');
    const siteAccess = await expandPromptTemplateFile(path.join(projectTemplates, 'SiteAccess.cs.template'), { values: { PROJECT_NAME: 'Demo' } });
    assert.match(siteAccess, /namespace Demo\.Web\.Hosting;/);
    assert.doesNotMatch(siteAccess, /\{\{/);
    const program = await readFile(path.join(projectTemplates, 'Program.cs.template'), 'utf8');
    assert.match(program, /using \{\{PROJECT_NAME\}\}\.Web\.Hosting;/);
    assert.ok(program.indexOf('app.UseSiteAccess();') < program.indexOf('app.UseStaticFiles();'));
  });
});

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full)));
    else out.push(full);
  }
  return out;
}

describe('Builder-facing shell commands', () => {
  it('never redirect with *>, which Bash expands into file-name arguments', async () => {
    // The POC also scans Invoke-StagePipeline.ps1 and Invoke-StageBuilder.ps1; their builder-facing text is not ported
    // yet, so this covers the templates: agent-resources (*.template, *.part) and every pack's *.tmpl.
    const files = [
      ...(await listFiles(path.join(REPO_ROOT, 'agent-resources'))).filter((f) => /\.(template|part)$/.test(f)),
      ...(await listFiles(path.join(REPO_ROOT, 'packs'))).filter((f) => f.endsWith('.tmpl')),
    ];
    assert.ok(files.length > 0);
    const offenders: string[] = [];
    for (const file of files) {
      (await readFile(file, 'utf8')).split(/\r?\n/).forEach((line, index) => {
        if (/pwsh -File [^`]*\*>/i.test(line)) offenders.push(`${path.relative(REPO_ROOT, file)}:${index + 1}`);
      });
    }
    assert.deepEqual(offenders, []);
  });
});
