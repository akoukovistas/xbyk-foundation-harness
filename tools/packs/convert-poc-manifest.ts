// One-off: writes the core feature packs and the dryrun profile from the POC manifests captured in
// parity/baseline/stages*.psd1.json. Re-run only to regenerate them from a new baseline; afterwards packs are edited
// directly and test/packs/poc-manifest.test.ts keeps proving they still match the baseline.
//
//   node tools/packs/convert-poc-manifest.ts
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { type PackPlan, type PocManifest, packsFromPoc, profileFromPoc } from '../../src/packs/poc-manifest.ts';
import { REPO_ROOT } from '../provenance.ts';

export const CORE_PACK_PLANS: PackPlan[] = [
  {
    id: 'kentico.core',
    title: 'Core gates',
    description: 'The gates every stage uses and the run budget cap.',
    stageIds: [],
    gateIds: [],
    requires: [],
  },
  {
    id: 'kentico.brochure-site',
    title: 'Brochure site',
    description: 'Stage 02: content model, code, content and composed pages of the primary channel, 1:1 with the design.',
    stageIds: ['02'],
    gateIds: [],
    requires: ['kentico.core'],
  },
  {
    id: 'kentico.localization',
    title: 'Localization',
    description: 'Stage 03: extra content languages, ported or translated. Runs only when the run has extra languages.',
    stageIds: ['03'],
    gateIds: [],
    requires: ['kentico.core', 'kentico.brochure-site'],
  },
  {
    id: 'kentico.multi-channel',
    title: 'Second channel',
    description: 'Stage 04: a second website channel that reuses the primary channel content.',
    stageIds: ['04'],
    gateIds: [],
    requires: ['kentico.core', 'kentico.brochure-site'],
  },
  {
    id: 'kentico.search-maps',
    title: 'Search and maps',
    description: 'Stage 05: Lucene search and OpenStreetMap locations.',
    stageIds: ['05'],
    gateIds: ['search'],
    requires: ['kentico.core', 'kentico.brochure-site'],
  },
  {
    id: 'kentico.admin-localization',
    title: 'Admin localization',
    description: 'Stage 06: administration UI localization (Tier A, and Tier B per admin language).',
    stageIds: ['06'],
    gateIds: [],
    requires: ['kentico.core', 'kentico.brochure-site'],
  },
  {
    id: 'kentico.forms',
    title: 'Forms',
    description: 'Stage 07: the site\'s data-entry forms as Form Builder forms, shown with the Form widget, placeholder notifications and an owner follow-up checklist. The spec disables it when no buildable form was found.',
    stageIds: ['07'],
    gateIds: ['forms'],
    requires: ['kentico.core', 'kentico.brochure-site'],
  },
];

async function readManifest(name: string): Promise<PocManifest> {
  return JSON.parse(await readFile(path.join(REPO_ROOT, 'parity', 'baseline', name), 'utf8')) as PocManifest;
}

function serialise(value: object, schema: string): string {
  return `${JSON.stringify({ $schema: schema, ...value }, null, 2)}\n`;
}

const full = await readManifest('stages.psd1.json');
const dryrun = await readManifest('stages.dryrun.psd1.json');

for (const pack of packsFromPoc(full, CORE_PACK_PLANS)) {
  const dir = path.join(REPO_ROOT, 'packs', pack.id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'pack.json'), serialise(pack, '../../schemas/pack.schema.json'), 'utf8');
  console.log(`wrote packs/${pack.id}/pack.json`);
}

const profile = profileFromPoc(
  'dryrun',
  'The $0 dry run with the Claude stub (POC scripts/stubs/stages.dryrun.psd1): stage 02 only, tiny budgets and timeouts, every gate a stub cannot satisfy reported as minor.',
  dryrun,
  full,
);
await mkdir(path.join(REPO_ROOT, 'packs', '_profiles'), { recursive: true });
await writeFile(path.join(REPO_ROOT, 'packs', '_profiles', 'dryrun.json'), serialise(profile, '../../schemas/profile.schema.json'), 'utf8');
console.log('wrote packs/_profiles/dryrun.json');
