// kfb confirm: records the owner's answer to a scope question in scope/scope.json. This is the only writer of
// confirmations[]; the partner skill runs it after asking the human, and readiness (R-08) treats a decision without a
// confirmation record as hand-edited. Never called to pick a language or a channel for the owner.
import path from 'node:path';

import { isAbsoluteUrl } from '../spec/validate.ts';
import { BRIEF_PATHS, BriefError, briefPath, computeBriefHash, isFile, loadBrief, readJson, writeJson } from './load.ts';
import type { Confirmation, Scope } from './types.ts';

const CULTURE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$/;

export interface ConfirmOptions {
  /** Cultures to build besides the primary one, or ['none'] for none. */
  languages?: string[];
  /** none | regional | <url> */
  secondChannel?: string;
  /** Only 'confirmed' is an answer. */
  contentRights?: string;
  /** Only 'accept' is an answer: build with copy readiness flags as placeholder. */
  placeholders?: string;
  note?: string;
}

export async function confirmScope(dir: string, options: ConfirmOptions): Promise<Confirmation[]> {
  const root = path.resolve(dir);
  const { manifest } = await loadBrief(root);
  const scopeFile = briefPath(root, BRIEF_PATHS.scope);
  if (!isFile(scopeFile)) throw new BriefError(`${scopeFile} is missing`);
  const scope = await readJson<Scope>(scopeFile);
  scope.confirmations ??= [];
  const hashBefore = await computeBriefHash(root);
  const at = new Date().toISOString();
  const note = options.note?.trim() || undefined;
  const added: Confirmation[] = [];
  const record = (topic: Confirmation['topic'], value: string) => {
    const entry: Confirmation = { topic, value, ...(note ? { note } : {}), by: 'kfb confirm', at, briefHashAtConfirm: hashBefore };
    added.push(entry);
  };

  if (options.languages !== undefined) {
    const list = options.languages.flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
    if (list.length === 0) throw new BriefError('--languages needs cultures (e.g. cs-CZ,de-DE) or none');
    const primary = manifest.project.primaryLanguage ?? 'en-US';
    const detected = scope.languages?.detected ?? [];
    if (list.length === 1 && list[0].toLowerCase() === 'none') {
      scope.languages = { ...scope.languages, decision: 'declined', requested: [], unrequested: detected, decidedBy: 'kfb-confirm' };
      record('languages', 'none');
    } else {
      for (const culture of list) {
        if (!CULTURE.test(culture)) throw new BriefError(`--languages: '${culture}' is not a culture like cs-CZ`);
        if (culture === primary) throw new BriefError(`--languages: ${culture} is the primary language; list only the extra ones`);
      }
      const requested = [...new Set(list)];
      scope.languages = { ...scope.languages, decision: 'confirmed', requested, unrequested: detected.filter((c) => !requested.includes(c)), decidedBy: 'kfb-confirm' };
      record('languages', requested.join(','));
    }
  }

  if (options.secondChannel !== undefined) {
    const value = options.secondChannel.trim();
    const candidates = scope.secondChannel?.candidates ?? [];
    if (value === 'none' || value === 'regional') {
      scope.secondChannel = { decision: value, candidates, decidedBy: 'kfb-confirm' };
    } else if (/^https?:\/\//i.test(value) && isAbsoluteUrl(value)) {
      scope.secondChannel = { decision: 'detected', url: value, candidates, decidedBy: 'kfb-confirm' };
    } else {
      throw new BriefError(`--second-channel must be none, regional or a URL (got '${value}')`);
    }
    record('secondChannel', value);
  }

  if (options.contentRights !== undefined) {
    if (options.contentRights !== 'confirmed') throw new BriefError(`--content-rights takes 'confirmed' (got '${options.contentRights}'); without the owner's confirmation leave it unconfirmed`);
    scope.contentRights = { decision: 'confirmed', ...(note ? { note } : {}), decidedBy: 'kfb-confirm' };
    record('contentRights', 'confirmed');
  }

  if (options.placeholders !== undefined) {
    if (options.placeholders !== 'accept') throw new BriefError(`--placeholders takes 'accept' (got '${options.placeholders}')`);
    scope.placeholderPolicy = 'accept';
    record('placeholders', 'accept');
  }

  if (added.length === 0) throw new BriefError('nothing to confirm: pass --languages, --second-channel, --content-rights or --placeholders');
  scope.confirmations.push(...added);
  await writeJson(scopeFile, scope);
  return added;
}
