// Synthetic POC-run folders for the brief tests, built from the repository's own fixtures (never from a real run:
// those carry third-party site content and stay a local-only corpus).
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { REPO_ROOT } from '../../src/packs/loader.ts';

export const DEMO = path.join(REPO_ROOT, 'fixtures', 'demo-3page');
export const AMC = path.join(REPO_ROOT, 'fixtures', 'amc-02');

export async function tempDir(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-brief-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export const NOTHING_DETECTED = {
  schemaVersion: 1,
  decidedAt: '2026-10-20T09:00:00.0000000Z',
  secondChannel: { candidates: [], decidedBy: 'nothing-detected', decision: 'none' },
  languages: { requested: [], decision: 'none-detected', detected: [], unrequested: [] },
};

/** A minimal CONTENT-MODEL.json that satisfies schemas/content-model.v1.schema.json. */
export const MINIMAL_MODEL = {
  schemaVersion: 1,
  kind: 'proposed-content-model',
  knowledge: { skill: 'synthetic', version: '0', officialSources: [] },
  requirements: { businessGoals: [], audiences: [], journeys: [], approach: 'test', channels: [], languages: [], assumptions: [], exclusions: [] },
  reusableFieldSchemas: [],
  taxonomies: [],
  contentTypes: [{ codeName: 'Northwind.Page' }],
  relationships: [],
  pageBuilder: { templates: [], sections: [], widgets: [] },
  rationale: [],
  evidence: [],
};

export interface RunOptions {
  /** inputs/SCOPE-DECISIONS.json; null leaves it out (a run made before decisions were recorded). */
  scope?: object | null;
  ownerNotes?: string;
  /** Pad stage 02's acceptance list to the POC preflight's minimum of 10. */
  padAcceptance?: boolean;
  model?: object;
  /** Copy amc-02's DESIGN-TOKENS.json into the stage (demo-3page has none). */
  tokens?: boolean;
  /** A second, disabled stage folder (03-localization). */
  disabledStage?: boolean;
  agentResources?: boolean;
}

/** runs/<id>/ shaped like a POC ingest run, with fixtures/demo-3page as its stage 02. */
export async function makeDemoRun(root: string, options: RunOptions = {}): Promise<string> {
  const run = path.join(root, 'run');
  const stage = path.join(run, 'stages', '02-brochure_site');
  await mkdir(stage, { recursive: true });
  await cp(DEMO, stage, { recursive: true });
  if (options.padAcceptance) {
    const file = path.join(stage, 'stage-spec.json');
    const spec = JSON.parse(await readFile(file, 'utf8'));
    for (let n = 7; n <= 10; n++) {
      spec.acceptance.push({ id: `A-02-${String(n).padStart(2, '0')}`, text: `Check ${n}: /about and /contact both answer 200 with a unique title.`, gate: 'smoke', severity: 'minor' });
    }
    await writeFile(file, `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  }
  if (options.tokens) {
    await cp(path.join(AMC, 'html_design', 'DESIGN-TOKENS.json'), path.join(stage, 'build_resources', 'html_design', 'DESIGN-TOKENS.json'));
  }
  if (options.disabledStage) {
    const disabled = path.join(run, 'stages', '03-localization');
    await mkdir(path.join(disabled, 'build_resources'), { recursive: true });
    const spec = JSON.parse(await readFile(path.join(stage, 'stage-spec.json'), 'utf8'));
    Object.assign(spec, { stageId: '03-localization', stageNumber: '03', enabled: false, disabledReason: 'no extra language was confirmed' });
    spec.acceptance = spec.acceptance.map((a: { id: string }) => ({ ...a, id: a.id.replace('A-02-', 'A-03-') }));
    await writeFile(path.join(disabled, 'stage-spec.json'), `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  }
  await mkdir(path.join(run, 'inputs'), { recursive: true });
  if (options.scope !== null) await writeFile(path.join(run, 'inputs', 'SCOPE-DECISIONS.json'), JSON.stringify(options.scope ?? NOTHING_DETECTED, null, 2), 'utf8');
  if (options.ownerNotes !== undefined) await writeFile(path.join(run, 'inputs', 'OWNER-NOTES.md'), options.ownerNotes, 'utf8');
  if (options.model) {
    await mkdir(path.join(run, 'content-model', 'artifacts'), { recursive: true });
    await writeFile(path.join(run, 'content-model', 'artifacts', 'CONTENT-MODEL.json'), JSON.stringify(options.model, null, 2), 'utf8');
  }
  if (options.agentResources) {
    await mkdir(path.join(run, 'agent-resources', 'design-conventions'), { recursive: true });
    await writeFile(path.join(run, 'agent-resources', 'design-conventions', 'SKILL.md'), '# Design conventions\n', 'utf8');
  }
  return run;
}

/** runs/<id>/ with fixtures/amc-02 as its stage 02 (amc-02 keeps its build resources at the folder root). */
export async function makeAmcRun(root: string): Promise<string> {
  const run = path.join(root, 'amc-run');
  const stage = path.join(run, 'stages', '02-brochure_site');
  await mkdir(path.join(stage, 'build_resources'), { recursive: true });
  await cp(path.join(AMC, 'stage-spec.json'), path.join(stage, 'stage-spec.json'));
  await cp(path.join(AMC, 'content_model'), path.join(stage, 'build_resources', 'content_model'), { recursive: true });
  await cp(path.join(AMC, 'html_design'), path.join(stage, 'build_resources', 'html_design'), { recursive: true });
  await mkdir(path.join(run, 'inputs'), { recursive: true });
  await writeFile(path.join(run, 'inputs', 'SCOPE-DECISIONS.json'), JSON.stringify(NOTHING_DETECTED), 'utf8');
  return run;
}

/** Runs fn with console output swallowed; returns what was printed. */
export async function quiet<T>(fn: () => Promise<T>): Promise<{ value: T; out: string; err: string }> {
  const original = { log: console.log, warn: console.warn, error: console.error };
  let out = '';
  let err = '';
  console.log = (...args: unknown[]) => { out += `${args.join(' ')}\n`; };
  console.warn = (...args: unknown[]) => { err += `${args.join(' ')}\n`; };
  console.error = (...args: unknown[]) => { err += `${args.join(' ')}\n`; };
  try {
    return { value: await fn(), out, err };
  } finally {
    Object.assign(console, original);
  }
}

export async function readJsonFile<T = any>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, 'utf8')) as T;
}

export async function writeJsonFile(file: string, data: unknown): Promise<void> {
  await writeFile(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}
