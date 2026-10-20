// Expand-PromptTemplate (POC scripts/modules/workspace.psm1): renders a template - {{NAME}} from a value map and
// {{spec:<json.path>}} from the stage spec - and refuses to return a prompt with a hole in it.
import { readFile } from 'node:fs/promises';

import { psString } from '../core/json.ts';
import { sortUniqueText } from '../core/text.ts';
import { getSpecValue, type SpecValueOptions } from './spec-value.ts';

/** {{NAME}} -> value. A Map keeps the order values are replaced in; arrays are joined with ', '. */
export type PromptValues = Map<string, unknown> | Record<string, unknown>;

export interface ExpandOptions extends SpecValueOptions {
  values?: PromptValues;
  /** The object {{spec:<json.path>}} reads from. */
  spec?: unknown;
  /** Report unresolved placeholders through `onWarning` instead of throwing. */
  allowUnresolved?: boolean;
  onWarning?: (message: string) => void;
  /** Named in the error message; '<inline template>' by default. */
  source?: string;
}

export class TemplateError extends Error {
  readonly unresolved: string[];
  constructor(message: string, unresolved: string[]) {
    super(message);
    this.unresolved = unresolved;
  }
}

const SPEC_PLACEHOLDER = /\{\{spec:([A-Za-z0-9_.[\]]+)\}\}/g;
// Only well-formed placeholders count as unresolved: a template may document the syntax (`{{spec:<path>}}`).
const UNRESOLVED = /\{\{(?:spec:[A-Za-z0-9_.[\]]+|[A-Z][A-Z0-9_]*)\}\}/g;

export function expandPromptTemplate(template: string, options: ExpandOptions = {}): string {
  let body = template.replace(SPEC_PLACEHOLDER, (match, specPath: string) => getSpecValue(options.spec, specPath, options) ?? match);

  const entries = options.values instanceof Map ? [...options.values.entries()] : Object.entries(options.values ?? {});
  for (const [name, value] of entries) {
    const replacement = Array.isArray(value) ? value.map(psString).join(', ') : psString(value);
    body = body.split(`{{${name}}}`).join(replacement);
  }

  const unresolved = sortUniqueText([...body.matchAll(UNRESOLVED)].map((m) => m[0]));
  if (unresolved.length > 0) {
    const message = `Unreplaced placeholders in ${options.source ?? '<inline template>'}: ${unresolved.join(', ')}`;
    if (!options.allowUnresolved) throw new TemplateError(message, unresolved);
    (options.onWarning ?? ((text: string) => process.emitWarning(text)))(message);
  }
  return body;
}

/** Expand-PromptTemplate -TemplatePath: reads the template as UTF-8 (a BOM is dropped) and names it in errors. */
export async function expandPromptTemplateFile(templatePath: string, options: ExpandOptions = {}): Promise<string> {
  let template: string;
  try {
    template = await readFile(templatePath, 'utf8');
  } catch {
    throw new Error(`Cannot validate argument on parameter 'TemplatePath'. Template file not found.`);
  }
  return expandPromptTemplate(template.replace(/^﻿/, ''), { ...options, source: options.source ?? templatePath });
}
