// The deterministic half of kfb model: what every modeler answer goes through before anything else reads it, and the
// MODEL-GATE the POC's ingest/Invoke-ContentModel.ps1 (Kentico/xbyk-foundation-poc @ 2e335ae) wrote after its loop.
//
// - normaliseModel: the vendored validator keys content types, reusable field schemas and their fields by `name`. A
//   revision pass once renamed every one of them to `codeName` (POC issue #3, koukovistas 2026-10-20), and the
//   validator then read every name as undefined. A `codeName` is copied into a missing `name`; an item with neither is
//   rejected as a structural finding (`item-name`), so the next modeler pass is told to name it.
// - checkModelStructure: the content-model schema plus the ported validator rules (readiness/model-rules.ts), the
//   same two checks readiness R-01 applies to content-model/model.json, plus the rejected items.
// - unmappedFamilies: Invoke-ContentModel.ps1's MODEL-GATE family check (PowerShell's -match is case-insensitive, so
//   this is too), with the section of an exemplar's path as one more stem (a brief names families by archetype).
import { validateBriefDocument } from '../load.ts';
import { validateModelRules, type ModelRuleFinding } from '../readiness/model-rules.ts';

/** The rule ids the POC's selector-limit repair handles; any other finding needs the modeler. */
export const SELECTOR_RULES = new Set(['selector-limits', 'selector-required']);

export interface NormaliseResult {
  /** Paths given a `name` from their `codeName`, e.g. contentTypes[2].fields[0]. */
  renamed: string[];
  /** Items with neither a `name` nor a `codeName` (or not an object at all). */
  rejected: ModelRuleFinding[];
}

/** Copies `codeName` into a missing `name` on content types, reusable field schemas and their fields, in place. */
export function normaliseModel(model: unknown): NormaliseResult {
  const result: NormaliseResult = { renamed: [], rejected: [] };
  if (model === null || typeof model !== 'object') return result;
  const record = model as Record<string, unknown>;
  const adopt = (item: unknown, where: string, what: string) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      result.rejected.push({ ruleId: 'item-name', severity: 'error', path: where, message: `The ${what} is not an object.` });
      return;
    }
    const entry = item as Record<string, unknown>;
    const hasName = typeof entry.name === 'string' && entry.name !== '';
    if (hasName) return;
    if (typeof entry.codeName === 'string' && entry.codeName !== '') {
      entry.name = entry.codeName;
      result.renamed.push(where);
      return;
    }
    result.rejected.push({ ruleId: 'item-name', severity: 'error', path: where, message: `The ${what} has no name: key every ${what} by \`name\`.` });
  };
  for (const [key, what] of [['reusableFieldSchemas', 'reusable field schema'], ['contentTypes', 'content type']] as const) {
    const owners = Array.isArray(record[key]) ? (record[key] as unknown[]) : [];
    for (const [index, owner] of owners.entries()) {
      adopt(owner, `${key}[${index}]`, what);
      const fields = owner && typeof owner === 'object' && Array.isArray((owner as { fields?: unknown }).fields) ? (owner as { fields: unknown[] }).fields : [];
      for (const [fieldIndex, field] of fields.entries()) adopt(field, `${key}[${index}].fields[${fieldIndex}]`, 'field');
    }
  }
  return result;
}

export interface StructureReport {
  schemaVersion: 1;
  kind: 'content-model-structure';
  /** Every finding counts against the model; `blocking` leaves out what the selector-limit repair can fix. */
  valid: boolean;
  /** Paths normalised from codeName to name before the checks ran. */
  renamed: string[];
  findings: ModelRuleFinding[];
  /** Findings beyond the selector limits: these block convergence and need the modeler. */
  blocking: number;
}

/** Schema problems, rejected items and validator-rule findings of a (normalised) model. */
export function checkModelStructure(model: unknown, normalised: NormaliseResult = { renamed: [], rejected: [] }): StructureReport {
  const findings: ModelRuleFinding[] = [
    ...validateBriefDocument('content-model', model).map((message) => ({ ruleId: 'schema', severity: 'error' as const, path: message.split(' ')[0] || '/', message: message.slice(message.indexOf(' ') + 1) })),
    ...normalised.rejected,
    ...validateModelRules(model),
  ];
  return {
    schemaVersion: 1,
    kind: 'content-model-structure',
    valid: findings.length === 0,
    renamed: normalised.renamed,
    findings,
    blocking: findings.filter((f) => !SELECTOR_RULES.has(f.ruleId)).length,
  };
}

/**
 * The section appended to the next modeler prompt (the POC fix af8653b put the same report in a template slot; the
 * prompt here is the 2e335ae text, verbatim, so the report is inserted before its "## Output" heading instead).
 * Empty when there is nothing to report, so a clean pass renders exactly the POC's prompt.
 */
export function structureReportSection(report: StructureReport | undefined): string {
  if (!report || (report.findings.length === 0 && report.renamed.length === 0)) return '';
  const lines = [
    '### Structural validator report on your previous draft',
    '',
    'Every finding here is a hard failure, whatever the review above says. Fix each one. Content types, reusable field',
    'schemas and their fields are keyed by `name` (for example `"name": "Acme.Article"`), never by `codeName` alone;',
    'references to a schema or type use that `name`.',
    '',
  ];
  if (report.renamed.length > 0) {
    lines.push(`- ${report.renamed.length} item(s) had a \`codeName\` and no \`name\` (${report.renamed.slice(0, 8).join(', ')}${report.renamed.length > 8 ? ', ...' : ''}); the pipeline copied the codeName across. Use \`name\` yourself.`);
  }
  for (const finding of report.findings.slice(0, 60)) lines.push(`- \`${finding.ruleId}\` at \`${finding.path}\`: ${finding.message}`);
  if (report.findings.length > 60) lines.push(`- ... and ${report.findings.length - 60} more finding(s) of the same kinds.`);
  return `${lines.join('\n')}\n`;
}

/** Inserts `section` before the rendered prompt's final "## Output" heading (appends when there is none). */
export function insertBeforeOutput(prompt: string, section: string): string {
  if (!section) return prompt;
  const marker = prompt.lastIndexOf('\n## Output\n');
  if (marker < 0) return `${prompt.replace(/\s*$/, '')}\n\n${section}`;
  return `${prompt.slice(0, marker + 1)}${section}\n${prompt.slice(marker + 1)}`;
}

export interface SiteMapFamily {
  kind?: string;
  exemplars?: string[];
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Families that repeat (kind detail or listing) and that no part of the model mentions, by the family's stem or one of
 * its exemplar paths. A one-off page is a page, not a type, so other kinds are never unmapped.
 */
export function unmappedFamilies(families: Record<string, SiteMapFamily>, modelText: string): string[] {
  const out: string[] = [];
  for (const [family, detail] of Object.entries(families ?? {})) {
    if (!['detail', 'listing'].includes(String(detail?.kind ?? ''))) continue;
    // A brief's family is `<section>-<archetype>` (src/compile/shim.ts), and its archetype is an open name ("article"),
    // so the section an exemplar lives under is a stem too; for the POC's `<section>-detail` families it is the same.
    const stems = [family.replace(/-(detail|listing|child|container)$/i, ''), ...(detail.exemplars ?? []).map((e) => e.split('/').filter(Boolean)[0]).filter(Boolean)];
    const mentioned = stems.some((stem) => new RegExp(escapeRegex(stem), 'i').test(modelText))
      || (detail.exemplars ?? []).some((exemplar) => new RegExp(escapeRegex(exemplar), 'i').test(modelText));
    if (!mentioned) out.push(family);
  }
  return out;
}
