// Validates a stage-spec.json against its schema version: schemas/stage-spec.v1.schema.json (the POC contract, what
// every POC ingest run writes) or schemas/stage-spec.v2.schema.json (sourceUrl optional, stage ids open to feature
// packs). The POC validated with its own small validator (ingest/scripts/lib/schema.mjs); this uses Ajv 2020 like
// src/packs/loader.ts, with the same `uri` meaning the POC gave it (an absolute URL).
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';

import { REPO_ROOT } from '../packs/loader.ts';

export const STAGE_SPEC_SCHEMAS = {
  1: path.join(REPO_ROOT, 'schemas', 'stage-spec.v1.schema.json'),
  2: path.join(REPO_ROOT, 'schemas', 'stage-spec.v2.schema.json'),
} as const;

export type StageSpecVersion = keyof typeof STAGE_SPEC_SCHEMAS;

/** The parts of a stage spec the brief tooling reads. The schema is the full contract. */
export interface StageSpecVariant {
  path: string;
  title: string;
  slug?: string;
  designFile?: string;
  sourceUrl?: string;
  contentSource?: string;
  mode?: 'port' | 'translate';
}

export interface StageSpecRoute {
  routeKey: string;
  archetype: string;
  channel: string;
  pageType: string;
  template?: string;
  parentRouteKey?: string | null;
  navOrder?: number | null;
  inSitemap: boolean;
  container: boolean;
  variants: Record<string, StageSpecVariant>;
}

export interface StageSpec {
  schemaVersion: StageSpecVersion;
  stageId: string;
  stageNumber: string;
  enabled: boolean;
  disabledReason?: string;
  prefix: string;
  brand: string;
  sourceUrl?: string;
  primaryLanguage: string;
  languages: { culture: string; isPrimary: boolean; source: string; displayName?: string }[];
  channels: { codeName: string; displayName: string; portRole: string; primaryLanguage: string; languages: string[] }[];
  contentTypes?: { codeName: string; kind: string; archetype?: string }[];
  taxonomies?: { codeName: string }[];
  routes: StageSpecRoute[];
  designFiles: { archetype: string; file: string; locale?: string }[];
  contentModelDocs: string[];
  contentSource?: { dir?: string; pageCount?: number };
  locations?: Record<string, unknown>[];
  expected: { pageItemsPerChannel: Record<string, number>; routesPerChannelLanguage?: Record<string, number>; contentTypeCodeNames?: string[]; taxonomyCodeNames?: string[] };
  acceptance: { id: string; text: string; gate: string; severity: 'blocker' | 'minor'; check?: string }[];
  [key: string]: unknown;
}

let compiled: Map<StageSpecVersion, ValidateFunction> | undefined;

function validators(): Map<StageSpecVersion, ValidateFunction> {
  if (compiled) return compiled;
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  ajv.addFormat('uri', isAbsoluteUrl);
  compiled = new Map();
  for (const [version, file] of Object.entries(STAGE_SPEC_SCHEMAS)) {
    compiled.set(Number(version) as StageSpecVersion, ajv.compile(JSON.parse(readFileSync(file, 'utf8')) as object));
  }
  return compiled;
}

export function isAbsoluteUrl(value: string): boolean {
  try {
    return Boolean(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** Validates against the schema its schemaVersion names; an unknown version is one error. */
export function validateStageSpec(spec: unknown): { version: StageSpecVersion | null; errors: string[] } {
  const declared = (spec as { schemaVersion?: unknown } | null)?.schemaVersion;
  const validate = typeof declared === 'number' ? validators().get(declared as StageSpecVersion) : undefined;
  if (!validate) return { version: null, errors: [`/schemaVersion must be one of ${Object.keys(STAGE_SPEC_SCHEMAS).join(', ')}, got ${JSON.stringify(declared)}`] };
  const valid = validate(spec);
  return {
    version: declared as StageSpecVersion,
    errors: valid ? [] : (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message}`),
  };
}
