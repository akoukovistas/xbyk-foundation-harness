#!/usr/bin/env node
// Gate for the literals a specification must carry, and for the exemplar strings it must not.
//
// Two failures, opposite in direction, and both invisible to a reader who does not already know the
// customer:
//
//  - A PARAPHRASED LITERAL. "EUR 480 per TEU from Rotterdam" becomes "competitive per-container
//    pricing". The document still reads well, the judge cannot tell, and the built site quietly
//    stops being the customer's site. Literals are what a judge CAN check, so losing them costs
//    most of what is checkable.
//  - A COPIED EXEMPLAR. `AMC.ModelPage` in a haulage company's spec. Well-formed, internally
//    consistent, completely wrong.
//
// The first is a minor finding per literal (a spec cannot carry every measurement on the site), the
// second is always a blocker.

import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { isMain, parseArgs, runMain } from './lib/cli.mjs'
import { EXIT, exitCodeFor, fail, findContamination, isExemplarItself, makeCheck, renderFindings, summarise, warn } from './lib/checks.mjs'
import { listFiles, readJson, writeJson } from './lib/io.mjs'
import { normaliseText } from './lib/text.mjs'

const OPTIONS = {
  docs: { describe: 'Directory of specification documents (content_model/)', required: true, placeholder: 'dir' },
  literals: { describe: 'LITERALS.json from the copy phase', placeholder: 'file' },
  spec: { describe: 'stage-spec.json, for brand and prefix context', placeholder: 'file' },
  brand: { describe: 'Brand name (when no --spec is given)' },
  prefix: { describe: 'Project prefix (when no --spec is given)' },
  out: { describe: 'CHECKS.json output path', placeholder: 'file' },
  'min-coverage': { type: 'number', describe: 'Fraction of high-value literals the docs must carry', default: 0.5 },
}

const META = {
  usage: 'node ingest/scripts/check-spec-literals.mjs --docs <content_model dir> [--literals <LITERALS.json>] [--spec <stage-spec.json>]',
  description: 'Check that the specification reproduces the source site\'s literals verbatim and carries none of the exemplar\'s strings.',
  examples: ['node ingest/scripts/check-spec-literals.mjs --docs runs/r1/out/build_resources/content_model --literals runs/r1/discovery/LITERALS.json --spec runs/r1/stages/02-brochure_site/stage-spec.json'],
}

/** Literal kinds a specification is expected to reproduce. A date on a news article is not one. */
const HIGH_VALUE = new Set(['price', 'phone', 'coordinates', 'measure', 'count', 'email'])

export async function checkSpecLiterals (options) {
  const docsDir = resolve(options.docs)
  const spec = options.spec === undefined ? undefined : await readJson(resolve(options.spec), undefined).catch(() => undefined)
  const context = { brand: options.brand ?? spec?.brand, prefix: options.prefix ?? spec?.prefix }
  const files = await listFiles(docsDir, { extension: '.md' })
  const documents = []
  for (const file of files) documents.push({ file, text: await readFile(join(docsDir, file), 'utf8') })
  const corpus = documents.map((document) => document.text).join('\n')
  const checks = []

  const contamination = makeCheck('contamination', 'the specification carries no exemplar strings')
  if (isExemplarItself(context)) {
    contamination.notes.push(`brand "${context.brand}" / prefix "${context.prefix}" IS the exemplar, so the check is inert here`)
  } else {
    for (const document of documents) {
      for (const hit of findContamination(document.text, context)) {
        fail(contamination, 'the specification describes the customer, not the example',
          `${document.file} contains "${hit.needle}" ${hit.count} time(s): ${hit.context}`,
          `grep -n "${hit.needle}" ${join(docsDir, document.file)}`)
      }
    }
  }
  checks.push(contamination)

  const coverage = makeCheck('literals', 'load-bearing literals are reproduced verbatim')
  if (options.literals === undefined) {
    coverage.notes.push('no --literals given; literal coverage is unchecked')
  } else {
    const index = await readJson(resolve(options.literals))
    // "High value" = a literal the source repeats, or one of a kind a judge can check.
    const wanted = (index.literals ?? []).filter((literal) => HIGH_VALUE.has(literal.kind) && (literal.pages.length > 1 || literal.occurrences > 1))
    const normalisedCorpus = normaliseText(corpus).toLowerCase()
    const missing = wanted.filter((literal) => !normalisedCorpus.includes(normaliseText(literal.value).toLowerCase()))
    const carried = wanted.length - missing.length
    const ratio = wanted.length === 0 ? 1 : carried / wanted.length
    for (const literal of missing.slice(0, 20)) {
      warn(coverage, 'a repeated literal appears in the specification verbatim',
        `"${literal.value}" (${literal.kind}) appears on ${literal.pages.length} source page(s) but in no specification document. A paraphrase of it is unverifiable, and a built site that says something else is indistinguishable from a correct one.`,
        `grep -rn "${literal.value}" ${docsDir}`)
    }
    if (ratio < (options.minCoverage ?? 0.5)) {
      fail(coverage, `the specification carries at least ${Math.round((options.minCoverage ?? 0.5) * 100)}% of the repeated literals`,
        `${carried} of ${wanted.length} (${Math.round(ratio * 100)}%). Below this the specification has stopped describing this customer's site.`)
    }
    coverage.notes.push(`${carried} of ${wanted.length} repeated literal(s) reproduced`)
  }
  checks.push(coverage)

  const placeholders = makeCheck('placeholders', 'no template placeholder survived into the documents')
  for (const document of documents) {
    const unresolved = [...document.text.matchAll(/\{\{[^}]{1,60}\}\}/g)].map((match) => match[0])
    if (unresolved.length > 0) {
      fail(placeholders, 'no unsubstituted placeholder', `${document.file} still contains ${[...new Set(unresolved)].slice(0, 5).join(', ')}`)
    }
    for (const match of document.text.matchAll(/\b(TODO|TBD|FIXME|lorem ipsum|XXX|<insert)\b/gi)) {
      fail(placeholders, 'no draft marker reaches the builder', `${document.file} contains "${match[0]}"`)
    }
  }
  checks.push(placeholders)

  return summarise(checks, { stageId: spec?.stageId, command: META.usage })
}

async function main () {
  const options = parseArgs(OPTIONS, META)
  let report
  try {
    report = await checkSpecLiterals(options)
  } catch (error) {
    report = summarise([fail(makeCheck('runnable', 'the check can run'), 'check-spec-literals is executable', error instanceof Error ? error.message : String(error))], { command: META.usage })
    if (options.out !== undefined) await writeJson(options.out, report)
    process.stderr.write(`${renderFindings(report)}\n`)
    return EXIT.unrunnable
  }
  if (options.out !== undefined) await writeJson(options.out, report)
  if (report.counts.blockers + report.counts.minors > 0) process.stderr.write(`${renderFindings(report)}\n`)
  process.stdout.write(`${JSON.stringify({ ok: report.passed, kind: 'literals-summary', ...report.counts, summary: report.summary })}\n`)
  return exitCodeFor(report)
}

if (isMain(import.meta.url)) await runMain(main)
