// Invoke-ClaudeHeadless, the argument lists and the Node stub. The stub runs in every mode the POC's stub has, and
// each run is classified as the POC classified the same mode (parity/goldens/*.json, journal wp-end events). The
// argument lists are compared with the POC's own, recorded from its stub logs in the goldens' claudeCalls.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { builderArguments, collectAllowedTools, judgeArguments, reviewArguments } from '../../src/claude/arguments.ts';
import {
  assertClaudeAllowed, buildClaudeArguments, ClaudeInCiError, claudeChildEnv, claudeCommand, copySessionTranscript, getClaudeRunOutcome,
  getClaudeVersion, invokeClaudeHeadless, isStubCommand, splitCommandLine, STUB_PATH, transcriptWarning, type ClaudeRunOptions,
} from '../../src/claude/runner.ts';
import { getClaudeResultText } from '../../src/claude/result.ts';
import { isProcessAlive, killTree } from '../../src/core/proc.ts';
import { Tokeniser } from '../../tools/parity/normalise.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const quiet = { warn: () => {} };
let root = '';

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kfb-runner-'));
});
after(async () => {
  await rm(root, { recursive: true, force: true });
});

interface GoldenCall {
  session: string;
  role: string;
  mode: string;
  arguments: string;
}

interface Golden {
  claudeCalls: GoldenCall[];
  journal: { event: string; workPackageId?: string; terminalStateClass?: string }[];
}

function readGolden(scenario: string): Golden {
  return JSON.parse(readFileSync(path.join(REPO, 'parity', 'goldens', `${scenario}.json`), 'utf8')) as Golden;
}

const readTemplate = (name: string) => JSON.parse(readFileSync(path.join(REPO, 'agent-resources', name), 'utf8')) as unknown;

// The goldens were recorded on Windows; compare paths without regard to the separator so the test passes on macOS.
const slashes = (text: string) => text.replace(/\\/g, '/');

