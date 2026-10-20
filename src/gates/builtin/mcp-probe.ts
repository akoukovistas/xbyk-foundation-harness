// Test-McpStdioServer (POC scripts/modules/gates.psm1): starts a stdio MCP server, speaks the handshake and returns
// the tool names it offers. This is the check that matters: a server can be listed, configured and reported healthy
// and still hand a session zero tools.
//
// stdin is a pipe (the requests, held open so the server does not shut down on EOF before it answers); stdout and
// stderr are files that are polled, so a grandchild holding them cannot block the probe the way the POC's pipes could
// (it had to bound its stderr drain).
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { getPropertyValue, psArray, psNotEquals, psString, psTruthy } from '../../core/json.ts';
import { isProcessAlive, killTree, mergeEnv, trackChild, untrackChild } from '../../core/proc.ts';
import { nativeCommand } from '../../platform/exe.ts';

export interface McpProbeResult {
  started: boolean;
  toolNames: string[];
  error: string | null;
  stderr: string;
}

export interface McpProbeOptions {
  cwd: string;
  /** Variables for the server, over the harness's own environment. */
  env?: Record<string, string>;
  timeoutSeconds?: number;
}

const isWindows = process.platform === 'win32';
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const REQUESTS = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'xbyk-harness', version: '1.0' } } },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
];

export async function testMcpStdioServer(command: string, args: readonly string[], options: McpProbeOptions): Promise<McpProbeResult> {
  const timeoutSeconds = options.timeoutSeconds ?? 120;
  const result: McpProbeResult = { started: false, toolNames: [], error: null, stderr: '' };
  const env = mergeEnv(options.env);
  const scratch = await mkdtemp(path.join(tmpdir(), 'kfb-mcp-'));
  const stdoutFile = path.join(scratch, 'stdout.log');
  const stderrFile = path.join(scratch, 'stderr.log');
  let child: ChildProcess | undefined;
  let exited = false;
  try {
    try {
      const native = nativeCommand(command, args, env);
      const stdoutFd = openSync(stdoutFile, 'w');
      const stderrFd = openSync(stderrFile, 'w');
      try {
        child = spawn(native.file, native.args, {
          cwd: options.cwd,
          env,
          stdio: ['pipe', stdoutFd, stderrFd],
          windowsHide: true,
          windowsVerbatimArguments: native.windowsVerbatimArguments,
          detached: !isWindows,
        });
      } finally {
        closeSync(stdoutFd);
        closeSync(stderrFd);
      }
      await new Promise<void>((resolve, reject) => {
        child!.once('error', reject);
        child!.once('spawn', () => resolve());
      });
      child.once('exit', () => {
        exited = true;
      });
      child.stdin!.on('error', () => {});
      if (child.pid !== undefined) trackChild(child.pid);
      result.started = true;
    } catch (error) {
      result.error = `could not start '${command}': ${error instanceof Error ? error.message : String(error)}`;
      return result;
    }

    child.stdin!.write(REQUESTS.map((request) => JSON.stringify(request)).join('\n') + '\n');

    const deadline = Date.now() + timeoutSeconds * 1000;
    let consumed = 0;
    let pending = '';
    let answered = false;
    while (Date.now() < deadline && !answered) {
      const wasExited = exited;
      const text = existsSync(stdoutFile) ? readFileSync(stdoutFile, 'utf8') : '';
      pending += text.slice(consumed);
      consumed = text.length;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        let message: unknown;
        try {
          message = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (psNotEquals(getPropertyValue(message, 'id'), 2)) continue;
        const tools = getPropertyValue(message, 'result.tools');
        if (psTruthy(tools)) result.toolNames = psArray(tools).map((tool) => psString(getPropertyValue(tool, 'name')));
        else result.error = psString(getPropertyValue(message, 'error.message', 'tools/list returned no tools'));
        answered = true;
        break;
      }
      // The output was read after the exit was seen, so nothing more will come.
      if (answered || wasExited) break;
      await delay(200);
    }
    if (result.toolNames.length === 0 && !result.error) result.error = `no tools/list response within ${timeoutSeconds} seconds`;
    return result;
  } finally {
    if (child?.pid !== undefined) {
      if (!exited && isProcessAlive(child.pid)) await killTree(child.pid, { graceMs: 5000 });
      untrackChild(child.pid);
      child.stdin?.destroy();
    }
    try {
      result.stderr = existsSync(stderrFile) ? readFileSync(stderrFile, 'utf8') : '';
    } catch {
      result.stderr = '';
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
}
