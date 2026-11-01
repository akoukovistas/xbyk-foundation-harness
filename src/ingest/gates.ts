// The ingest gates: deterministic checks that an existing project was read completely and that everything it holds
// ends up decided before a brief is written from it. A 1:1 upgrade fails quietly when something is simply not
// noticed - a widget no page builder session was told about, a custom module nobody listed - so every inventory entry
// that carries behaviour or content needs a decision: map it onto the foundation, drop it with a reason, or defer it
// to a later stage. Agents propose decisions; the owner confirms the ones that drop or defer something.
//
//   I-xx  inventory: the source was recognised and read, and what was read resolves
//   M-xx  mapping: every decision-bearing entry has a decision, and every decision is well formed
//
// The report has the shape of the readiness and gate findings (blocker / minor), so `kfb ready` can carry it.
import type { SourceInventory } from './inventory.ts';

export type IngestDecision = 'map' | 'drop' | 'defer';

/** One entry's decision. `ref` comes from inventoryRefs(); `target` names what it becomes in the foundation. */
export interface MappingDecision {
  ref: string;
  decision: IngestDecision;
  target?: string;
  reason?: string;
  /** Who decided: a rule (deterministic default), an agent phase, or the owner. */
  by: 'rule' | 'agent' | 'owner';
}

/** <ingest dir>/mapping/source-mapping.json. */
export interface SourceMapping {
  schemaVersion: 1;
  kind: 'source-mapping';
  decisions: MappingDecision[];
}

export interface IngestFinding {
  id: string;
  severity: 'blocker' | 'minor';
  requirement: string;
  evidence: string;
  ref?: string;
}

export interface IngestReport {
  schemaVersion: 1;
  kind: 'ingest-checks';
  passed: boolean;
  counts: { blockers: number; minors: number; refs: number; decided: number };
  findings: IngestFinding[];
}

/** Every inventory entry that needs a decision, as `<kind>:<id>` refs in a stable order. */
export function inventoryRefs(inventory: SourceInventory): string[] {
  return [
    // A form's class goes with its form entry; the platform's own classes are never decided.
    ...inventory.contentTypes.filter((t) => t.kind !== 'system' && t.kind !== 'form').map((t) => `content-type:${t.codeName}`),
    ...inventory.forms.map((f) => `form:${f.codeName}`),
    ...inventory.components.map((c) => `${c.kind}:${c.identifier}`),
    ...inventory.modules.filter((m) => m.custom).map((m) => `module:${m.codeName}`),
    ...inventory.tasks.filter((t) => t.kind === 'scheduled-task').map((t) => `scheduled-task:${t.name}`),
    ...inventory.integrations.map((i) => `integration:${i.name}`),
    ...inventory.sites.map((s) => `site:${s.codeName}`),
  ];
}

