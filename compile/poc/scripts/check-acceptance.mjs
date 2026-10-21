#!/usr/bin/env node
// Gate for the acceptance checks a stage will be graded on.
//
// The benchmark's stages failed before their judge ran, so nobody found out that "the site reads
// well" is not a check. An acceptance item is the unit a fix loop is built from: it becomes a
// requirement id, a gate assertion, a judge slot and, when it fails, the entire content of a fix
// prompt. An item that cannot be checked produces a fix prompt that cannot be acted on.
//
// Runs against a stage-spec.json, a presentation-and-governance.md, or both - in which case the two
// must agree, because the document is what a human reads and the spec is what the harness executes.

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { isMain, parseArgs, runMain } from './lib/cli.mjs'
import { EXIT, exitCodeFor, fail, makeCheck, renderFindings, summarise, warn } from './lib/checks.mjs'
import { isVerifiable } from './check-build-resources.mjs'
import { readJson, writeJson } from './lib/io.mjs'
import { similarity } from './lib/text.mjs'

const SUBJECTIVE = /\b(reads as|reads like|feels like|looks (?:good|great|professional|modern|polished|clean)|gives the impression|appears (?:professional|modern|polished|premium)|on-brand|visually (?:appealing|pleasing))\b/i

const GATES = new Set(['static', 'build', 'codegen', 'unit', 'e2e-lint', 'ci-store', 'ci-xml', 'boot', 'smoke', 'e2e', 'a11y', 'design', 'search', 'judge', 'runtime-judge'])

const OPTIONS = {
  spec: { describe: 'stage-spec.json whose acceptance[] is checked', placeholder: 'file' },
  document: { describe: 'presentation-and-governance.md whose Acceptance checks section is checked', placeholder: 'file' },
  out: { describe: 'CHECKS.json output path', placeholder: 'file' },
  minimum: { type: 'number', describe: 'Minimum acceptance checks', default: 10 },
}

const META = {
  usage: 'node ingest/scripts/check-acceptance.mjs --spec <stage-spec.json> [--document <presentation-and-governance.md>]',
  description: 'Check that a stage has enough acceptance items, that each one can actually be checked, that gate ids are valid, and that the spec and the document agree.',
  examples: ['node ingest/scripts/check-acceptance.mjs --spec runs/r1/stages/02-brochure_site/stage-spec.json --document runs/r1/stages/02-brochure_site/build_resources/content_model/presentation-and-governance.md'],
}

/** Bullets under an "## Acceptance checks" heading. */
export function readAcceptanceSection (markdown) {
  // Walked line by line rather than matched with one regular expression. This section routinely
  // ends at the end of the file, and the obvious `(?=^#|$)` lookahead under the `m` flag stops at
  // the first line break instead - which reports a document full of checks as empty, with no error.
  const lines = markdown.split(/\r?\n/)
  const start = lines.findIndex((line) => /^#{2,3}[ \t]+Acceptance checks?[ \t]*$/i.test(line))
  if (start === -1) return undefined
  const bullets = []
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,3}[ \t]+\S/.test(line)) break
    if (/^\s*[-*]\s+/.test(line)) bullets.push(line.replace(/^\s*[-*]\s+/, '').trim())
  }
  return bullets.filter((line) => line !== '')
}

