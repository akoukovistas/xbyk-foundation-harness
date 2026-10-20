// Generated workspace secrets (POC scripts/modules/workspace.psm1: New-WorkspaceSecret, Save-WorkspaceSecret,
// Read-WorkspaceSecret, Find-SecretLeak). Secrets live only in the gitignored .harness/secrets.json and never reach
// prompts, logs, workspace-info.json or commits.
import { randomInt, randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { psString, psTruthy, readJsonFile, writeJsonFile, type WriteJsonOptions } from '../core/json.ts';
import { dotnetTrim } from '../core/text.ts';

export interface WorkspaceSecret {
  AdminUserName: string;
  AdminPassword: string;
  HashStringSalt: string;
  ManagementApiSecret: string;
}

const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGIT = '23456789';
const SYMBOL = '!@#$%^*-_=+';
const ALPHABET = `${LOWER}${UPPER}${DIGIT}${SYMBOL}`;

function password(length: number): string {
  const characters = [LOWER, UPPER, DIGIT, SYMBOL].map((set) => set[randomInt(set.length)]);
  while (characters.length < length) characters.push(ALPHABET[randomInt(ALPHABET.length)]);
  // Shuffle so the guaranteed classes are not always in the first four positions.
  for (let index = characters.length - 1; index > 0; index--) {
    const swap = randomInt(index + 1);
    [characters[index], characters[swap]] = [characters[swap], characters[index]];
  }
  return characters.join('');
}

/**
 * The three secrets a workspace owns: the administrator password (an upper, a lower, a digit and a symbol; no
 * look-alike characters), the hash string salt and the 32-character management API secret.
 *
 * Deliberate difference D-01 (parity/KNOWN-POC-DIFFERENCES.md, Kentico/xbyk-foundation-poc#2): the password never
 * starts with '-', which dbmanager would parse as an option. A password that does is drawn again, so every allowed
 * password stays equally likely.
 */
export function newWorkspaceSecret(passwordLength = 24): WorkspaceSecret {
  if (!Number.isInteger(passwordLength) || passwordLength < 16 || passwordLength > 64) {
    throw new RangeError(`Cannot validate argument on parameter 'PasswordLength'. The ${passwordLength} argument is not in the range 16-64.`);
  }
  let adminPassword = password(passwordLength);
  while (adminPassword.startsWith('-')) adminPassword = password(passwordLength);
  return {
    AdminUserName: 'administrator',
    AdminPassword: adminPassword,
    HashStringSalt: randomUUID(),
    // Kentico requires at least 32 characters; a dashless GUID is exactly 32.
    ManagementApiSecret: randomUUID().replace(/-/g, ''),
  };
}

export function workspaceSecretPath(workspacePath: string): string {
  return path.join(workspacePath, '.harness', 'secrets.json');
}

/** Writes the secrets to the gitignored .harness/secrets.json and returns its path. */
export async function saveWorkspaceSecret(workspacePath: string, secret: object, options: WriteJsonOptions = {}): Promise<string> {
  return writeJsonFile(workspaceSecretPath(workspacePath), secret, options);
}

/** Reads .harness/secrets.json, throwing when the workspace has none. */
export async function readWorkspaceSecret(workspacePath: string): Promise<Record<string, unknown>> {
  const file = workspaceSecretPath(workspacePath);
  const secret = await readJsonFile(file);
  if (!psTruthy(secret)) throw new Error(`Workspace secrets not found: ${file}`);
  return secret as Record<string, unknown>;
}

export interface FindSecretLeakOptions {
  /** label -> secret value, e.g. { adminPassword: '...' }. Values shorter than 8 characters are not searched for. */
  secret?: Record<string, unknown> | Map<string, unknown>;
  /** Licence file whose first 32 characters (after trimming) must not appear in the text. */
  licenseFile?: string;
}

/**
 * Finds generated secrets or licence material in text, typically a staged diff. Findings name the line and the label,
 * never the value: `line 3: adminPassword value present`.
 */
export async function findSecretLeak(text: string, options: FindSecretLeakOptions = {}): Promise<string[]> {
  if (!text) return [];
  const lines = text.split(/\r?\n/);

  const needles = new Map<string, string>();
  const setNeedle = (label: string, value: string) => {
    const existing = [...needles.keys()].find((key) => key.toUpperCase() === label.toUpperCase());
    needles.set(existing ?? label, value);
  };
  const secrets = options.secret instanceof Map ? [...options.secret.entries()] : Object.entries(options.secret ?? {});
  for (const [label, raw] of secrets) {
    const value = psString(raw);
    if (value && value.length >= 8) setNeedle(label, value);
  }
  const { licenseFile } = options;
  if (licenseFile && existsSync(licenseFile) && statSync(licenseFile).isFile()) {
    const licenseHead = dotnetTrim((await readFile(licenseFile, 'utf8')).replace(/^﻿/, ''));
    if (licenseHead.length >= 32) setNeedle('licenseKey', licenseHead.substring(0, 32));
  }

  const findings: string[] = [];
  lines.forEach((line, index) => {
    for (const [label, needle] of needles) {
      if (line.includes(needle)) findings.push(`line ${index + 1}: ${label} value present`);
    }
  });
  return findings;
}
