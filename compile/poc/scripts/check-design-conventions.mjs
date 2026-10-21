#!/usr/bin/env node
// Gate for the generated design-conventions skill.
//
// The skill is the only design document the builder reads on every task, so a wrong value in it
// propagates into every template, and the failure is invisible: a confidently stated `#4F46E5` that
// no stylesheet ever contained looks exactly like a correct one. The rule that fixes this is
// mechanical - every value ends with its source, or with `[substituted ...]` - and this gate is
// what makes the rule real.

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { isMain, parseArgs, runMain } from './lib/cli.mjs'
import { EXIT, countLines, exitCodeFor, fail, findContamination, makeCheck, renderFindings, summarise, warn } from './lib/checks.mjs'
import { parseColor } from './lib/color.mjs'
import { readJson, writeJson } from './lib/io.mjs'

const REQUIRED_SECTIONS = ['Design direction', 'Brand', 'Typography', 'Layout', 'Components', 'Imagery', 'Accessibility']

const OPTIONS = {
  skill: { describe: 'SKILL.md to check', required: true, placeholder: 'file' },
  tokens: { describe: 'DESIGN-TOKENS.json the values must resolve against', required: true, placeholder: 'file' },
  inventory: { describe: 'COMPONENT-INVENTORY.json', placeholder: 'file' },
  brand: { describe: "The customer's brand, for the contamination check" },
  prefix: { describe: 'The project prefix, for the contamination check' },
  out: { describe: 'CHECKS.json output path', placeholder: 'file' },
  'max-lines': { type: 'number', describe: 'Line cap for the skill', default: 80 },
}

const META = {
  usage: 'node ingest/scripts/check-design-conventions.mjs --skill <file> --tokens <file> [options]',
  description: 'Check the generated design-conventions skill: seven sections, a line cap, every value sourced or marked substituted, every component row accounted for.',
  examples: ['node ingest/scripts/check-design-conventions.mjs --skill runs/r1/out/agent-resources/design-conventions/SKILL.md --tokens runs/r1/design/DESIGN-TOKENS.json'],
}

const SOURCE_SUFFIX = /\[(?:stylesheet:[^\]]+|computed:[^\]]+|design\/[^\]]+|substituted[^\]]*|inventory:[^\]]+|a11y:[^\]]+)\]\s*$/

