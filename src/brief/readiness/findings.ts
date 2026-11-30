// The readiness check catalogue (plan section 3) and the collector every check writes to.
import type { FindingGroup, FindingSeverity, ReadinessFinding } from '../types.ts';

export const CHECKS = [
  { id: 'R-01', name: 'every brief document and compiled stage spec matches its schema; the content model passes the validator rules' },
  { id: 'R-02', name: 'no dangling reference (routes, content, design files, assets, navigation)' },
  { id: 'R-03', name: 'identity: prefix, brand, route keys, paths, archetypes and cultures are coherent' },
  { id: 'R-04', name: 'the content model is present and, when kfb model judged it, passed its MODEL-GATE (every repeating page family has a type)' },
  { id: 'R-05', name: 'design coverage: every archetype has a reference; tokens meet the minimums' },
  { id: 'R-06', name: 'content coverage: every route has its copy in every culture it is built in' },
  { id: 'R-07', name: 'no placeholder copy (lorem ipsum, design-tool defaults, [TBD], example addresses, 555 numbers, identical bodies)' },
  { id: 'R-08', name: 'scope is confirmed by the owner (languages, second channel)' },
  { id: 'R-09', name: 'budgets: archetypes, judge document lines, asset bytes' },
  { id: 'R-10', name: 'low-confidence provenance' },
  { id: 'R-11', name: 'no unresolved conflict between sources' },
  { id: 'R-12', name: 'feature pack checks' },
] as const;

export type CheckId = (typeof CHECKS)[number]['id'];

/** Checks not implemented yet, with why; they are reported as skipped, never as passed. */
export const DEFERRED: Partial<Record<CheckId, string>> = {
  'R-10': 'not implemented yet: low-confidence entries (from agentic or crawled sources) are not listed for review; check _prov.confidence yourself',
  'R-12': 'deferred: no feature pack declares brief checks yet',
};

export class Findings {
  readonly list: ReadinessFinding[] = [];

  add(check: CheckId, group: FindingGroup, severity: FindingSeverity, message: string, extra: { where?: string; answer?: string } = {}): void {
    this.list.push({ check, group, severity, message, ...(extra.where ? { where: extra.where } : {}), ...(extra.answer ? { answer: extra.answer } : {}) });
  }

  /** Something wrong in the brief that blocks the build. */
  blocker(check: CheckId, message: string, where?: string, answer?: string): void {
    this.add(check, 'fix', 'blocker', message, { where, answer });
  }

  /** Something to fix that does not block the build. */
  warning(check: CheckId, message: string, where?: string, answer?: string): void {
    this.add(check, 'fix', 'warning', message, { where, answer });
  }

  info(check: CheckId, message: string, where?: string): void {
    this.add(check, 'fyi', 'info', message, { where });
  }

  /** A decision only the owner can make; always blocks until made. */
  decide(check: CheckId, message: string, answer: string): void {
    this.add(check, 'decide', 'blocker', message, { answer });
  }
}
