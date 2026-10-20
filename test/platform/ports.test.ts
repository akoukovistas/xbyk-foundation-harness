// The POC has no unit tests for its port helpers (scripts/modules/workspace.psm1); these pin the ported behaviour.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { clearTcpPortReservation, getPortPattern, getUsedPort, newTcpPortReservation, updatePortReference } from '../../src/platform/ports.ts';

let dir = '';
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kfb-ports-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('Get-PortPattern', () => {
  it('matches a port only as a whole number', () => {
    const pattern = new RegExp(getPortPattern(['21807', '21808']), 'gu');
    const text = 'localhost:21807 v1.21807.0 id-21807 21807x x21807 é21807 21808/ "21807"';
    assert.deepEqual([...text.matchAll(pattern)].map((m) => m.index), [10, 57, 65]);
  });
});

describe('Get-UsedPort and Update-PortReference', () => {
  it('finds the referenced ports in candidate order and rewrites them, keeping a BOM', async () => {
    const root = path.join(dir, 'repo');
    await mkdir(path.join(root, '.hidden', 'nested'), { recursive: true });
    await writeFile(path.join(root, 'a.json'), '{ "url": "http://localhost:21808" }', 'utf8');
    await writeFile(path.join(root, '.hidden', 'nested', 'b.xml'), '﻿<a port="21807">1.21807.0</a>', 'utf8');
    await writeFile(path.join(root, 'binary.bin'), Buffer.from([0x32, 0x31, 0x38, 0x30, 0x37, 0x00]));
    await writeFile(path.join(root, 'empty.txt'), '', 'utf8');

    assert.deepEqual(getUsedPort(root, ['21807', '21808', '21809']), ['21807', '21808']);
    assert.equal(updatePortReference(root, { '21807': '52341', '21808': 52342 }), 2);
    assert.equal(await readFile(path.join(root, 'a.json'), 'utf8'), '{ "url": "http://localhost:52342" }');
    const xml = await readFile(path.join(root, '.hidden', 'nested', 'b.xml'));
    assert.deepEqual([...xml.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.equal(xml.toString('utf8').slice(1), '<a port="52341">1.21807.0</a>');
    assert.deepEqual([...(await readFile(path.join(root, 'binary.bin')))], [0x32, 0x31, 0x38, 0x30, 0x37, 0x00]);
    assert.equal(updatePortReference(root, { '21807': '52341' }), 0);
  });
});

describe('New-TcpPortReservation', () => {
  it('holds distinct loopback ports until they are released', async () => {
    const first = await newTcpPortReservation();
    const second = await newTcpPortReservation();
    assert.notEqual(first, second);
    const bind = (port: number) => new Promise<boolean>((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    });
    assert.equal(await bind(first), false);
    await clearTcpPortReservation();
    assert.equal(await bind(first), true);
    assert.equal(await bind(second), true);
  });
});
