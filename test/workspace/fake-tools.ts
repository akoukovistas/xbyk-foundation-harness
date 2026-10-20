// Stand-ins for dotnet, npm, npx, claude and git on PATH, for the workspace-side tests. Each tool is a shim (a .cmd on
// Windows, a sh script elsewhere) that runs one Node script, which records the call and does what <bin>/<tool>.json says:
//
//   { "rules": [ { "match": "<substring of the argument line>", "stdout": "...", "stderr": "...", "exit": 0,
//                  "files": { "<path relative to cwd>": "<content>" }, "serve": true, "mcpTools": ["a", "b"],
//                  "sleepMs": 0 } ] }
//
// The first rule whose `match` occurs in the space-joined arguments wins (a rule without `match` always matches).
// `serve` makes it a web server on ASPNETCORE_URLS (200 on /_harness/health, 404 elsewhere) that runs until killed;
// `mcpTools` makes it a stdio MCP server offering those tools.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface FakeRule {
  match?: string;
  stdout?: string;
  stderr?: string;
  exit?: number;
  files?: Record<string, string>;
  serve?: boolean;
  mcpTools?: string[];
  sleepMs?: number;
}

export interface FakeCall {
  tool: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

const FAKE_SCRIPT = String.raw`
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const [tool, ...args] = process.argv.slice(2);
const bin = path.dirname(fileURLToPath(import.meta.url));
const pick = ['ASPNETCORE_URLS', 'ASPNETCORE_ENVIRONMENT', 'MANAGEMENT_API_SECRET', 'MANAGEMENT_API_URL'];
appendFileSync(path.join(bin, 'calls.jsonl'), JSON.stringify({ tool, args, cwd: process.cwd(), env: Object.fromEntries(pick.map((k) => [k, process.env[k]])) }) + '\n');
const config = existsSync(path.join(bin, tool + '.json')) ? JSON.parse(readFileSync(path.join(bin, tool + '.json'), 'utf8')) : { rules: [] };
const line = args.join(' ');
const rule = (config.rules ?? []).find((r) => !r.match || line.includes(r.match)) ?? {};
for (const [file, content] of Object.entries(rule.files ?? {})) {
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  writeFileSync(path.resolve(file), content);
}
if (rule.stdout) process.stdout.write(rule.stdout);
if (rule.stderr) process.stderr.write(rule.stderr);
if (rule.serve) {
  for (const url of (process.env.ASPNETCORE_URLS ?? '').split(';').filter(Boolean)) {
    const port = Number(new URL(url).port);
    http.createServer((request, response) => {
      response.statusCode = request.url === '/_harness/health' ? 200 : 404;
      response.end(response.statusCode === 200 ? 'Healthy' : 'not found');
    }).listen(port, 'localhost');
  }
  console.log('Now listening on: ' + process.env.ASPNETCORE_URLS);
} else if (rule.mcpTools) {
  const lines = readline.createInterface({ input: process.stdin });
  lines.on('line', (text) => {
    let message;
    try { message = JSON.parse(text); } catch { return; }
    if (message.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fake', version: '1' } } }) + '\n');
    if (message.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: rule.mcpTools.map((name) => ({ name })) } }) + '\n');
  });
} else {
  setTimeout(() => process.exit(rule.exit ?? 0), rule.sleepMs ?? 0);
}
`;

export interface FakeTools {
  bin: string;
  set(tool: string, rules: FakeRule[]): void;
  calls(tool?: string): FakeCall[];
  /** PATH with the fake bin first. */
  path: string;
}

/** Creates the shims in `bin` (created) for the given tool names. */
export function createFakeTools(bin: string, tools: readonly string[]): FakeTools {
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'fake.mjs'), FAKE_SCRIPT);
  writeFileSync(path.join(bin, 'calls.jsonl'), '');
  for (const tool of tools) {
    if (process.platform === 'win32') {
      writeFileSync(path.join(bin, `${tool}.cmd`), `@"${process.execPath}" "%~dp0fake.mjs" ${tool} %*\r\n`);
    } else {
      const shim = path.join(bin, tool);
      writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, 'fake.mjs')}" ${tool} "$@"\n`);
      chmodSync(shim, 0o755);
    }
  }
  const delimiter = process.platform === 'win32' ? ';' : ':';
  return {
    bin,
    set(tool, rules) {
      writeFileSync(path.join(bin, `${tool}.json`), JSON.stringify({ rules }));
    },
    calls(tool) {
      const all = readFileSync(path.join(bin, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as FakeCall);
      return tool ? all.filter((call) => call.tool === tool) : all;
    },
    path: `${bin}${delimiter}${process.env.PATH ?? process.env.Path ?? ''}`,
  };
}

/** Puts the fake bin first on this process's PATH (on Windows the variable may be spelled Path). */
export function useFakePath(tools: FakeTools): () => void {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const previous = process.env[key];
  process.env[key] = tools.path;
  return () => {
    process.env[key] = previous;
  };
}