export async function checkDesignConventions ({ skill, tokens, inventory, brand, prefix, maxLines = 80 }) {
  const text = await readFile(resolve(skill), 'utf8')
  const tokenTable = await readJson(resolve(tokens))
  const componentInventory = inventory === undefined ? undefined : await readJson(resolve(inventory), undefined).catch(() => undefined)
  const checks = []

  // ---- shape ---------------------------------------------------------------------------------
  const shape = makeCheck('shape', 'the skill has the seven sections and fits its budget')
  const headings = [...text.matchAll(/^##\s+(.+)$/gm)].map((match) => match[1].trim())
  for (const section of REQUIRED_SECTIONS) {
    if (!headings.some((heading) => heading.toLowerCase().startsWith(section.toLowerCase()))) {
      fail(shape, 'the skill keeps the seven-section shape', `no "## ${section}" section. The builder reads these by name; a missing one is a question it will answer by inventing.`)
    }
  }
  const lines = countLines(text)
  if (lines > maxLines) {
    fail(shape, `the skill is at most ${maxLines} lines`, `${lines} lines. This file is read on every task, so its length is paid for on every task.`)
  }
  if (!/^---\n[\s\S]*?name:\s*["']?design-conventions/m.test(text)) {
    fail(shape, 'the skill carries its front matter', 'no YAML front matter with `name: design-conventions`; without it Claude Code will not load the skill at all')
  }
  checks.push(shape)

  // ---- sourcing ------------------------------------------------------------------------------
  const sourcing = makeCheck('sourcing', 'every value resolves to evidence or says it was substituted')
  const knownColors = new Set([
    ...Object.values(tokenTable.roles ?? {}).map((role) => normaliseHex(role.value)),
    ...(tokenTable.palette ?? []).map((entry) => normaliseHex(entry.hex)),
    ...(tokenTable.cssVariables ?? []).map((entry) => normaliseHex(parseColor(entry.value)?.hex)),
  ].filter(Boolean))
  const knownFamilies = new Set((tokenTable.fontFamilies ?? []).filter((family) => family.verified).map((family) => family.family.toLowerCase()))
  const knownPx = new Set([
    ...(tokenTable.layout?.breakpoints ?? []).map((entry) => entry.px),
    ...(tokenTable.typeScale ?? []).map((entry) => entry.px),
    ...(tokenTable.radii ?? []).map((entry) => Number.parseFloat(entry.value)),
    tokenTable.layout?.container?.px,
  ].filter((value) => Number.isFinite(value)))

  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line.trim() === '' || line.startsWith('#') || line.startsWith('---')) continue
    const substituted = /\[substituted[^\]]*\]/.test(line)
    const sourced = SOURCE_SUFFIX.test(line.trim()) || substituted

    const hexes = [...line.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((match) => normaliseHex(match[0]))
    for (const hex of hexes) {
      if (substituted) continue
      if (!knownColors.has(hex)) {
        fail(sourcing, 'every colour appears in DESIGN-TOKENS.json or is marked substituted',
          `line ${index + 1}: ${hex} is in no token table. A colour nobody observed, stated as fact, becomes the site's brand colour.`,
          `grep -n "${hex}" ${skill}`)
      } else if (!sourced) {
        warn(sourcing, 'every value line ends with its source', `line ${index + 1}: ${hex} has no [source] suffix`)
      }
    }

    for (const match of line.matchAll(/["']([A-Z][A-Za-z0-9 ]{2,30})["']\s*,\s*(?:system-ui|sans-serif|serif|monospace|-apple-system)/g)) {
      const family = match[1].toLowerCase()
      if (knownFamilies.has(family) || substituted) continue
      fail(sourcing, 'every font family is declared in a captured stylesheet or marked substituted',
        `line ${index + 1}: "${match[1]}" is not a verified family in DESIGN-TOKENS.json. Font families are recoverable only from CSS; naming one that no stylesheet declared states the crawling machine's fallback as the customer's typeface.`,
        `grep -n "${match[1]}" ${skill}`)
    }

    for (const match of line.matchAll(/\b(\d{2,4})px\b/g)) {
      const px = Number(match[1])
      // A line citing a stylesheet line number HAS its evidence; this heuristic is for values with
      // no citation at all. Firing on a sourced value teaches the reader to ignore the check.
      if (substituted || sourced || knownPx.has(px) || px % 4 === 0) continue
      warn(sourcing, 'pixel values trace to a token or a 4px rhythm',
        `line ${index + 1}: ${px}px is neither a recorded token nor on the 4px grid, and the line cites no source`)
    }
  }
  checks.push(sourcing)

  // ---- components ----------------------------------------------------------------------------
  const components = makeCheck('components', 'the Components section accounts for the observed inventory')
  const componentSection = sectionOf(text, 'Components')
  if (componentInventory !== undefined) {
    const observed = (componentInventory.components ?? []).filter((component) => !component.chrome)
    if (observed.length === 0) {
      if (!/design is fully static/i.test(componentSection)) {
        fail(components, 'an empty Components section states that the design is fully static',
          'the inventory found no non-chrome component, so the section must contain the literal phrase "design is fully static" and name the files inspected. An empty section is indistinguishable from an unwritten one.')
      }
    } else {
      const missing = observed.filter((component) => !new RegExp(component.component.replace(/-/g, '[- ]?'), 'i').test(componentSection))
      if (missing.length > 0) {
        warn(components, 'every observed component is named or explained',
          `the inventory observed ${missing.map((component) => component.component).join(', ')} but the Components section does not mention them`)
      }
      for (const component of observed) {
        if (component.behaviour !== 'not observed') continue
        // Only the component's OWN bullet counts. Scanning the whole section matches "a disclosure
        // button that opens a mega panel" against the `button` row and reports a false blocker for
        // a sentence describing the navigation - which the prober did drive.
        const ownBullet = bulletFor(componentSection, component.component)
        if (ownBullet !== undefined && /\b(opens|toggles|advances|expands|switches|collapses)\b/i.test(ownBullet)) {
          fail(components, 'no behaviour is claimed that the prober did not observe',
            `"${component.component}" is described as working ("${ownBullet.trim().slice(0, 100)}"), but the interaction probe recorded "not observed" for it. A false "it works" costs a downstream fix loop chasing something that was never broken.`)
        }
      }
    }
  } else {
    components.notes.push('no --inventory given; component claims are unchecked')
  }
  checks.push(components)

  // ---- contamination --------------------------------------------------------------------------
  const contamination = makeCheck('contamination', 'the skill describes this design, not the exemplar')
  for (const hit of findContamination(text, { brand, prefix })) {
    fail(contamination, 'no exemplar strings in the design skill',
      `"${hit.needle}" appears ${hit.count} time(s): ${hit.context}. The prompt ships the benchmark's SKILL.md as a section skeleton only; its values are never the answer.`,
      `grep -n "${hit.needle}" ${skill}`)
  }
  checks.push(contamination)

  return summarise(checks, { command: META.usage })
}

/**
 * The body of one `##` section.
 *
 * Walked line by line, for the same reason check-acceptance walks its section: the obvious
 * `(?=\n##|$)` lookahead under the `m` flag ends the match at the first line break, which returns
 * an empty section and makes every "is this component described?" question answer no.
 */
function sectionOf (text, heading) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) => new RegExp(`^##[ \\t]+${heading}\\b`, 'i').test(line))
  if (start === -1) return ''
  const body = []
  for (const line of lines.slice(start + 1)) {
    if (/^##[ \t]+\S/.test(line)) break
    body.push(line)
  }
  return body.join('\n')
}

/** The bullet whose bolded lead-in names this component, if there is one. */
function bulletFor (section, component) {
  const words = component.split('-').filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const pattern = new RegExp(`^\\s*[-*]\\s+\\*\\*[^*]*${words.join('[^*]*')}[^*]*\\*\\*`, 'i')
  return section.split(/\r?\n/).find((line) => pattern.test(line))
}

function normaliseHex (value) {
  if (typeof value !== 'string') return undefined
  const parsed = parseColor(value)
  return parsed?.hex
}

async function main () {
  const options = parseArgs(OPTIONS, META)
  let report
  try {
    report = await checkDesignConventions(options)
  } catch (error) {
    report = summarise([fail(makeCheck('runnable', 'the check can run'), 'check-design-conventions is executable', error instanceof Error ? error.message : String(error))], { command: META.usage })
    if (options.out !== undefined) await writeJson(options.out, report)
    process.stderr.write(`${renderFindings(report)}\n`)
    return EXIT.unrunnable
  }
  if (options.out !== undefined) await writeJson(options.out, report)
  if (report.counts.blockers + report.counts.minors > 0) process.stderr.write(`${renderFindings(report)}\n`)
  process.stdout.write(`${JSON.stringify({ ok: report.passed, kind: 'design-conventions-summary', ...report.counts, summary: report.summary })}\n`)
  return exitCodeFor(report)
}

if (isMain(import.meta.url)) await runMain(main)
