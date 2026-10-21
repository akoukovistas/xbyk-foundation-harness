#!/usr/bin/env node
// Selector fields (contentitemreference, webpages, taxonomy) must carry
// formComponentConfiguration.minimumNumberOfSelectedItems / maximumNumberOfSelectedItems, and
// `required` must agree with the minimum - that is what the vendored structural validator
// checks. A modeler that expressed cardinality any other way ("0..n", allowMultiple) fails it on
// every such field. This script lists the fields that need limits (--list) and applies a fix
// document produced for exactly those fields (--fix), so the model never has to be re-emitted.
//
//   node ingest/scripts/apply-selector-limits.mjs --model <CONTENT-MODEL.json> --list
//   node ingest/scripts/apply-selector-limits.mjs --model <in.json> --fix <limits.json> --out <out.json>
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { isMain, parseArgs, runMain } from './lib/cli.mjs'

const SELECTOR_TYPES = new Set(['contentitemreference', 'webpages', 'taxonomy'])

const OPTIONS = {
  model: { describe: 'Content model JSON', required: true, placeholder: 'file' },
  fix: { describe: 'Limits document to apply', placeholder: 'file' },
  out: { describe: 'Where the fixed model is written (default: overwrite --model)', placeholder: 'file' },
  list: { type: 'boolean', describe: 'Print the selector fields that need limits and exit' },
}

const META = {
  name: 'apply-selector-limits',
  usage: 'node ingest/scripts/apply-selector-limits.mjs --model <file> (--list | --fix <file> [--out <file>])',
  description: 'List selector fields lacking valid limits, or apply a limits document to them.',
  examples: ['node ingest/scripts/apply-selector-limits.mjs --model runs/r1/content-model/artifacts/CONTENT-MODEL.json --list'],
}

function owners (model) {
  return [
    ...(model.contentTypes ?? []).map((type) => ({ kind: 'contentType', name: type.name, fields: type.fields ?? [] })),
    ...(model.reusableFieldSchemas ?? []).map((schema) => ({ kind: 'schema', name: schema.name, fields: schema.fields ?? [] })),
  ]
}

function limitsValid (field) {
  const minimum = field.formComponentConfiguration?.minimumNumberOfSelectedItems
  const maximum = field.formComponentConfiguration?.maximumNumberOfSelectedItems
  return Number.isInteger(minimum) && minimum >= 0 && Number.isInteger(maximum) && maximum >= 1 && minimum <= maximum
    && field.required === (minimum > 0)
}

/** Every selector field whose limits the validator would reject, with the hints the model gave instead. */
export function selectorFieldsNeedingLimits (model) {
  const needing = []
  for (const owner of owners(model)) {
    for (const field of owner.fields) {
      if (!SELECTOR_TYPES.has(field.dataType) || limitsValid(field)) continue
      needing.push({
        owner: owner.kind,
        name: owner.name,
        field: field.name,
        dataType: field.dataType,
        required: field.required === true,
        hints: Object.fromEntries(Object.entries(field).filter(([key]) => ['cardinality', 'allowMultiple', 'allowedContentTypes', 'taxonomy', 'caption', 'instructions', 'formComponentConfiguration'].includes(key))),
      })
    }
  }
  return needing
}

/**
 * Apply a limits document: `{ "fields": [{ "name": "<type or schema>", "field": "<field>", "minimumNumberOfSelectedItems": 0, "maximumNumberOfSelectedItems": 1 }] }`.
 * `required` follows the minimum, as the validator requires. Returns what was applied and what could not be matched.
 */
export function applySelectorLimits (model, fix) {
  const applied = []
  const unmatched = []
  const byOwner = new Map(owners(model).map((owner) => [owner.name, owner]))
  for (const entry of fix.fields ?? []) {
    const owner = byOwner.get(entry.name ?? entry.contentType ?? entry.schema)
    const field = owner?.fields.find((candidate) => candidate.name === entry.field)
    const minimum = Number(entry.minimumNumberOfSelectedItems)
    const maximum = Number(entry.maximumNumberOfSelectedItems)
    if (field === undefined || !Number.isInteger(minimum) || !Number.isInteger(maximum) || minimum < 0 || maximum < 1 || minimum > maximum) {
      unmatched.push(entry)
      continue
    }
    field.formComponentConfiguration = { ...(field.formComponentConfiguration ?? {}), minimumNumberOfSelectedItems: minimum, maximumNumberOfSelectedItems: maximum }
    field.required = minimum > 0
    applied.push(`${owner.name}.${field.name}=${minimum}..${maximum}`)
  }
  return { applied, unmatched }
}

async function main () {
  const options = parseArgs(OPTIONS, META)
  const modelPath = resolve(options.model)
  const model = JSON.parse(await readFile(modelPath, 'utf8'))
  if (options.list) {
    const needing = selectorFieldsNeedingLimits(model)
    process.stdout.write(`${JSON.stringify({ ok: true, kind: 'selector-limits-list', count: needing.length, fields: needing })}\n`)
    return 0
  }
  if (options.fix === undefined) throw new Error('--fix <file> or --list is required')
  const fix = JSON.parse(await readFile(resolve(options.fix), 'utf8'))
  const result = applySelectorLimits(model, fix)
  const outPath = resolve(options.out ?? options.model)
  await writeFile(outPath, `${JSON.stringify(model, null, 2)}\n`, 'utf8')
  const remaining = selectorFieldsNeedingLimits(model).length
  process.stdout.write(`${JSON.stringify({ ok: result.unmatched.length === 0 && remaining === 0, kind: 'selector-limits-summary', applied: result.applied.length, unmatched: result.unmatched, remaining, out: outPath })}\n`)
  return result.unmatched.length === 0 ? 0 : 1
}

if (isMain(import.meta.url)) await runMain(main)