export async function checkAcceptance ({ spec: specPath, document: documentPath, minimum = 10 }) {
  const checks = []
  const spec = specPath === undefined ? undefined : await readJson(resolve(specPath))
  const markdown = documentPath === undefined ? undefined : await readFile(resolve(documentPath), 'utf8')
  const bullets = markdown === undefined ? undefined : readAcceptanceSection(markdown)

  const count = makeCheck('count', 'the stage declares enough acceptance checks')
  const items = spec?.acceptance ?? []
  const total = spec === undefined ? (bullets?.length ?? 0) : items.length
  if (total < minimum) {
    fail(count, `at least ${minimum} acceptance checks`, `found ${total}. Below this a stage is graded on impressions, and a fix loop has nothing concrete to act on.`)
  }
  checks.push(count)

  if (spec !== undefined) {
    const shape = makeCheck('items', 'every acceptance item is checkable and correctly addressed')
    for (const item of items) {
      if (!GATES.has(item.gate)) {
        fail(shape, 'every acceptance item names a gate from the schema enum',
          `${item.id} has gate "${item.gate}". Valid: ${[...GATES].join(', ')}. An unknown gate id means nobody grades the item and it silently never fails.`)
      }
      if (!isVerifiable(item)) {
        fail(shape, 'every acceptance item can be checked',
          `${item.id}: "${item.text}" names no number, quantity, code name or route, so no gate can assert it and no fix prompt can be built from it.`)
      }
      // Narrow on purpose. "each amount appears identically on the model page hero" is an
      // objective claim a Playwright assertion can make; "appears professional" is not. Matching
      // the bare verb would reject the first, which is one of the most checkable items a spec can
      // carry.
      if (item.gate !== 'judge' && item.gate !== 'runtime-judge' && item.check === undefined && SUBJECTIVE.test(item.text ?? '')) {
        fail(shape, 'a subjective item is judge-graded, not gate-graded',
          `${item.id} is assigned to gate "${item.gate}" but its wording is a judgement call. A deterministic gate cannot assert it, so it would pass by accident.`)
      }
      if (item.severity === 'minor' && item.gate === 'judge') {
        warn(shape, 'judge-graded items are usually blockers', `${item.id} is judge-graded and minor; the judge's qualitative call is the one thing nothing else checks`)
      }
    }
    // Duplicated wording means two ids grade one thing, and the judge must report each exactly once.
    for (let index = 0; index < items.length; index += 1) {
      for (let other = index + 1; other < items.length; other += 1) {
        if (similarity(items[index].text, items[other].text) < 0.8) continue
        warn(shape, 'acceptance items do not duplicate each other',
          `${items[index].id} and ${items[other].id} say nearly the same thing; one failure would produce two blockers and two fix instructions`)
      }
    }
    const gates = new Set(items.map((item) => item.gate))
    if (!gates.has('ci-xml')) {
      warn(shape, 'at least one item is asserted against the CI repository', 'no acceptance item uses the ci-xml gate; structure would then only be checked at runtime, after a full build and boot')
    }
    checks.push(shape)
  }

  if (bullets !== undefined && spec !== undefined) {
    const agreement = makeCheck('agreement', 'the document and the spec describe the same checks')
    if (bullets.length !== items.length) {
      warn(agreement, 'the document lists the same number of checks as the spec',
        `presentation-and-governance.md lists ${bullets.length} bullet(s); stage-spec.json declares ${items.length}. The document is what a human reviews and the spec is what the harness runs; a difference means one of them is not the truth.`)
    }
    for (const item of items) {
      if (item.gate === 'judge' || item.gate === 'runtime-judge') continue
      const matched = bullets.some((bullet) => similarity(bullet, item.text) >= 0.5)
      if (!matched) {
        warn(agreement, 'every spec acceptance item appears in the document',
          `${item.id} ("${item.text.slice(0, 70)}...") has no matching bullet in ${documentPath}`)
      }
    }
    checks.push(agreement)
  } else if (bullets === undefined && documentPath !== undefined) {
    const missing = makeCheck('agreement', 'the document has an Acceptance checks section')
    fail(missing, 'presentation-and-governance.md carries an "Acceptance checks" section',
      `${documentPath} has no "## Acceptance checks" heading. That section is the document's whole contribution to grading.`)
    checks.push(missing)
  }

  return summarise(checks, { stageId: spec?.stageId, command: META.usage })
}

async function main () {
  const options = parseArgs(OPTIONS, META)
  if (options.spec === undefined && options.document === undefined) {
    process.stderr.write('Give --spec, --document, or both.\n')
    return EXIT.unrunnable
  }
  let report
  try {
    report = await checkAcceptance(options)
  } catch (error) {
    report = summarise([fail(makeCheck('runnable', 'the check can run'), 'check-acceptance is executable', error instanceof Error ? error.message : String(error))], { command: META.usage })
    if (options.out !== undefined) await writeJson(options.out, report)
    process.stderr.write(`${renderFindings(report)}\n`)
    return EXIT.unrunnable
  }
  if (options.out !== undefined) await writeJson(options.out, report)
  if (report.counts.blockers + report.counts.minors > 0) process.stderr.write(`${renderFindings(report)}\n`)
  process.stdout.write(`${JSON.stringify({ ok: report.passed, kind: 'acceptance-summary', ...report.counts, summary: report.summary })}\n`)
  return exitCodeFor(report)
}

if (isMain(import.meta.url)) await runMain(main)
