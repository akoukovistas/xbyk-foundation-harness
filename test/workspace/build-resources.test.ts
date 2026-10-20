// Ported from the POC's scripts/tests/workspace.Tests.ps1, Describe 'Set-WorkspaceBuildResource'.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readdirSync, rmdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { createDirectoryLink, linkBuildResources, removeLink } from '../../src/workspace/build-resources.ts';

let root: string;
let workspace: string;
let stage02: string;
let stage04: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kfb-inputs-'));
  workspace = path.join(root, 'ws');
  stage02 = path.join(root, '02', 'build_resources');
  stage04 = path.join(root, '04', 'build_resources');
  for (const folder of [workspace, path.join(workspace, 'Web'), path.join(stage02, 'html_design', 'assets'), path.join(stage04, 'html_design', 'assets'),
    path.join(stage04, 'html_design', 'second-channel', 'assets')]) {
    mkdirSync(folder, { recursive: true });
  }
  writeFileSync(path.join(stage02, 'html_design', 'assets', 'a.webp'), 'a\n');
  writeFileSync(path.join(stage04, 'html_design', 'second-channel', 'assets', 'eu.webp'), 'eu\n');
  createDirectoryLink(stage02, path.join(workspace, 'build_resources'));
});

afterEach(async () => {
  const link = path.join(workspace, 'build_resources');
  try {
    if (lstatSync(link).isSymbolicLink()) removeLink(link);
  } catch {
    // Already gone.
  }
  await rm(root, { recursive: true, force: true });
});

test("re-points the junction at a later stage and copies its second channel's assets, leaving the earlier inputs intact", async () => {
  // deltasite stage 04: the junction still pointed at stage 02, so the design gate found no second-channel design.
  assert.equal(await linkBuildResources({ workspacePath: workspace, buildResourcesPath: stage04, projectPath: path.join(workspace, 'Web') }), true);
  assert.ok(existsSync(path.join(workspace, 'build_resources', 'html_design', 'second-channel')));
  assert.ok(existsSync(path.join(stage02, 'html_design', 'assets', 'a.webp')));
  assert.ok(existsSync(path.join(workspace, 'Web', 'App_Data', 'UploadedAssets', 'second-channel', 'assets', 'eu.webp')));
  assert.ok(existsSync(path.join(workspace, 'Web', 'App_Data', 'UploadedAssets', 'assets')), 'the top-level assets land as UploadedAssets/assets');
  assert.equal(await linkBuildResources({ workspacePath: workspace, buildResourcesPath: stage04 }), false);
});

test('refuses to replace a real folder', async () => {
  removeLink(path.join(workspace, 'build_resources'));
  mkdirSync(path.join(workspace, 'build_resources'));
  await assert.rejects(linkBuildResources({ workspacePath: workspace, buildResourcesPath: stage04 }), /real folder/);
});

test('removing the link never touches the inputs it pointed at', async () => {
  removeLink(path.join(workspace, 'build_resources'));
  assert.equal(existsSync(path.join(workspace, 'build_resources')), false);
  assert.deepEqual(readdirSync(path.join(stage02, 'html_design', 'assets')), ['a.webp']);
  // A folder that is not a link is not removable this way.
  mkdirSync(path.join(workspace, 'real', 'child'), { recursive: true });
  assert.throws(() => removeLink(path.join(workspace, 'real')));
  rmdirSync(path.join(workspace, 'real', 'child'));
});
