#!/usr/bin/env node
// Stands in for the Claude Code CLI in a dry run, so the whole pipeline can be exercised for $0. Port of the POC's
// scripts/stubs/claude-stub.ps1 with the same contract: it reads the prompt from stdin, writes
// .harness/stub-<sessionId>.log in the working directory, appends a line to docs/stub-progress.md (a real working-tree
// change to commit) and emits the same stream-json line sequence the real CLI does. Plain Node, no dependencies.
//
// Behaviour is steered by environment variables the harness sets on the child process only:
//   CLAUDE_STUB_MODE      success (default) | budget | error | idle | timeout | ratelimit
//                         (ratelimit fails a fresh --session-id run with a rate_limit_event and succeeds when the
//                         harness comes back with --resume)
//   CLAUDE_STUB_ROLE      builder (default) | judge
//   CLAUDE_STUB_JUDGE_IDS comma-separated acceptance ids the judge verdict must cover
//   CLAUDE_STUB_COST      simulated total_cost_usd (default 0.42)
// In 'idle' it emits nothing and sleeps, so the harness idle watchdog fires; in 'timeout' it keeps emitting, so only
// the wall-clock timeout can stop it. A --max-budget-usd below the simulated cost ends the run as budget_exhausted
// with exit 1, as the real CLI does.
//
//   echo do the thing | node stub/claude-stub.mjs -p --session-id 0000... --output-format stream-json --verbose
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const EOL = os.EOL;
const argv = process.argv.slice(2);

// PowerShell's -ne and -contains compare strings without regard to case.
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

function argumentValue(name, fallback = '') {
  for (let index = 0; index < argv.length; index++) {
    if (!same(argv[index], name)) continue;
    if (index + 1 < argv.length) return argv[index + 1];
  }
  return fallback;
}

// [double] '<text>': blank is 0, anything that is not a number stops the stub as the cast would.
function toDouble(text, name) {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  const value = Number(trimmed);
  if (Number.isNaN(value)) throw new Error(`Cannot convert value "${text}" to type "System.Double" (${name}).`);
  return value;
}

// ---- ConvertTo-Json (Newtonsoft) for the few shapes the stub writes ----

function quote(text) {
  let out = '"';
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 0x22) out += '\\"';
    else if (code === 0x5c) out += '\\\\';
    else if (code === 0x08) out += '\\b';
    else if (code === 0x09) out += '\\t';
    else if (code === 0x0a) out += '\\n';
    else if (code === 0x0c) out += '\\f';
    else if (code === 0x0d) out += '\\r';
    else if (code < 0x20 || code === 0x85 || code === 0x2028 || code === 0x2029) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += text[index];
  }
  return `${out}"`;
}

