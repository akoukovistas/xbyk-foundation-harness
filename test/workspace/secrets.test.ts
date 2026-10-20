// Ported from the POC's scripts/tests/workspace.Tests.ps1: Describe 'Find-SecretLeak', 'New-WorkspaceSecret' and
// 'Save-WorkspaceInfo', plus the D-01 fix (parity/KNOWN-POC-DIFFERENCES.md).
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { saveWorkspaceInfo, readWorkspaceInfo } from '../../src/workspace/info.ts';
import { findSecretLeak, newWorkspaceSecret, readWorkspaceSecret, saveWorkspaceSecret } from '../../src/workspace/secrets.ts';

let dir = '';
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kfb-ws-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('Find-SecretLeak', () => {
  it('finds a generated secret in a staged diff', async () => {
    const findings = await findSecretLeak('+  "Secret": "abcdef0123456789abcdef0123456789"', { secret: { managementApiSecret: 'abcdef0123456789abcdef0123456789' } });
    assert.equal(findings.length, 1);
    assert.match(findings[0], /managementApiSecret/);
  });

  it('names the label and the line, never the value', async () => {
    const secret = 'abcdef0123456789abcdef0123456789';
    const findings = await findSecretLeak(`+ ${secret}`, { secret: { adminPassword: secret } });
    assert.ok(!findings[0].includes(secret));
  });

  it('ignores a diff with no secret in it', async () => {
    assert.deepEqual(await findSecretLeak('+ some ordinary code', { secret: { adminPassword: 'abcdef0123456789abcdef0123456789' } }), []);
  });

  it('ignores a value too short to be a secret', async () => {
    assert.deepEqual(await findSecretLeak('+ abc', { secret: { adminPassword: 'abc' } }), []);
  });

  // Port-specific.
  it('finds the opening of the licence file and reports every line', async () => {
    const licenseFile = path.join(dir, 'license.txt');
    const key = 'LICENSEKEY0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    await writeFile(licenseFile, `﻿  ${key}\r\n`, 'utf8');
    const findings = await findSecretLeak(`clean\r\n+ ${key.slice(0, 32)}\n+ secretsecret`, { secret: { adminPassword: 'secretsecret' }, licenseFile });
    assert.deepEqual(findings, ['line 2: licenseKey value present', 'line 3: adminPassword value present']);
    assert.deepEqual(await findSecretLeak('', { secret: { adminPassword: 'secretsecret' } }), []);
  });
});

describe('New-WorkspaceSecret', () => {
  it('generates a management secret Kentico will accept', () => {
    // Kentico requires at least 32 characters.
    assert.equal(newWorkspaceSecret().ManagementApiSecret.length, 32);
  });

  it('generates a different password every time', () => {
    assert.notEqual(newWorkspaceSecret().AdminPassword, newWorkspaceSecret().AdminPassword);
  });

  it('generates a password with an upper, a lower, a digit and a symbol', () => {
    const password = newWorkspaceSecret().AdminPassword;
    assert.match(password, /[a-z]/);
    assert.match(password, /[A-Z]/);
    assert.match(password, /[0-9]/);
    assert.match(password, /[^A-Za-z0-9]/);
  });

  // D-01: dbmanager parses a password that starts with '-' as an option (Kentico/xbyk-foundation-poc#2).
  it('never generates a password that starts with a dash', () => {
    const passwords = Array.from({ length: 5000 }, () => newWorkspaceSecret(16).AdminPassword);
    assert.deepEqual(passwords.filter((p) => p.startsWith('-')), []);
    // The dash is still allowed elsewhere: with 5000 x 15 later positions it shows up somewhere.
    assert.ok(passwords.some((p) => p.includes('-')));
  });

  // Port-specific.
  it('keeps the POC shape: administrator, a GUID salt, the requested length and no look-alike characters', () => {
    const secret = newWorkspaceSecret(40);
    assert.deepEqual(Object.keys(secret), ['AdminUserName', 'AdminPassword', 'HashStringSalt', 'ManagementApiSecret']);
    assert.equal(secret.AdminUserName, 'administrator');
    assert.match(secret.HashStringSalt, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.match(secret.ManagementApiSecret, /^[0-9a-f]{32}$/);
    assert.equal(secret.AdminPassword.length, 40);
    assert.doesNotMatch(secret.AdminPassword, /[lIO01]/);
    assert.throws(() => newWorkspaceSecret(15), RangeError);
    assert.throws(() => newWorkspaceSecret(65), RangeError);
  });

  it('saves the secrets to .harness/secrets.json and reads them back', async () => {
    const workspace = path.join(dir, 'secret-ws');
    await assert.rejects(readWorkspaceSecret(workspace), /Workspace secrets not found/);
    const secret = newWorkspaceSecret();
    const file = await saveWorkspaceSecret(workspace, secret, { eol: '\n' });
    assert.equal(file, path.join(workspace, '.harness', 'secrets.json'));
    assert.deepEqual(await readWorkspaceSecret(workspace), { ...secret });
    assert.ok((await readFile(file, 'utf8')).startsWith('{\n  "AdminUserName": "administrator",\n'));
  });
});

describe('Save-WorkspaceInfo', () => {
  it('refuses to write a secret into workspace-info.json', async () => {
    await assert.rejects(saveWorkspaceInfo(path.join(dir, 'info-ws'), { adminPassword: 'x' }), /secrets\.json/);
  });

  // Port-specific: -contains ignores case.
  it('refuses a secret key in any case, and writes and reads an ordinary record', async () => {
    const workspace = path.join(dir, 'info-ws2');
    await assert.rejects(saveWorkspaceInfo(workspace, { Password: 'x' }), /must not carry 'Password'/);
    await assert.rejects(readWorkspaceInfo(workspace), /Not an initialized workspace/);
    await saveWorkspaceInfo(workspace, { projectName: 'Demo', origins: { primary: 'http://localhost:1' } });
    assert.deepEqual(await readWorkspaceInfo(workspace), { projectName: 'Demo', origins: { primary: 'http://localhost:1' } });
  });
});