/** Runs the gates over an inventory and, when there is one, its mapping. */
export function runIngestGates(inventory: SourceInventory, mapping: SourceMapping | null): IngestReport {
  const findings: IngestFinding[] = [];
  const add = (id: string, severity: IngestFinding['severity'], requirement: string, evidence: string, ref?: string) =>
    findings.push({ id, severity, requirement, evidence, ...(ref ? { ref } : {}) });
  const kentico = inventory.source.platform === 'kx13' || inventory.source.platform === 'kx12';

  // ---- inventory
  if (inventory.source.platform === 'unknown') add('I-01', 'blocker', 'The source platform is recognised', `No adapter recognised ${inventory.source.root}: ${inventory.source.evidence.join('; ') || 'no evidence'}.`);
  if (!inventory.coverage.code) add('I-02', 'blocker', 'The source code was read', 'No code adapter ran.');
  if (kentico && !inventory.coverage.database) {
    add('I-03', 'blocker', 'The source database was read', 'Content types, the page tree, widget usage, forms and custom module classes live in the database; only the code was read. Pass the restored database to the scan.');
  }
  for (const component of inventory.components) {
    const ref = `${component.kind}:${component.identifier}`;
    if (!component.identifier || /^[A-Z_][A-Z0-9_]*$/.test(component.identifier) || /\.IDENTIFIER$/.test(component.identifier)) {
      add('I-04', 'blocker', 'Every registered component has a resolvable identifier', `The ${component.kind} registered at ${component.source.file}:${component.source.line} has the unresolved identifier '${component.identifier}'.`, ref);
    }
    if (component.propertiesType && component.properties.length === 0) {
      add('I-05', 'minor', 'A component\'s properties class is found and read', `${component.kind} ${component.identifier} names ${component.propertiesType}, which declares no properties the scan could read.`, ref);
    }
    if (component.views.length === 0 && ['widget', 'section', 'page-template', 'form-section'].includes(component.kind)) {
      add('I-06', 'minor', 'Every rendered component\'s markup is located', `No Razor view was found for ${component.kind} ${component.identifier} (${component.implementation ?? 'no implementation class'}); the builder will have only its properties to go on.`, ref);
    }
  }
  if (inventory.coverage.database) {
    const known = new Set(inventory.contentTypes.map((t) => t.codeName.toLowerCase()));
    for (const route of inventory.routes.filter((r) => r.kind === 'page-route')) {
      if (route.contentType && !known.has(route.contentType.toLowerCase())) {
        add('I-07', 'blocker', 'Every page route names a content type the database has', `${route.controller} is routed for '${route.contentType}', which the database does not define.`, `content-type:${route.contentType}`);
      }
    }
    for (const type of inventory.contentTypes.filter((t) => !['system', 'folder', 'module-class'].includes(t.kind) && t.fields.length === 0)) {
      add('I-08', 'minor', 'Every content type has its fields', `${type.kind} ${type.codeName} has no fields in the database definition.`, `content-type:${type.codeName}`);
    }
    for (const component of inventory.components.filter((c) => c.usage === 0 && c.kind !== 'form-component')) {
      add('I-09', 'minor', 'Unused components are dropped deliberately', `${component.kind} ${component.identifier} is registered but no page uses it.`, `${component.kind}:${component.identifier}`);
    }
  }

  // ---- mapping
  const refs = inventoryRefs(inventory);
  const decisions = new Map<string, MappingDecision>();
  for (const decision of mapping?.decisions ?? []) {
    if (decisions.has(decision.ref)) add('M-02', 'blocker', 'Every entry has one decision', `${decision.ref} is decided more than once.`, decision.ref);
    decisions.set(decision.ref, decision);
  }
  const refSet = new Set(refs);
  for (const ref of refs) {
    const decision = decisions.get(ref);
    if (!decision) {
      add('M-01', 'blocker', 'Every entry of the source is mapped, dropped or deferred', `${ref} has no decision.`, ref);
      continue;
    }
    if (decision.decision === 'map' && !decision.target) add('M-03', 'blocker', 'A mapped entry names its target', `${ref} is mapped without a target.`, ref);
    if (decision.decision !== 'map' && !decision.reason?.trim()) add('M-04', 'blocker', 'A dropped or deferred entry says why', `${ref} is ${decision.decision === 'drop' ? 'dropped' : 'deferred'} without a reason.`, ref);
    if (decision.decision !== 'map' && decision.by !== 'owner') add('M-05', 'blocker', 'Only the owner drops or defers part of the site', `${ref} is ${decision.decision === 'drop' ? 'dropped' : 'deferred'} by ${decision.by}; the owner confirms it (a 1:1 upgrade carries everything it does not say otherwise).`, ref);
  }
  for (const ref of decisions.keys()) {
    if (!refSet.has(ref)) add('M-06', 'minor', 'Every decision is about an entry of the source', `${ref} is decided but not in the inventory (renamed or removed since the scan).`, ref);
  }

  const blockers = findings.filter((f) => f.severity === 'blocker').length;
  return {
    schemaVersion: 1,
    kind: 'ingest-checks',
    passed: blockers === 0,
    counts: { blockers, minors: findings.length - blockers, refs: refs.length, decided: refs.filter((ref) => decisions.has(ref)).length },
    findings,
  };
}

/** The report as markdown, findings grouped by gate. */
export function formatIngestReport(report: IngestReport, inventory: SourceInventory): string {
  const lines = [
    `# Ingest checks: ${inventory.source.platform}${inventory.source.version ? ` ${inventory.source.version}` : ''}`,
    '',
    `${report.passed ? 'Passed' : 'Not passed'}: ${report.counts.blockers} blocker(s), ${report.counts.minors} minor; ${report.counts.decided} of ${report.counts.refs} entries decided.`,
    '',
  ];
  const byGate = new Map<string, IngestFinding[]>();
  for (const finding of report.findings) byGate.set(finding.id, [...(byGate.get(finding.id) ?? []), finding]);
  for (const [id, group] of [...byGate].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`## ${id} ${group[0].requirement} (${group.length}, ${group[0].severity})`, '');
    for (const finding of group.slice(0, 40)) lines.push(`- ${finding.evidence}`);
    if (group.length > 40) lines.push(`- ... and ${group.length - 40} more`);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}
