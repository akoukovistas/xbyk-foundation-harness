// Running an external tool from a gate (PowerShell for the codegen check, the design comparer for the
// design check), with an override so the unit tests can substitute a stub and never need PowerShell,
// Playwright or a browser.
//
//   XBYK_GATE_RUNNER = JSON array of a command and its leading arguments, e.g. ["node","stub.mjs"]
//
// When set, that prefix replaces the executable the gate would have run and the gate's own arguments
// are appended. Nothing else changes, so the test exercises the real argument assembly and the real
// result handling.

import { spawn } from 'node:child_process';

export function runnerOverride(env = process.env) {
  const raw = env.XBYK_GATE_RUNNER;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed.map(String) : null;
  } catch {
    return null;
  }
}

/**
 * Run a command and capture its output.
 * @returns {Promise<{code: number|null, stdout: string, stderr: string, command: string, timedOut: boolean}>}
 */
export function run(command, args, { cwd = process.cwd(), timeoutMs = 600_000, env = process.env } = {}) {
  const override = runnerOverride(env);
  const executable = override ? override[0] : command;
  const argv = override ? [...override.slice(1), ...args] : args;
  const printed = [executable, ...argv].join(' ');

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(executable, argv, { cwd, env, shell: false });
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: String(error?.message ?? error), command: printed, timedOut: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: `${stderr}${error?.message ?? error}`, command: printed, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, command: printed, timedOut });
    });
  });
}

/** The last `limit` lines of a tool's output, which is what a fix prompt should carry. */
export function tail(text, limit = 20) {
  const lines = String(text ?? '').split(/\r?\n/).filter((line) => line.trim().length > 0);
  return lines.slice(-limit).join('\n');
}
