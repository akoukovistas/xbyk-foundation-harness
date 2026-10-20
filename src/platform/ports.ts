// Loopback port reservation and port rewriting (POC scripts/modules/workspace.psm1: New-TcpPortReservation,
// Clear-TcpPortReservation, Get-PortPattern, Get-UsedPort, Update-PortReference).
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const reservations: net.Server[] = [];

/**
 * A free loopback TCP port, with its listener held open so no concurrent provision is handed the same one. The
 * listener does not keep the process alive. Call clearTcpPortReservation before Kestrel binds the ports.
 */
export async function newTcpPortReservation(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.unref();
  reservations.push(server);
  return (server.address() as net.AddressInfo).port;
}

/** Releases every port reservation. */
export async function clearTcpPortReservation(): Promise<void> {
  const servers = reservations.splice(0, reservations.length);
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
}

// .NET's \w: letters, nonspacing marks, decimal digits and connector punctuation.
const WORD = '\\p{L}\\p{Mn}\\p{Nd}\\p{Pc}';

/**
 * A regex source matching any of the ports as a whole number; compile it with the 'u' flag (and 'g' to find all).
 * The boundaries keep '21807' from matching inside '1.21807.0' or 'id-21807'. Ports are not escaped, as in the POC.
 */
export function getPortPattern(ports: readonly string[]): string {
  return `(?<![${WORD}.-])(?:${ports.join('|')})(?![${WORD}.-])`;
}

// Every file under a folder, hidden ones included; symbolic links to folders are not followed (Get-ChildItem -Recurse).
function listFiles(root: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(full));
    else if (entry.isFile()) files.push(full);
    else if (entry.isSymbolicLink()) {
      try {
        if (statSync(full).isFile()) files.push(full);
      } catch {
        // A dangling link is not a file.
      }
    }
  }
  return files;
}

/** The candidate ports that the text files under a folder mention, in the order the candidates were given. */
export function getUsedPort(rootPath: string, candidatePorts: readonly string[]): string[] {
  const pattern = new RegExp(getPortPattern(candidatePorts), 'gu');
  const found = new Set<string>();
  for (const file of listFiles(rootPath)) {
    const content = readFileSync(file, 'utf8').replace(/^﻿/, '');
    if (!content || content.includes('\0')) continue;
    for (const match of content.matchAll(pattern)) found.add(match[0]);
  }
  return candidatePorts.filter((port) => found.has(port));
}

/**
 * Rewrites port numbers in every text file under a folder, following a map of old port -> new port, and returns the
 * number of files changed. A file keeps its UTF-8 BOM if it had one (the CI XML files do).
 */
export function updatePortReference(rootPath: string, portMap: Record<string, string | number> | Map<string, string | number>): number {
  const entries = portMap instanceof Map ? [...portMap.entries()] : Object.entries(portMap);
  const lookup = new Map(entries.map(([from, to]) => [String(from), String(to)]));
  const pattern = new RegExp(getPortPattern([...lookup.keys()]), 'gu');
  let changedCount = 0;
  for (const file of listFiles(rootPath)) {
    const bytes = readFileSync(file);
    const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    let content = bytes.toString('utf8');
    if (hasBom) content = content.substring(1);
    if (!content || content.includes('\0')) continue;
    const updated = content.replace(pattern, (match) => lookup.get(match) ?? '');
    if (updated === content) continue;
    writeFileSync(file, (hasBom ? '﻿' : '') + updated, 'utf8');
    changedCount++;
  }
  return changedCount;
}
