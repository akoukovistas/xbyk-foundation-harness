// kfb resolve: settles one conflict in readiness/CONFLICTS.json (written by kfb prepare when two sources disagree and
// neither is more trusted) without hand-editing the file. The only writer of a conflict's resolution besides prepare's
// own merge rule; readiness R-11 reports a resolved conflict as FYI and stops blocking on it.
//
// --keep picks one of the conflict's options: its number (1-based), its exact text, or a source id the option names
// ("markdown-2", or "brief" for the brief's current value). Option 1 is always what the brief holds now (prepare
// leaves the brief's value in place on a tie), so keeping it needs no edit. Keeping another option:
//   - a page copy or file conflict ("...; the other copy is sources/<id>/alternates/<path>") is applied here: the
//     alternate takes the brief file's place and the brief's previous copy moves to the alternate path, so nothing is lost;
//   - anything else is a value only a person or an agent can put into the brief (a route field, a menu label, a
//     project setting, a scope decision through kfb confirm). Make that edit first, then pass --edited to record that
//     it was made; without --edited the command refuses (exit 1) and says where the edit goes.
// Every resolution records who (--by, default "<OS user> via kfb resolve"), when, which option and the note. The
// brief hash covers CONFLICTS.json, so the readiness verdict goes stale: run kfb ready again.
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';

import { BRIEF_PATHS, BriefError, briefPath, isFile, loadBrief, readJson, writeJson } from './load.ts';
import type { ConflictsFile } from './types.ts';

export type Conflict = ConflictsFile['conflicts'][number];

/** Refused: the conflict is already resolved, or the kept option needs an edit not yet made (exit 1). */
export class ResolveRefused extends Error {}

export interface ResolveOptions {
  conflictId: string;
  keep: string;
  note?: string;
  by?: string;
  /** The brief was edited to say the kept option (required when the option cannot be applied here). */
  edited?: boolean;
  now?: Date;
}

export interface ResolveResult {
  brief: string;
  conflictId: string;
  topic: string;
  kept: { index: number; option: string };
  /** What the command changed in the brief besides CONFLICTS.json. */
  applied: { action: 'none' | 'swapped-alternate' | 'edited-by-caller'; file?: string; alternate?: string };
  resolution: string;
  resolvedBy: string;
  resolvedAt: string;
  /** Conflicts still unresolved after this one. */
  unresolved: string[];
}

const TOKEN = /[A-Za-z0-9_-]/;

/** Whether `text` names `id` as a whole token (so "markdown" does not match "markdown-2"). */
function namesToken(text: string, id: string): boolean {
  let from = 0;
  for (;;) {
    const at = text.indexOf(id, from);
    if (at < 0) return false;
    const before = at === 0 ? '' : text[at - 1];
    const after = text[at + id.length] ?? '';
    if (!TOKEN.test(before) && !TOKEN.test(after)) return true;
    from = at + 1;
  }
}

/** The 0-based option `keep` picks. Throws BriefError when it matches none or several. */
export function pickOption(conflict: Conflict, keep: string): number {
  const options = conflict.options ?? [];
  if (options.length === 0) throw new BriefError(`conflict ${conflict.id} lists no options; edit the brief, then resolve it with --keep 1 --edited and a --note`);
  const trimmed = keep.trim();
  if (/^\d+$/.test(trimmed)) {
    const index = Number(trimmed) - 1;
    if (index < 0 || index >= options.length) throw new BriefError(`--keep ${trimmed}: conflict ${conflict.id} has options 1-${options.length}`);
    return index;
  }
  const exact = options.indexOf(trimmed);
  if (exact >= 0) return exact;
  const named = options.map((option, index) => (namesToken(option, trimmed) ? index : -1)).filter((index) => index >= 0);
  if (named.length === 1) return named[0];
  const list = options.map((option, index) => `  ${index + 1}. ${option}`).join('\n');
  if (named.length > 1) throw new BriefError(`--keep '${trimmed}' names several options of ${conflict.id}; pass the number:\n${list}`);
  throw new BriefError(`--keep '${trimmed}' is not an option of ${conflict.id}; pass a number, the option text or a source id it names:\n${list}`);
}

/** "<file>; the other copy is <alternate>": the shape prepare writes for page copy and file conflicts. */
export function alternateOf(conflict: Conflict): { file: string; alternate: string } | null {
  const match = /^(.+?); the other copy is (.+)$/.exec(conflict.where ?? '');
  return match ? { file: match[1].trim(), alternate: match[2].trim() } : null;
}

function inside(root: string, relative: string): string {
  const full = path.resolve(root, relative);
  const back = path.relative(root, full);
  if (back.startsWith('..') || path.isAbsolute(back)) throw new BriefError(`conflict path escapes the brief: ${relative}`);
  return full;
}

export async function resolveConflict(dir: string, options: ResolveOptions): Promise<ResolveResult> {
  const root = path.resolve(dir);
  await loadBrief(root);
  const file = briefPath(root, BRIEF_PATHS.conflicts);
  if (!isFile(file)) throw new BriefError(`${BRIEF_PATHS.conflicts} does not exist: the brief has no conflicts`);
  const conflicts = await readJson<ConflictsFile>(file);
  const conflict = conflicts.conflicts.find((c) => c.id.toLowerCase() === options.conflictId.trim().toLowerCase());
  if (!conflict) throw new BriefError(`no conflict '${options.conflictId}' in ${BRIEF_PATHS.conflicts} (have ${conflicts.conflicts.map((c) => c.id).join(', ') || 'none'})`);
  if (conflict.resolved) throw new ResolveRefused(`conflict ${conflict.id} is already resolved: ${conflict.resolution ?? 'no note'}`);

  const index = pickOption(conflict, options.keep);
  const option = conflict.options![index];
  let applied: ResolveResult['applied'] = { action: 'none' };
  if (index > 0) {
    const alternate = alternateOf(conflict);
    if (alternate && (conflict.options ?? []).length === 2) {
      const target = inside(root, alternate.file);
      const other = inside(root, alternate.alternate);
      if (!isFile(other)) throw new BriefError(`the alternate copy is missing: ${alternate.alternate}`);
      const current = isFile(target) ? await readFile(target) : null;
      await copyFile(other, target);
      if (current) await writeFile(other, current);
      applied = { action: 'swapped-alternate', file: alternate.file, alternate: alternate.alternate };
    } else if (options.edited) {
      applied = { action: 'edited-by-caller' };
    } else {
      throw new ResolveRefused(`keeping "${option}" means changing the brief at ${conflict.where ?? 'the place the topic names'}, which kfb resolve cannot do for this conflict. Edit it (with the owner), then run again with --edited.`);
    }
  }

  const resolvedAt = (options.now ?? new Date()).toISOString();
  const resolvedBy = options.by?.trim() || `${safeUser()} via kfb resolve`;
  const note = options.note?.trim();
  const resolution = `kept option ${index + 1}: ${option}${note ? ` (${note})` : ''}`;
  Object.assign(conflict, {
    resolved: true,
    resolution,
    resolvedBy,
    resolvedAt,
    kept: index + 1,
    ...(note ? { note } : {}),
  });
  await writeJson(file, conflicts);
  return {
    brief: root,
    conflictId: conflict.id,
    topic: conflict.topic,
    kept: { index: index + 1, option },
    applied,
    resolution,
    resolvedBy,
    resolvedAt,
    unresolved: conflicts.conflicts.filter((c) => !c.resolved).map((c) => c.id),
  };
}

function safeUser(): string {
  try {
    return userInfo().username;
  } catch {
    return 'unknown user';
  }
}
