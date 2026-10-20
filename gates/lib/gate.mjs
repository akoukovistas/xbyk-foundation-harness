// The shared gate harness: argument parsing, check dispatch, the gate JSON of
// ingest/BUILD-RESOURCES-CONTRACT.md section 5, and the exit codes of section 10.
//
//   node verify/gates/<gate>.mjs --spec <stage-spec.resolved.json> --workspace <path>
//                                --out <gate-json path> [--only <check>] [--log <path>] [--minor]
//
// Exit codes: 0 passed, 1 at least one blocker finding, 2 the gate itself failed to run.
//
// `--minor` downgrades this gate's blockers to `minor` for stages whose manifest lists the gate in
// `MinorGates` (the plan makes codegen freshness a warning for stages 03 and 06). It is an extension
// to the contract's documented flags; see claude-local-artifacts/research/contract-issues-stages.md.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

export const OPTIONS = {
  spec: { type: 'string' },
  workspace: { type: 'string' },
  out: { type: 'string' },
  only: { type: 'string' },
  log: { type: 'string' },
  minor: { type: 'boolean', default: false },
  help: { type: 'boolean', default: false },
};

export function parseGateArgs(argv, extra = {}) {
  const { values } = parseArgs({ args: argv, options: { ...OPTIONS, ...extra }, allowPositionals: false });
  return values;
}

/** A finding in the shape the contract's section 5 (and the judge's findings) use. */
export function finding({ requirement, severity = 'blocker', evidence, reproduce = null }) {
  const shaped = { requirement, severity, evidence };
  if (reproduce) shaped.reproduce = reproduce;
  return shaped;
}

/**
 * The acceptance items of this spec that a given gate and check grade.
 *
 * A gate's check id is matched against the acceptance item's `check` expression, which the spec writer
 * fills with a machine-readable hint such as `routeKeys(AcmeWeb)`. `gateId` may be a list, because the
 * schema's `acceptance[].gate` enum has no `e2e-lint` value and a spec therefore files those items
 * under `unit`; the lint gate looks under both. See contract-issues-stages.md.
 */
export function acceptanceFor(spec, gateId, checkId) {
  const wanted = Array.isArray(gateId) ? gateId : [gateId];
  return (spec.acceptance ?? []).filter(
    (item) => wanted.includes(item.gate) && typeof item.check === 'string' && item.check.includes(checkId),
  );
}

/**
 * What a finding should call itself: the acceptance id when exactly one applies, else the short
 * requirement sentence the gate provides.
 */
export function requirementFor(spec, gateId, checkId, sentence) {
  const matches = acceptanceFor(spec, gateId, checkId);
  return matches.length === 1 ? matches[0].id : sentence;
}

/** The severity the spec asks for, defaulting to blocker. */
export function severityFor(spec, gateId, checkId, fallback = 'blocker') {
  const matches = acceptanceFor(spec, gateId, checkId);
  return matches.length === 1 ? matches[0].severity : fallback;
}

export async function loadSpec(specPath) {
  const text = await readFile(specPath, 'utf8');
  return JSON.parse(text);
}

/**
 * Run a gate.
 *
 * @param {object} options
 * @param {string} options.gate           gate id, as it appears in stages.psd1 and in the gate JSON
 * @param {string[]} options.argv         process.argv.slice(2)
 * @param {Array<{id: string, requirement: string, run: (ctx) => Promise<object[]>|object[]}>} options.checks
 * @param {object} [options.options]  extra command-line options this gate accepts, in parseArgs shape
 * @returns {Promise<{result: object, exitCode: number}>}
 */
