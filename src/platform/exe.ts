// Resolves a tool name (claude, npm, npx, dotnet, git, node) to something child_process.spawn can launch without a
// shell. Replaces the POC's Get-NativeToolCommand, which sent every Windows tool through `cmd.exe /c <name>` and let
// cmd find it. Here the lookup is ours, so a missing tool fails with its name instead of a cmd.exe error.
//
// Windows batch shims (npm.cmd, npx.cmd, a global claude.cmd) cannot be spawned directly: Node 22 refuses .cmd/.bat
// without a shell since CVE-2024-27980, and `shell: true` would join the arguments unescaped. They go through
// `cmd.exe /d /s /c "<line>"` with every argument quoted for CommandLineToArgvW and caret-escaped for cmd twice:
// once for the /c line and once more because the shim re-parses its `%*` (the cross-spawn rule, verified against an
// npm-style shim with spaces, quotes, &, |, %, ^ and ! in the arguments).
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';

export interface NativeCommand {
  /** Executable to spawn: the resolved tool, or cmd.exe for a batch shim. */
  file: string;
  args: string[];
  /** Pass as spawn's windowsVerbatimArguments; true when the arguments are already quoted for cmd.exe. */
  windowsVerbatimArguments: boolean;
  /** The tool that was found on PATH, for logs. */
  resolvedPath: string;
}

export class ToolNotFoundError extends Error {
  readonly tool: string;
  constructor(tool: string) {
    super(`'${tool}' was not found on PATH`);
    this.tool = tool;
  }
}

type Env = Record<string, string | undefined>;

/** Reads an environment variable the way the OS does: case-insensitively on Windows. */
export function getEnvValue(env: Env, name: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== 'win32') return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

function isFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function isExecutable(candidate: string): boolean {
  if (!isFile(candidate)) return false;
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Full path of a tool on PATH, or null. On Windows the PATHEXT extensions are tried in order and a bare name is only
 * accepted when it already carries one of them, so the extensionless `npm` sh script beside npm.cmd is never picked.
 * The current directory is not searched (CreateProcess would; a planted npm.cmd in a workspace must not win).
 */
export function findExecutable(name: string, env: Env = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const windows = platform === 'win32';
  const pathApi = windows ? path.win32 : path.posix;
  const extensions = windows
    ? (getEnvValue(env, 'PATHEXT', platform) ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e) => e.toLowerCase())
    : [''];
  const candidatesFor = (base: string) => {
    if (!windows) return [base];
    const hasKnownExtension = extensions.includes(pathApi.extname(base).toLowerCase());
    return [...(hasKnownExtension ? [base] : []), ...extensions.map((ext) => base + ext)];
  };
  const accept = windows ? isFile : isExecutable;

  if (name.includes('/') || (windows && name.includes('\\'))) {
    return candidatesFor(pathApi.resolve(name)).find(accept) ?? null;
  }
  const dirs = (getEnvValue(env, 'PATH', platform) ?? '').split(pathApi.delimiter).map((d) => d.replace(/^"(.*)"$/, '$1')).filter(Boolean);
  for (const dir of dirs) {
    const found = candidatesFor(pathApi.join(dir, name)).find(accept);
    if (found) return found;
  }
  return null;
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/** Quotes one argument for CommandLineToArgvW, then caret-escapes it for cmd.exe twice (see the header). */
export function quoteForCmdShim(arg: string): string {
  if (/[\r\n]/.test(arg)) throw new Error(`a batch shim cannot receive an argument with a line break: ${JSON.stringify(arg)}`);
  // Backslashes before a quote or the closing quote are doubled; embedded quotes become \".
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
}

/** The spawn triple for a tool and its arguments, routing Windows batch shims through cmd.exe. */
export function nativeCommand(
  name: string,
  args: readonly string[] = [],
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
): NativeCommand {
  const resolvedPath = findExecutable(name, env, platform);
  if (!resolvedPath) throw new ToolNotFoundError(name);
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedPath)) {
    const line = [resolvedPath.replace(CMD_META, '^$1'), ...args.map(quoteForCmdShim)].join(' ');
    const comspec = getEnvValue(env, 'ComSpec', platform) ?? 'cmd.exe';
    return { file: comspec, args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true, resolvedPath };
  }
  return { file: resolvedPath, args: [...args], windowsVerbatimArguments: false, resolvedPath };
}