describe('argument lists against the POC (parity goldens)', () => {
  // The dry-run profile: stage 02-brochure_site, seven work packages at 0.5 USD each.
  const stage = '02-brochure_site';
  const workPackages = ['02.1', '02.2', '02.3', '02.4-1', '02.4-2', '02.4-3', '02.5'];
  const runDir = path.join(path.parse(process.cwd()).root, 'kfb-parity', 'run');
  const workspaceDir = path.join(path.parse(process.cwd()).root, 'kfb-parity', 'ws');
  // Allowed tools as the POC derives them from the workspace it generated from these templates.
  const allowedTools = collectAllowedTools(readTemplate('settings.json.template'), readTemplate('mcp.json.template'));
  const verdictSchema = '{\n  "type": "object"\n}';

  function builderCall(tokens: Tokeniser, workPackageId: string, attempt: number, sessionId: string, resume: boolean): string {
    const argumentList = builderArguments({
      model: 'opus',
      effort: 'high',
      maxBudgetUsd: 0.5,
      mcpConfigPath: path.join(workspaceDir, '.harness', 'mcp-servers.json'),
      allowedTools,
      buildResourcesPath: path.join(runDir, 'stages', stage, 'build_resources'),
      resumeSessionId: resume ? sessionId : null,
    });
    const full = buildClaudeArguments(argumentList, {
      outputFormat: 'stream-json',
      sessionId: resume ? null : sessionId,
      debugFile: path.join(runDir, 'evidence', stage, `builder-${workPackageId}-${attempt}.debug.log`),
    });
    return tokens.text(full.join(' '));
  }

  function judgeCall(tokens: Tokeniser, sessionId: string): string {
    const argumentList = judgeArguments({ kind: 'static', verdictSchema, model: 'opus', effort: 'medium', maxBudgetUsd: 1 });
    const full = buildClaudeArguments(argumentList, {
      outputFormat: 'stream-json',
      sessionId,
      debugFile: path.join(runDir, 'evidence', stage, 'judge-static-1.debug.log'),
    });
    // The stub log is line based, so the golden holds the arguments up to the schema's first line break.
    return tokens.text(full.join(' ')).split(/\r?\n/)[0];
  }

  // scenario -> the attempt whose arguments the stub log kept (a resumed session overwrites its log), and whether it resumed.
  const scenarios: Record<string, { attempt: number; resume: boolean; workPackages: string[]; judge: boolean }> = {
    success: { attempt: 1, resume: false, workPackages, judge: true },
    budget: { attempt: 1, resume: false, workPackages: ['02.1'], judge: false },
    error: { attempt: 4, resume: true, workPackages: ['02.1'], judge: false },
    ratelimit: { attempt: 2, resume: true, workPackages, judge: true },
  };

  for (const [scenario, plan] of Object.entries(scenarios)) {
    test(`builds the ${scenario} scenario's builder and judge arguments as the POC did`, () => {
      const tokens = new Tokeniser({ runDir, workspaceDir, harnessRoot: path.join(path.parse(process.cwd()).root, 'kfb-parity', 'harness'), exitCode: 0 });
      const expected = new Map(readGolden(scenario).claudeCalls.map((call) => [call.session, slashes(call.arguments)]));
      const actual = new Map<string, string>();
      for (const workPackageId of plan.workPackages) {
        const sessionId = randomUUID();
        tokens.nameSession(sessionId, `${workPackageId}#1`);
        actual.set(`<session:${workPackageId}#1>`, slashes(builderCall(tokens, workPackageId, plan.attempt, sessionId, plan.resume)));
      }
      if (plan.judge) {
        const sessionId = randomUUID();
        tokens.nameSession(sessionId, 'judge-static#1');
        actual.set('<session:judge-static#1>', slashes(judgeCall(tokens, sessionId)));
      }
      assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
      for (const [session, line] of actual) assert.equal(line, expected.get(session), session);
    });
  }

  test('passes the argument vector through the runner to the stub unchanged', async () => {
    const workspace = path.join(root, 'argv');
    await mkdir(workspace, { recursive: true });
    const promptFile = path.join(workspace, 'prompt.md');
    await writeFile(promptFile, 'brief', 'utf8');
    const sessionId = randomUUID();
    const argumentList = builderArguments({ maxBudgetUsd: 0.5, allowedTools, buildResourcesPath: 'C:\\with space\\build_resources' });
    await invokeClaudeHeadless({
      workspacePath: workspace, promptFile, argumentList, timeoutMinutes: 1, outputBaseName: 'builder-02.1-1', sessionId,
      outputFormat: 'stream-json', dryRun: true, env: { CLAUDE_STUB_MODE: 'success' }, ...quiet,
    });
    const log = await readFile(path.join(workspace, '.harness', `stub-${sessionId}.log`), 'utf8');
    const line = /^arguments {5}(.*)$/m.exec(log)?.[1];
    assert.equal(line, buildClaudeArguments(argumentList, { outputFormat: 'stream-json', sessionId }).join(' '));
  });

  test('collects the allowed tools once each, without regard to case, then the MCP servers and the two defaults', () => {
    const settings = { permissions: { allow: ['Bash(git:*)', 'bash(GIT:*)', '', 'mcp__playwright'] } };
    assert.deepEqual(collectAllowedTools(settings, { mcpServers: { 'xperience-management-mcp': {}, 'kentico-docs-mcp': {} } }), [
      'Bash(git:*)', 'mcp__playwright', 'mcp__xperience-management-mcp', 'mcp__kentico-docs-mcp', 'mcp__claude_ai_Kentico_Docs_MCP',
    ]);
    assert.deepEqual(collectAllowedTools(null, null), ['mcp__claude_ai_Kentico_Docs_MCP', 'mcp__playwright']);
  });

  test('drops --resume and --fork-session from a best-practice review and resumes the session', () => {
    const args = builderArguments({ resumeSessionId: 'old', forkSession: true, fallbackModel: null });
    assert.deepEqual(reviewArguments(args, 'new').slice(-4), ['--autocompact', 'auto', '--resume', 'new']);
  });
});