export async function runGate({ gate, argv, checks, options = {} }) {
  const startedAt = new Date().toISOString();
  let values;
  try {
    values = parseGateArgs(argv, options);
  } catch (error) {
    return failedToRun({ gate, startedAt, out: null, logPath: null, error, command: commandOf(gate, argv) });
  }

  const command = commandOf(gate, argv);
  const logLines = [];
  const log = (line) => {
    logLines.push(line);
  };

  if (!values.spec || !values.workspace) {
    return failedToRun({
      gate,
      startedAt,
      out: values.out ?? null,
      logPath: values.log ?? null,
      command,
      logLines,
      error: new Error('--spec and --workspace are both required.'),
    });
  }

  let spec;
  let findings = [];
  let stageId = null;
  try {
    spec = await loadSpec(values.spec);
    stageId = spec.stageId ?? null;
    const selected = values.only ? checks.filter((check) => check.id === values.only) : checks;
    if (values.only && selected.length === 0) {
      throw new Error(`--only '${values.only}': no such check. Known: ${checks.map((c) => c.id).join(', ')}.`);
    }
    const ctx = { spec, workspace: path.resolve(values.workspace), specPath: path.resolve(values.spec), values, log };
    for (const check of selected) {
      const produced = (await check.run(ctx)) ?? [];
      for (const item of produced) {
        findings.push({ ...item, check: check.id });
      }
    }
  } catch (error) {
    return failedToRun({
      gate,
      stageId,
      startedAt,
      out: values.out ?? null,
      logPath: values.log ?? null,
      command,
      logLines,
      error,
    });
  }

  if (values.minor) {
    findings = findings.map((item) => (item.severity === 'blocker' ? { ...item, severity: 'minor' } : item));
  }

  const passed = !findings.some((item) => item.severity === 'blocker');
  const result = {
    gate,
    stageId,
    startedAt,
    finishedAt: new Date().toISOString(),
    passed,
    command,
    logPath: values.log ?? null,
    findings,
  };
  await emit(result, values.out ?? null, values.log ?? null, logLines);
  return { result, exitCode: passed ? 0 : 1 };
}

function commandOf(gate, argv) {
  return `node verify/gates/${gate === 'ci-xml' ? 'ci-repo' : gate}.mjs ${argv.join(' ')}`.trim();
}

async function failedToRun({ gate, stageId = null, startedAt, out, logPath, command, logLines = [], error }) {
  const result = {
    gate,
    stageId,
    startedAt,
    finishedAt: new Date().toISOString(),
    passed: false,
    command,
    logPath: logPath ?? null,
    findings: [
      finding({
        requirement: `gate ${gate} executable`,
        severity: 'blocker',
        evidence: `${error?.message ?? error}${error?.stack ? `\n${error.stack.split('\n').slice(1, 4).join('\n')}` : ''}`,
        reproduce: command,
      }),
    ],
  };
  await emit(result, out, logPath, [...logLines, String(error?.stack ?? error)]);
  return { result, exitCode: 2 };
}

async function emit(result, out, logPath, logLines) {
  const json = `${JSON.stringify(result, null, 2)}\n`;
  // The contract says the JSON goes to stdout as well as to --out. XBYK_GATE_QUIET exists so the unit
  // tests, which call runGate directly a few dozen times, do not bury their own output in it.
  if (!process.env.XBYK_GATE_QUIET) process.stdout.write(json);
  if (out) {
    await mkdir(path.dirname(path.resolve(out)), { recursive: true });
    await writeFile(out, json, 'utf8');
  }
  if (logPath && logLines.length > 0) {
    await mkdir(path.dirname(path.resolve(logPath)), { recursive: true });
    await writeFile(logPath, `${logLines.join('\n')}\n`, 'utf8');
  }
}

/** True when this module is the program node was asked to run, rather than an import from a test. */
export function isMain(importMetaUrl) {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return path.resolve(fileURLToPath(importMetaUrl)) === path.resolve(entry);
  } catch {
    return false;
  }
}

/** Wire a gate module up as a command-line program. */
export async function main(definition) {
  const { exitCode } = await runGate({ ...definition, argv: process.argv.slice(2) });
  process.exitCode = exitCode;
}
