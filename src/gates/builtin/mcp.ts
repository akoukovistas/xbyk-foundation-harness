// The mcp gate (POC Invoke-McpGate): fails before a builder starts when an MCP server the session depends on offers
// no tools - the benchmark's tool-less sessions started exactly here.
import path from 'node:path';

import { getPropertyValue, isPlainObject, psArray, psString, readJsonFile } from '../../core/json.ts';
import { roundTripTimestamp } from '../../core/journal.ts';
import { runNative } from '../../core/proc.ts';
import { getTruncatedText } from '../../core/text.ts';
import { parseMcpListOutput } from '../../claude/mcp-list.ts';
import { findExecutable } from '../../platform/exe.ts';
import type { GateFinding, RunBuiltinGate } from '../../pipeline/contracts.ts';
import { httpRequest } from '../../workspace/http.ts';
import { finishGate, gateEnvironment, newGateFinding, newGateResult, readGateWorkspaceInfo } from './common.ts';
import { testMcpStdioServer } from './mcp-probe.ts';

/** The handshake's patience; tests shorten it. The POC: three attempts 20 s apart, 120 s each. */
export const mcpGateTiming = { attempts: 3, retryDelayMs: 20_000, probeTimeoutSeconds: 120 };

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const run: RunBuiltinGate = async (context) => {
  const { workspacePath, stageId, logPath } = context;
  const startedAt = roundTripTimestamp();
  const findings: GateFinding[] = [];
  const env = await gateEnvironment(context);
  const reproduce = `claude mcp list (cwd ${workspacePath})`;

  if (!findExecutable('claude')) {
    findings.push(newGateFinding('Claude Code CLI is on PATH', 'blocker', 'claude was not found on PATH.', 'claude --version'));
    return finishGate(context, newGateResult({ gate: 'mcp', stageId, startedAt, command: 'claude mcp list', logPath, findings }));
  }

  const listing = await runNative('claude', ['mcp', 'list'], { cwd: workspacePath, logFile: logPath, env, timeoutMs: 5 * 60_000 });
  const serverStates = parseMcpListOutput(`${listing.stdout}\n${listing.stderr}`);

  // Only the servers this workspace depends on can block: the machine's own claude.ai connectors are a personal
  // setting, not a property of the build.
  const projectMcp = await readJsonFile(path.join(workspacePath, '.mcp.json')).catch(() => null);
  const projectServers = getPropertyValue(projectMcp, 'mcpServers');
  const declared = isPlainObject(projectServers) ? Object.entries(projectServers) : [];
  const mustBeConnected: string[] = [];
  for (const [name] of declared) if (!mustBeConnected.includes(name)) mustBeConnected.push(name);

  for (const name of mustBeConnected) {
    const state = serverStates.get(name);
    if (state === undefined) {
      findings.push(newGateFinding(`MCP server '${name}' is available to the builder session`, 'blocker', `'${name}' did not appear in claude mcp list. See ${logPath}.`, reproduce));
      continue;
    }
    if (state !== 'connected') {
      // A .mcp.json server in a workspace nobody has trusted interactively reads as "Pending approval" here, yet the
      // builder gets it because the harness passes the same config with --mcp-config. The handshake decides.
      findings.push(newGateFinding(
        `MCP server '${name}' is Connected before the builder starts`,
        'minor',
        `'${name}' is '${state}' in claude mcp list; the builder receives it through --mcp-config instead. See ${logPath}.`,
        reproduce,
      ));
    }
  }

  // The benchmark's root cause: a configured server that hands the session zero tools. Speak the handshake to every
  // stdio server the workspace declares and count what it actually offers.
  for (const [name, server] of declared) {
    const command = psString(getPropertyValue(server, 'command'));
    if (!command) continue;
    const args = psArray(getPropertyValue(server, 'args', [])).map((arg) => psString(arg));
    const serverEnv: Record<string, string> = { ...env };
    const declaredEnv = getPropertyValue(server, 'env');
    if (isPlainObject(declaredEnv)) {
      for (const [key, raw] of Object.entries(declaredEnv)) {
        const value = psString(raw);
        // ${NAME} placeholders are filled from the environment the harness passes in.
        const placeholder = /^\$\{(?<name>[\p{L}\p{Mn}\p{Nd}\p{Pc}]+)\}$/u.exec(value);
        if (placeholder && Object.keys(serverEnv).some((k) => k.toLowerCase() === placeholder.groups!.name.toLowerCase())) continue;
        serverEnv[key] = value;
      }
    }
    // The server builds its tools from the app's OpenAPI document, which lags the health endpoint after a cold start.
    let probe = await testMcpStdioServer(command, args, { cwd: workspacePath, env: serverEnv, timeoutSeconds: mcpGateTiming.probeTimeoutSeconds });
    for (let attempt = 2; attempt <= mcpGateTiming.attempts && probe.toolNames.length === 0; attempt++) {
      await delay(mcpGateTiming.retryDelayMs);
      probe = await testMcpStdioServer(command, args, { cwd: workspacePath, env: serverEnv, timeoutSeconds: mcpGateTiming.probeTimeoutSeconds });
    }
    if (probe.toolNames.length > 0) continue;

    // The server derives its tools from the app's OpenAPI document; when that throws, the exception is the finding.
    let openApiNote = '';
    const origin = psString((await readGateWorkspaceInfo(workspacePath)).bindingUrls).split(';')[0];
    if (origin) {
      try {
        const document = await httpRequest(`${origin.replace(/\/+$/, '')}/kentico-api/management/v1/openapi.json`, { timeoutMs: 120_000 });
        openApiNote = document.status === 200
          ? ' The OpenAPI document itself answers 200.'
          : ` The OpenAPI document answers HTTP ${document.status}: ${getTruncatedText(document.body, 400) ?? ''}`;
      } catch (error) {
        openApiNote = ` The OpenAPI document could not be fetched: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    findings.push(newGateFinding(
      `MCP server '${name}' offers tools to the session`,
      'blocker',
      `The MCP handshake returned no tools: ${probe.error ?? ''}.${openApiNote} A server with no tools is why a builder silently does the work by hand. stderr tail: ${getTruncatedText(probe.stderr, 600) ?? ''}`,
      `Start the site, then run: ${command} ${args.join(' ')}`,
    ));
  }

  // List<string>.Contains in the POC: case-sensitive, unlike the listing's own lookups.
  const otherNotConnected = [...serverStates.entries()].filter(([name, state]) => state !== 'connected' && !mustBeConnected.includes(name)).map(([name]) => name);
  if (otherNotConnected.length > 0) {
    findings.push(newGateFinding('Machine MCP servers are healthy', 'minor', `Not connected, and not required by this build: ${otherNotConnected.join(', ')}.`, reproduce));
  }
  if (serverStates.size === 0) {
    findings.push(newGateFinding('claude mcp list reports the session MCP servers', 'minor', `claude mcp list listed no servers (exit ${listing.exitCode}). See ${logPath}.`, reproduce));
  }

  return finishGate(context, newGateResult({ gate: 'mcp', stageId, startedAt, command: listing.command, logPath, findings }));
};
