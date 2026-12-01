// Design acceptance severities from design/archetypes.json (roadmap decision 2026-10-20: an input without HTML
// design pages gets an agent-generated reference; the design comparison then runs at minor severity and the
// design-token check stays a blocker).
//
// The design gate (gates/design.mjs) asks the spec for a severity per check: severityFor(spec, 'design', '<check>')
// returns the severity of the one acceptance item whose gate is `design` and whose `check` names the check, and its
// own fallback otherwise ('blocker' for compare; 'minor' for a token bar that measured a difference). So:
// - design/compare: when a representative this stage compares against is `generated`, exactly one compare item says
//   minor (added when the spec has none). A captured reference keeps the gate's default (blocker): nothing is added.
// - design/likeness: the same rule. A generated reference carries sample copy, so a real page that is longer or worded
//   differently is expected, not a defect.
// - design/token-bar: exactly one item says blocker (added when the spec has none). This is stricter than the POC,
//   whose token bar fell back to minor when its spec named no token-bar item.
// Only stages whose pack runs the design gate and that are enabled get items.
import type { StageSpec } from '../spec/validate.ts';
import type { ArchetypesFile } from '../brief/types.ts';

export const COMPARE_TEXT_GENERATED = 'Every archetype representative matches its agent-generated design reference with no high-severity content or serving finding (`design/compare`); the reference was generated, not captured, so a difference is minor.';
export const LIKENESS_TEXT_GENERATED = 'Every page with a design file renders its agent-generated reference: its content, length, pictures and scroll animations (`design/likeness`); the reference was generated with sample copy, not captured, so a difference is minor.';
export const TOKEN_BAR_TEXT = 'The compiled stylesheet carries the design\'s typography, palette and container width from `DESIGN-TOKENS.json`: the body and h1 font stacks, the top colours and the container width (`design/token-bar`).';

interface AcceptanceItem {
  id: string;
  text: string;
  gate: string;
  check?: string;
  severity: 'blocker' | 'minor';
  [key: string]: unknown;
}

export interface DesignSeverityChange {
  stageId: string;
  check: 'compare' | 'likeness' | 'token-bar';
  severity: 'blocker' | 'minor';
  action: 'added' | 'set' | 'kept';
  ids: string[];
  /** Why compare is minor: the generated archetypes this stage compares against. */
  generated?: string[];
}

function nextId(items: AcceptanceItem[], stageNumber: string): string {
  const used = new Set(items.map((item) => item.id));
  for (let n = items.length + 1; ; n++) {
    const id = `A-${stageNumber}-${String(n).padStart(2, '0')}`;
    if (!used.has(id)) return id;
  }
}

/** Archetype ids whose reference the brief marks `generated`. */
export function generatedArchetypes(archetypes: ArchetypesFile | undefined): Set<string> {
  return new Set((archetypes?.archetypes ?? []).filter((a) => a.status === 'generated').map((a) => a.id));
}

/**
 * Applies the design severities to one assembled stage spec in place. Returns what changed; `warnings` receives a note
 * when the spec carries more than one item for a check (the gate then ignores them all and uses its fallback).
 */
export function injectDesignAcceptance(spec: StageSpec, generated: Set<string>, warnings: string[] = []): DesignSeverityChange[] {
  const items = (spec.acceptance ?? []) as AcceptanceItem[];
  const stageId = String(spec.stageId);
  const stageNumber = String(spec.stageNumber);
  const changes: DesignSeverityChange[] = [];
  const matches = (check: string) => items.filter((item) => item.gate === 'design' && typeof item.check === 'string' && item.check.includes(check));

  const ensure = (check: 'compare' | 'likeness' | 'token-bar', severity: 'blocker' | 'minor', text: string, extra: Partial<DesignSeverityChange> = {}) => {
    const found = matches(check);
    if (found.length === 0) {
      const item: AcceptanceItem = { id: nextId(items, stageNumber), text, gate: 'design', check, severity };
      items.push(item);
      changes.push({ stageId, check, severity, action: 'added', ids: [item.id], ...extra });
      return;
    }
    if (found.length > 1) warnings.push(`${stageId}: ${found.length} acceptance items name design/${check} (${found.map((i) => i.id).join(', ')}); the design gate honours a severity only when exactly one does`);
    const action = found.every((item) => item.severity === severity) ? 'kept' : 'set';
    for (const item of found) item.severity = severity;
    changes.push({ stageId, check, severity, action, ids: found.map((i) => i.id), ...extra });
  };

  const compared = [...new Set((spec.designFiles ?? []).map((entry) => entry.archetype))].filter((id) => generated.has(id));
  if (compared.length > 0) {
    ensure('compare', 'minor', COMPARE_TEXT_GENERATED, { generated: compared });
    ensure('likeness', 'minor', LIKENESS_TEXT_GENERATED, { generated: compared });
  }
  ensure('token-bar', 'blocker', TOKEN_BAR_TEXT);
  spec.acceptance = items as StageSpec['acceptance'];
  return changes;
}