/** A [double] as Newtonsoft writes it: ToString("R"), with '.0' when that reads as an integer. */
class Double {
  constructor(value) {
    this.value = value;
  }
  toString() {
    const value = this.value;
    if (!Number.isFinite(value)) return quote(Number.isNaN(value) ? 'NaN' : value > 0 ? 'Infinity' : '-Infinity');
    if (value === 0) return Object.is(value, -0) ? '-0.0' : '0.0';
    const sign = value < 0 ? '-' : '';
    const [mantissa, exponentText] = Math.abs(value).toExponential().split('e');
    const digits = mantissa.replace('.', '');
    const exponent = Number(exponentText);
    if (exponent >= 17 || exponent < -4) {
      const scientific = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
      return `${sign}${scientific}E${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
    }
    if (exponent < 0) return `${sign}0.${'0'.repeat(-exponent - 1)}${digits}`;
    const whole = digits.slice(0, exponent + 1).padEnd(exponent + 1, '0');
    const fraction = digits.slice(exponent + 1);
    return `${sign}${whole}.${fraction || '0'}`;
  }
}

function toJson(value, indent = null, prefix = '') {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return quote(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (value instanceof Double) return value.toString();
  const inner = indent === null ? '' : prefix + indent;
  const join = (items, open, close) => {
    if (items.length === 0) return open + close;
    if (indent === null) return `${open}${items.join(',')}${close}`;
    return `${open}${EOL}${items.map((item) => inner + item).join(`,${EOL}`)}${EOL}${prefix}${close}`;
  };
  if (Array.isArray(value)) return join(value.map((item) => toJson(item, indent, inner)), '[', ']');
  const colon = indent === null ? ':' : ': ';
  return join(Object.entries(value).map(([key, item]) => `${quote(key)}${colon}${toJson(item, indent, inner)}`), '{', '}');
}

function writeStreamLine(record) {
  process.stdout.write(toJson(record) + EOL);
}

// DateTimeOffset.UtcNow.ToString('o'): seven fractional digits and an explicit +00:00 offset.
const roundTripNow = () => new Date().toISOString().replace(/Z$/, '0000+00:00');

// ---- the run ----

// A resumed session keeps its id, as the real CLI does.
const isResume = argv.some((arg) => same(arg, '--resume'));
const sessionId = argumentValue('--session-id', argumentValue('--resume', randomUUID()));
const model = argumentValue('--model', 'opus');
const maxBudgetUsd = toDouble(argumentValue('--max-budget-usd', '0'), '--max-budget-usd');
const mode = process.env.CLAUDE_STUB_MODE || 'success';
const role = process.env.CLAUDE_STUB_ROLE || 'builder';
const simulatedCost = process.env.CLAUDE_STUB_COST ? toDouble(process.env.CLAUDE_STUB_COST, 'CLAUDE_STUB_COST') : 0.42;

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

const promptBody = await readStdin();
const cwd = process.cwd();

const harnessDirectory = path.join(cwd, '.harness');
mkdirSync(harnessDirectory, { recursive: true });
const logPath = path.join(harnessDirectory, `stub-${sessionId}.log`);
// Set-Content: one line per item, UTF-8 without a BOM. promptBytes is the prompt's length in UTF-16 units, as the POC's
// $promptBody.Length counts.
writeFileSync(logPath, [
  `stub session ${sessionId}`,
  `at            ${roundTripNow()}`,
  `cwd           ${cwd}`,
  `mode          ${mode}`,
  `role          ${role}`,
  `arguments     ${argv.join(' ')}`,
  `promptBytes   ${promptBody.length}`,
  '--- prompt ---',
  promptBody,
].map((line) => line + EOL).join(''), 'utf8');

if (mode === 'idle') {
  // No output at all: the harness idle watchdog is what must stop this.
  await sleep(3600 * 1000);
  process.exit(0);
}

writeStreamLine({ type: 'system', subtype: 'init', session_id: sessionId, model, cwd, tools: ['Read', 'Write', 'Edit', 'Bash'] });

if (mode === 'timeout') {
  // Keeps the stream alive so only the wall-clock timeout can end the run.
  for (;;) {
    writeStreamLine({ type: 'stream_event', session_id: sessionId, event: { type: 'ping' } });
    await sleep(5000);
  }
}

for (const chunk of ['Reading the stage inputs under build_resources/.', 'Planning the work package.', 'Applying changes in the workspace.']) {
  writeStreamLine({ type: 'assistant', session_id: sessionId, message: { role: 'assistant', content: [{ type: 'text', text: chunk }] } });
  await sleep(120);
}

// One plausible edit, so the pipeline sees a real working-tree change to commit. The header names the POC stub on
// purpose: the workspace a dry run commits stays byte-identical to the POC's.
const progressPath = path.join(cwd, 'docs', 'stub-progress.md');
mkdirSync(path.dirname(progressPath), { recursive: true });
if (!existsSync(progressPath) || !statSync(progressPath).isFile()) {
  writeFileSync(progressPath, `# Dry-run progress\n\nEvery line below was written by scripts/stubs/claude-stub.ps1, not by a model.\n${EOL}`, 'utf8');
}
appendFileSync(progressPath, `- ${roundTripNow()} session ${sessionId} (${role}, ${model})${EOL}`, 'utf8');

let resultText = `Stub run complete. Touched docs/stub-progress.md. Log: ${logPath}`;
if (role === 'judge') {
  // -split '[,;\s]+' with .NET's \s (Char.IsWhiteSpace: adds U+0085 to JavaScript's set and leaves out U+FEFF).
  let ids = (process.env.CLAUDE_STUB_JUDGE_IDS ?? '')
    .split(/[,;\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/)
    .filter(Boolean);
  if (ids.length === 0) {
    // Sort-Object -Unique: ordered and de-duplicated without regard to case.
    const found = [...promptBody.matchAll(/A-0[2-7]-[0-9]{2}/g)].map((match) => match[0]);
    ids = [...new Set(found)].sort((a, b) => a.localeCompare(b, 'en-US', { sensitivity: 'accent' }));
  }
  const verdict = {
    verdict: 'pass',
    // The POC's text, kept so judge records compare equal to the parity goldens.
    summary: 'Stubbed verdict from scripts/stubs/claude-stub.ps1. No file was inspected.',
    findings: [],
    checkedRequirements: ids.map((id) => ({ id, requirement: `stubbed check for ${id}`, status: 'met' })),
  };
  resultText = toJson(verdict, '  ');
}

let isError = false;
let terminalReason = 'completed';
let exitCode = 0;
if (mode === 'error') {
  isError = true;
  terminalReason = 'error';
  resultText = 'API Error: 500 internal server error (simulated by the stub).';
  exitCode = 1;
}
if (mode === 'ratelimit' && !isResume) {
  // First attempt hits the account limit; the harness must back off and resume this session.
  writeStreamLine({ type: 'rate_limit_event', session_id: sessionId, rate_limit_info: { status: 'rejected' } });
  isError = true;
  terminalReason = 'error';
  resultText = "You've hit your session limit · resets 12:50am (simulated by the stub).";
  exitCode = 1;
}
if (mode === 'budget' || (maxBudgetUsd > 0 && simulatedCost > maxBudgetUsd)) {
  terminalReason = 'budget_exhausted';
  exitCode = 1;
}

// The real CLI's result text is also its final assistant message; readers that assemble the whole answer rely on that.
writeStreamLine({ type: 'assistant', session_id: sessionId, message: { role: 'assistant', content: [{ type: 'text', text: resultText }] } });
writeStreamLine({
  type: 'result',
  subtype: isError ? 'error' : 'success',
  session_id: sessionId,
  is_error: isError,
  terminal_reason: terminalReason,
  stop_reason: 'end_turn',
  num_turns: 3,
  duration_ms: 1200,
  duration_api_ms: 900,
  total_cost_usd: new Double(simulatedCost),
  permission_denials: [],
  usage: { input_tokens: 1200, output_tokens: 340, cache_creation_input_tokens: 800, cache_read_input_tokens: 4200 },
  result: resultText,
});

// Like the POC stub it streams whatever --output-format asked for; the harness parses either shape.
process.exitCode = exitCode;
