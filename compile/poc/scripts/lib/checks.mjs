// Shared shapes for the ingest preflight checks.
//
// Every checker produces the same finding shape the harness gate JSON uses
// (BUILD-RESOURCES-CONTRACT.md section 5), so a preflight failure and a gate failure read the same
// way in a report and compose into the same fix prompt: requirement, evidence, reproduce. No
// checker ever suggests a fix - the benchmark's judge rule, for the same reason: a suggested fix is
// usually wrong and always anchors whoever reads it.

export const EXIT = { pass: 0, blocker: 1, unrunnable: 2 }

/**
 * Strings that only exist because the exemplar exists. A generated specification containing one of
 * these copied the benchmark instead of describing the customer - the single most damaging failure
 * mode of a prompt that ships an example, and invisible to every other check because the result is
 * well-formed, internally consistent and completely wrong.
 */
export const EXEMPLAR_STRINGS = [
  'AMC', 'Averon', 'averonmotor', 'Manrope', 'Aurora EV', 'Zenith EV', 'Vega EV', 'Verge HX',
  'Solstice HX', 'BladeCore', 'SuperHX', 'e-Frame', 'Anna Kovač', 'Anna Kovac', 'Aiko Tanaka',
  'Haruto Sato', 'Marta Reyes', 'Lin Wei', 'Chen Hao', 'horizon series', 'meridian series',
  '#B63A16', '#8C2D11', '#F2A83A', '#14243A', '#E7EAF0', '#F6F7F9', 'copper-press',
  'Star-bound', 'Starbound', 'starbound',
]

/** Exemplar strings that are ordinary English and only count as contamination in code-name shape. */
export const EXEMPLAR_WORD_BOUNDARY = new Set(['AMC', 'Averon', 'Manrope', 'horizon series', 'meridian series'])

export function makeFinding (requirement, severity, evidence, reproduce) {
  return { requirement, severity, evidence, ...(reproduce === undefined ? {} : { reproduce }) }
}

export function makeCheck (id, name) {
  return { id, name, passed: true, findings: [], notes: [] }
}

export function fail (check, requirement, evidence, reproduce, severity = 'blocker') {
  check.findings.push(makeFinding(requirement, severity, evidence, reproduce))
  if (severity === 'blocker') check.passed = false
  return check
}

export function warn (check, requirement, evidence, reproduce) {
  return fail(check, requirement, evidence, reproduce, 'minor')
}

/** Roll a list of checks into the report the gate JSON and the exit code are read from. */
export function summarise (checks, { stageId, command } = {}) {
  const blockers = checks.flatMap((check) => check.findings.filter((finding) => finding.severity === 'blocker'))
  const minors = checks.flatMap((check) => check.findings.filter((finding) => finding.severity === 'minor'))
  return {
    schemaVersion: 1,
    kind: 'checks',
    stageId,
    command,
    checkedAt: new Date().toISOString(),
    passed: blockers.length === 0,
    counts: { checks: checks.length, blockers: blockers.length, minors: minors.length },
    checks,
    summary: blockers.length === 0
      ? `${checks.length} check(s) passed${minors.length === 0 ? '' : ` with ${minors.length} minor finding(s)`}`
      : `${blockers.length} blocker finding(s) across ${checks.filter((check) => !check.passed).length} check(s)`,
  }
}

export function exitCodeFor (report) {
  return report.passed ? EXIT.pass : EXIT.blocker
}

/** Human-readable one-liner per finding, for stderr. */
export function renderFindings (report) {
  const lines = []
  for (const check of report.checks) {
    for (const finding of check.findings) {
      lines.push(`${finding.severity === 'blocker' ? 'BLOCKER' : 'minor  '} [${check.id}] ${finding.requirement}: ${finding.evidence}`)
    }
  }
  return lines.join('\n')
}

/**
 * Find exemplar contamination in text.
 * @param {string} text
 * @param {{ brand?: string, prefix?: string }} [context] the spec's own brand; when the brand IS the
 *   exemplar (the golden fixture), its strings are not contamination
 */
export function findContamination (text, context = {}) {
  const brand = (context.brand ?? '').toLowerCase()
  const prefix = (context.prefix ?? '').toLowerCase()
  // When the specification IS the exemplar - the golden fixture - every string in it is the
  // exemplar's by definition and the check has nothing to say. Half-skipping (allowing "Averon"
  // but flagging "averonmotor.com") is the worst of both: it reports the fixture as contaminated
  // by itself, which trains whoever reads the output to ignore this check.
  if (isExemplarItself(context)) return []
  const hits = []
  for (const needle of EXEMPLAR_STRINGS) {
    const lower = needle.toLowerCase()
    if (brand !== '' && (brand.includes(lower) || lower.includes(brand))) continue
    if (prefix !== '' && lower === prefix) continue
    const pattern = EXEMPLAR_WORD_BOUNDARY.has(needle)
      ? new RegExp(`\\b${escapeRegExp(needle)}\\b`, 'g')
      : new RegExp(escapeRegExp(needle), 'gi')
    const matches = [...text.matchAll(pattern)]
    if (matches.length === 0) continue
    hits.push({ needle, count: matches.length, firstAt: matches[0].index, context: excerpt(text, matches[0].index) })
  }
  return hits
}

/** True when this specification describes the benchmark exemplar rather than a customer. */
export function isExemplarItself (context = {}) {
  return String(context.prefix ?? '') === 'AMC' || /averon/i.test(String(context.brand ?? ''))
}

function excerpt (text, index, radius = 60) {
  const start = Math.max(0, index - radius)
  return `${start > 0 ? '…' : ''}${text.slice(start, index + radius).replace(/\s+/g, ' ')}${index + radius < text.length ? '…' : ''}`
}

export function escapeRegExp (value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function countLines (text) {
  return text.split(/\r?\n/).length
}