describe('Invoke-ClaudeHeadless with the stub', { concurrency: true }, () => {
  let counter = 0;

  async function runStub(mode: string, overrides: Partial<ClaudeRunOptions> = {}, extraEnv: Record<string, string> = {}) {
    const workspace = path.join(root, `ws-${++counter}`);
    await mkdir(workspace, { recursive: true });
    const promptFile = path.join(workspace, 'prompt.md');
    await writeFile(promptFile, '\uFEFFBuild A-02-01 and A-02-03 \u2014 caf\u00e9 \u2192 done', 'utf8');
    const warnings: string[] = [];
    const run = await invokeClaudeHeadless({
      workspacePath: workspace,
      promptFile,
      argumentList: ['-p', '--model', 'opus', '--max-budget-usd', '0.5'],
      timeoutMinutes: 1,
      outputBaseName: 'builder-02.1-1',
      evidencePath: path.join(workspace, 'evidence'),
      sessionId: randomUUID(),
      outputFormat: 'stream-json',
      dryRun: true,
      env: { CLAUDE_STUB_MODE: mode, CLAUDE_STUB_ROLE: 'builder', CLAUDE_STUB_JUDGE_IDS: '', CLAUDE_STUB_COST: '', ...extraEnv },
      warn: (message) => warnings.push(message),
      ...overrides,
    });
    const outcome = await getClaudeRunOutcome(run, { maxBudgetUsd: 0.5, ...quiet });
    return { run, outcome, workspace, warnings };
  }

  // The classes the POC recorded for work package 02.1 in each scenario, in attempt order.
  function goldenClasses(scenario: string): string[] {
    return readGolden(scenario).journal
      .filter((event) => event.event === 'wp-end' && event.workPackageId === '02.1')
      .map((event) => String(event.terminalStateClass));
  }

  const scenarioEnv: Record<string, Record<string, string>> = {
    success: {},
    budget: { CLAUDE_STUB_COST: '9.99' },
    error: { CLAUDE_STUB_MODE: 'error' },
    ratelimit: { CLAUDE_STUB_MODE: 'ratelimit' },
  };

  for (const [scenario, env] of Object.entries(scenarioEnv)) {
    test(`classifies the ${scenario} scenario's attempts as the POC did`, async () => {
      const expected = goldenClasses(scenario);
      assert.ok(expected.length > 0);
      const actual: string[] = [];
      let sessionId: string = randomUUID();
      for (let attempt = 1; attempt <= expected.length; attempt++) {
        // A retry resumes the session: --resume carries the id, so no --session-id.
        const argumentList = ['-p', '--max-budget-usd', '0.5', ...(attempt > 1 ? ['--resume', sessionId] : [])];
        const { run, outcome } = await runStub(String(env.CLAUDE_STUB_MODE ?? 'success'), { argumentList, sessionId: attempt > 1 ? null : sessionId }, env);
        actual.push(outcome.terminalStateClass);
        sessionId = String((outcome.claudeResult as { session_id?: string } | null)?.session_id ?? sessionId);
        assert.equal(run.timedOut || run.idleTimedOut, false);
      }
      assert.deepEqual(actual, expected);
    });
  }

  test('a successful builder: evidence, stub log, progress file and the return shape', async () => {
    const { run, outcome, workspace } = await runStub('success');
    assert.equal(outcome.terminalStateClass, 'completed');
    assert.equal(run.exitCode, 0);
    assert.equal(run.lineCount, 6);
    assert.equal(run.rateLimitEventCount, 0);
    assert.equal(run.outputFormat, 'stream-json');
    assert.equal(run.stdOutPath, path.join(workspace, 'evidence', 'builder-02.1-1.out.jsonl'));
    assert.equal(run.stdErrPath, path.join(workspace, 'evidence', 'builder-02.1-1.err.log'));
    assert.equal(run.stdErrText, '');
    assert.ok(run.finishedAtUtc >= run.startedAtUtc);
    assert.match(run.command, /claude-stub\.mjs -p --model opus --max-budget-usd 0\.5 --output-format stream-json --verbose --session-id /);
    const log = await readFile(path.join(workspace, '.harness', `stub-${run.sessionId}.log`), 'utf8');
    for (const field of ['stub session', 'at           ', 'cwd          ', 'mode          success', 'role          builder', 'arguments    ', 'promptBytes  ']) {
      assert.match(log, new RegExp(`^${field.replace(/[()]/g, '\\$&')}`, 'm'));
    }
    // The prompt arrives as UTF-8 with the BOM dropped (the POC sent it in the console code page).
    assert.match(log, /--- prompt ---\r?\nBuild A-02-01 and A-02-03 \u2014 caf\u00e9 \u2192 done\r?\n$/);
    assert.match(await readFile(path.join(workspace, 'docs', 'stub-progress.md'), 'utf8'), /^- \S+ session \S+ \(builder, opus\)$/m);
  });

  test('a judge answers with a verdict covering the ids it was given', async () => {
    const { outcome } = await runStub('success', {}, { CLAUDE_STUB_ROLE: 'judge', CLAUDE_STUB_JUDGE_IDS: 'A-02-02, A-02-01' });
    assert.equal(outcome.terminalStateClass, 'completed');
    const verdict = JSON.parse(getClaudeResultText(outcome.claudeResult)) as { verdict: string; checkedRequirements: { id: string }[] };
    assert.equal(verdict.verdict, 'pass');
    assert.deepEqual(verdict.checkedRequirements.map((item) => item.id), ['A-02-02', 'A-02-01']);
  });

  test('a judge without ids grades the ids its prompt names', async () => {
    const { outcome } = await runStub('success', {}, { CLAUDE_STUB_ROLE: 'judge' });
    const verdict = JSON.parse(getClaudeResultText(outcome.claudeResult)) as { checkedRequirements: { id: string }[] };
    assert.deepEqual(verdict.checkedRequirements.map((item) => item.id), ['A-02-01', 'A-02-03']);
  });

  test('budget mode ends as budget-exhausted', async () => {
    const { run, outcome } = await runStub('budget');
    assert.equal(run.exitCode, 1);
    assert.equal(outcome.terminalStateClass, 'budget-exhausted');
  });

  test('a rate limit is counted from the stream, and the resumed session completes', async () => {
    const first = await runStub('ratelimit');
    assert.equal(first.run.rateLimitEventCount, 1);
    assert.equal(first.run.rateLimitResetsAtUnix, 0);
    assert.equal(first.outcome.terminalStateClass, 'rate-limit');
    const sessionId = first.run.sessionId!;
    const resumed = await runStub('ratelimit', { argumentList: ['-p', '--resume', sessionId], sessionId: null });
    assert.equal(resumed.outcome.terminalStateClass, 'completed');
    assert.equal((resumed.outcome.claudeResult as { session_id: string }).session_id, sessionId);
  });

  test('the idle watchdog kills a silent session', async () => {
    const started = Date.now();
    const { run, outcome, warnings } = await runStub('idle', { idleTimeoutMinutes: 0.01, timeoutMinutes: 1, pollMs: 50, killGraceMs: 500 });
    assert.equal(run.idleTimedOut, true);
    assert.equal(run.timedOut, false);
    assert.equal(run.lineCount, 0);
    assert.equal(outcome.claudeResult, null);
    assert.equal(outcome.terminalStateClass, 'idle-timeout');
    assert.match(warnings[0], /produced no output for 0\.01 minutes; killing the process tree\.$/);
    assert.ok(Date.now() - started < 15_000);
  });

  test('time the machine spends asleep moves the timeouts instead of killing the session', async () => {
    // POC a1eabc3: the clock jumps ten minutes between two polls, as after a lid-closed night.
    let polls = 0;
    let offset = 0;
    const clock = () => {
      if (++polls === 4) offset = 600_000;
      return Date.now() + offset;
    };
    const { run, warnings } = await runStub('idle', { idleTimeoutMinutes: 0.01, timeoutMinutes: 0.05, pollMs: 50, killGraceMs: 500, clock, suspendGapMs: 5_000 });
    assert.match(warnings[0], /was suspended for 10 minutes \(machine asleep\); its timeouts move by as much\.$/);
    assert.equal(run.suspendedSeconds, 600);
    assert.equal(run.idleTimedOut, true, 'the idle watchdog still fires once the session is really idle');
    assert.equal(run.timedOut, false);
  });

  test('the wall clock kills a session that keeps streaming', async () => {
    const { run, outcome, warnings } = await runStub('timeout', { timeoutMinutes: 0.02, idleTimeoutMinutes: 0, pollMs: 50, killGraceMs: 500 });
    assert.equal(run.timedOut, true);
    assert.equal(run.idleTimedOut, false);
    assert.ok(run.lineCount >= 2);
    assert.equal(outcome.terminalStateClass, 'timeout');
    assert.match(warnings[0], /exceeded the 0\.02-minute timeout; killing the process tree\.$/);
  });
});

