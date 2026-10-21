// kfb prepare --source content-model:<file.json>: a content model the partner already has, in the POC / sales
// content-model JSON shape (schemas/content-model.v1.schema.json, the P2 output). A model that matches the schema is
// copied to content-model/model.json as it is (high confidence: someone chose to supply it); the ported validator
// rules (readiness/model-rules.ts) are checked here and again by readiness R-01, so a model with rule findings is
// still copied and readiness says what to repair. A JSON file of any other shape is not guessed at: it is kept as
// source evidence and readiness asks for the model step (kfb model) with it as input.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { BriefError, hashFile, isFile, validateBriefDocument } from '../load.ts';
import { validateModelRules } from '../readiness/model-rules.ts';
import { emptyContribution, makeProv, type Contribution } from './common.ts';

export interface ModelCheck {
  schema: string[];
  rules: string[];
}

/** Schema problems and validator-rule findings of a model, as readable lines. */
export function checkModel(model: unknown): ModelCheck {
  return {
    schema: validateBriefDocument('content-model', model),
    rules: validateModelRules(model).map((f) => `${f.ruleId} at ${f.path}: ${f.message}`),
  };
}

export async function contentModelContribution(location: string, sourceId: string): Promise<Contribution> {
  const file = path.resolve(location);
  if (!isFile(file)) throw new BriefError(`content model file not found: ${file}`);
  const c = emptyContribution('content-model', file);
  const name = path.basename(file);
  c.sourceFiles[name] = await hashFile(file);
  let data: unknown;
  try {
    data = JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, ''));
  } catch (error) {
    throw new BriefError(`${file} is not readable JSON: ${(error as Error).message}`);
  }
  const evidence = `sources/${sourceId}/${name}`;
  const check = checkModel(data);
  if (check.schema.length > 0) {
    // Not the content-model shape: keep it as evidence, never guess a mapping.
    c.files.push({ from: file, to: evidence });
    c.followUps.push({
      step: 'model',
      reason: `${name} is not a content model in the supported shape (schemas/content-model.v1.schema.json: ${check.schema.slice(0, 3).join('; ')}${check.schema.length > 3 ? '; ...' : ''}); run the model step with it as evidence`,
      refs: [evidence],
    });
    c.warnings.push(`${name} does not match the content-model schema; kept as ${evidence}, readiness asks for the model step`);
    c.counts.model = 0;
    return c;
  }
  const model = data as Record<string, unknown>;
  c.model = { data: model, prov: makeProv(sourceId, name, 'high') };
  c.counts.contentTypes = Array.isArray(model.contentTypes) ? model.contentTypes.length : 0;
  c.counts.model = 1;
  if (check.rules.length > 0) {
    c.warnings.push(`${name} has ${check.rules.length} validator finding(s) (first: ${check.rules[0]}); it is copied as supplied and readiness R-01 lists them`);
  }
  return c;
}