describe('Invoke-ClaudeHeadless process handling', () => {
  async function runScript(name: string, source: string, overrides: Partial<ClaudeRunOptions> = {}) {
    const workspace = await mkdtemp(path.join(root, `${name}-`));
    const script = path.join(workspace, `${name}.cjs`);
    await writeFile(script, source, 'utf8');
    const promptFile = path.join(workspace, 'prompt.md');
    await writeFile(promptFile, 'hi', 'utf8');
    const run = await invokeClaudeHeadless({
      workspacePath: workspace, promptFile, argumentList: [], timeoutMinutes: 1, outputBaseName: name, outputFormat: 'stream-json',
      command: [process.execPath, script], pollMs: 50, ...quiet, ...overrides,
    });
    return { run, workspace };
  }

  test('stderr goes to its file and the exit code is kept', async () => {
    const { run } = await runScript('stderr', "process.stderr.write('boom\\n'); process.stdout.write('partial'); process.exitCode = 2;");
    assert.equal(run.exitCode, 2);
    assert.equal(run.stdErrText, 'boom\n');
    // A last line without a line ending still counts, as ReadLine returns it.
    assert.equal(run.lineCount, 1);
    assert.equal(await readFile(run.stdErrPath, 'utf8'), `boom\n${process.platform === 'win32' ? '\r\n' : '\n'}`);
  });

  test('counts rate-limit events and keeps the latest reset of a rejected one', async () => {
    const lines = [
      '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning","resetsAt":1760000900}}',
      '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1760000300}}',
      '{"type" : "RATE_LIMIT_EVENT","rate_limit_info":{"status":"rejected","resetsAt":1760000600}}',
      '{"type":"assistant","message":{"content":[]}}',
    ];
    const { run } = await runScript('ratelimits', `process.stdout.write(${JSON.stringify(lines.join('\n') + '\n')});`);
    assert.equal(run.lineCount, 4);
    assert.equal(run.rateLimitEventCount, 3);
    assert.equal(run.rateLimitResetsAtUnix, 1760000600);
  });

  test('a grandchild holding stdout does not keep a finished run waiting', async () => {
    const pidFile = path.join(root, `grandchild-${randomUUID()}.pid`);
    const source = [
      "const { spawn } = require('node:child_process');",
      "const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit', detached: true });",
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(grandchild.pid));`,
      'grandchild.unref();',
      "process.stdout.write('{\"type\":\"result\",\"is_error\":false,\"terminal_reason\":\"completed\"}\\n');",
    ].join('\n');
    const started = Date.now();
    const { run } = await runScript('holder', source, { idleTimeoutMinutes: 0.5 });
    const grandchild = Number(await readFile(pidFile, 'utf8'));
    try {
      assert.equal(run.exitCode, 0);
      assert.equal(run.idleTimedOut, false);
      assert.ok(Date.now() - started < 10_000, 'the run ended when claude exited');
      assert.equal((await getClaudeRunOutcome(run, quiet)).terminalStateClass, 'completed');
    } finally {
      if (isProcessAlive(grandchild)) await killTree(grandchild, { graceMs: 500 });
    }
  });

  test('the child does not inherit a parent Claude Code session', async () => {
    const saved = { CLAUDECODE: process.env.CLAUDECODE, CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT };
    process.env.CLAUDECODE = '1';
    process.env.CLAUDE_CODE_ENTRYPOINT = 'cli';
    try {
      const { run } = await runScript(
        'env',
        "process.stdout.write(JSON.stringify(Object.keys(process.env).filter((k) => /^CLAUDE/i.test(k)).sort()) + '\\n');",
        { env: { CLAUDE_CODE_KEEP_ME: 'yes', SECRET_FOR_CHILD: 's' } },
      );
      const keys = JSON.parse((await readFile(run.stdOutPath, 'utf8')).trim()) as string[];
      assert.ok(!keys.some((key) => /^CLAUDECODE$/i.test(key)));
      assert.ok(!keys.some((key) => /^CLAUDE_CODE_ENTRYPOINT$/i.test(key)));
      assert.ok(keys.some((key) => /^CLAUDE_CODE_KEEP_ME$/i.test(key)), 'an explicit variable is passed');
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test('builds the child environment from a filtered base', () => {
    const env = claudeChildEnv({ CLAUDE_CODE_USE_BEDROCK: '1' }, { CLAUDECODE: '1', CLAUDE_CODE_SSE_PORT: '9', CLAUDE_CONFIG_DIR: 'c', PATH: 'p' });
    assert.deepEqual(env, { CLAUDE_CONFIG_DIR: 'c', PATH: 'p', CLAUDE_CODE_USE_BEDROCK: '1' });
  });
});

describe('which claude', () => {
  test('a dry run uses the bundled stub with this Node', () => {
    assert.deepEqual(claudeCommand({ dryRun: true }), [process.execPath, STUB_PATH]);
    assert.ok(existsSync(STUB_PATH));
    assert.deepEqual(claudeCommand({ hostEnv: {} }), ['claude']);
  });

  test('KFB_CLAUDE_COMMAND names the command, with quotes and relative files resolved', () => {
    const relative = path.relative(process.cwd(), STUB_PATH);
    assert.deepEqual(claudeCommand({ hostEnv: { KFB_CLAUDE_COMMAND: `"${process.execPath}" ${relative}` } }), [process.execPath, STUB_PATH]);
    assert.deepEqual(splitCommandLine('node  "a b.mjs" c'), ['node', 'a b.mjs', 'c']);
  });

  test('CI never runs the real CLI, only a stub', async () => {
    assert.throws(() => assertClaudeAllowed(['claude'], { CI: 'true' }), ClaudeInCiError);
    assert.doesNotThrow(() => assertClaudeAllowed(['claude'], {}));
    assert.doesNotThrow(() => assertClaudeAllowed([process.execPath, STUB_PATH], { CI: 'true' }));
    assert.equal(isStubCommand(['pwsh', '-File', 'C:\\poc\\scripts\\stubs\\claude-stub.ps1']), true);
    const promptFile = path.join(root, 'ci-prompt.md');
    await writeFile(promptFile, 'x', 'utf8');
    await assert.rejects(
      invokeClaudeHeadless({ workspacePath: root, promptFile, argumentList: ['-p'], timeoutMinutes: 1, outputBaseName: 'ci', hostEnv: { CI: 'true' }, command: ['claude'] }),
      ClaudeInCiError,
    );
    await assert.rejects(getClaudeVersion({ hostEnv: { CI: 'true' }, command: ['claude'] }), ClaudeInCiError);
  });
});

describe('Copy-SessionTranscript', () => {
  test('finds the transcript in any project folder under CLAUDE_CONFIG_DIR', async () => {
    const configDir = path.join(root, 'claude-config');
    const sessionId = randomUUID();
    await mkdir(path.join(configDir, 'projects', 'C--other'), { recursive: true });
    await mkdir(path.join(configDir, 'projects', 'C--xbyk-builds-demo'), { recursive: true });
    await writeFile(path.join(configDir, 'projects', 'C--xbyk-builds-demo', `${sessionId}.jsonl`), '{"type":"user"}\n', 'utf8');
    const destination = path.join(root, 'transcript-evidence');
    const copied = await copySessionTranscript(destination, sessionId, { env: { CLAUDE_CONFIG_DIR: configDir }, ...quiet });
    assert.equal(copied, path.join(destination, `transcript.${sessionId}.jsonl`));
    assert.equal(await readFile(copied!, 'utf8'), '{"type":"user"}\n');
  });

  test('returns null with a warning when there is no transcript', async () => {
    const warnings: string[] = [];
    const configDir = path.join(root, 'empty-config');
    assert.equal(await copySessionTranscript(path.join(root, 'none'), 'abc', { env: { CLAUDE_CONFIG_DIR: configDir }, warn: (m) => warnings.push(m) }), null);
    assert.deepEqual(warnings, [`Transcript for session abc not found under ${path.join(configDir, 'projects')}.`]);
  });
});

describe('transcriptWarning', () => {
  test('a stub session has no transcript to warn about; a real one does', async () => {
    const warnings: string[] = [];
    const warn = (m: string) => warnings.push(m);
    const env = { CLAUDE_CONFIG_DIR: path.join(root, 'empty-config') };
    await copySessionTranscript(path.join(root, 'none'), 'dry', { env, warn: transcriptWarning({ dryRun: true }, warn) });
    await copySessionTranscript(path.join(root, 'none'), 'stub', { env, warn: transcriptWarning({ command: ['node', 'stub/claude-stub.mjs'] }, warn) });
    assert.deepEqual(warnings, []);
    await copySessionTranscript(path.join(root, 'none'), 'real', { env, warn: transcriptWarning({ command: ['claude'] }, warn) });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^Transcript for session real not found/);
  });
});

describe('Get-ClaudeVersion', () => {
  test('joins the version output into one trimmed line, or null on failure', async () => {
    const script = path.join(root, 'version.cjs');
    await writeFile(script, "if (process.argv[2] !== '--version') process.exit(3); process.stdout.write('2.1.296 (Claude Code)\\r\\n');", 'utf8');
    assert.equal(await getClaudeVersion({ command: [process.execPath, script], hostEnv: {} }), '2.1.296 (Claude Code)');
    const failing = path.join(root, 'version-fail.cjs');
    await writeFile(failing, 'process.exit(1);', 'utf8');
    assert.equal(await getClaudeVersion({ command: [process.execPath, failing], hostEnv: {} }), null);
    assert.equal(await getClaudeVersion({ command: [path.join(root, 'no-such-claude')], hostEnv: {} }), null);
  });
});
