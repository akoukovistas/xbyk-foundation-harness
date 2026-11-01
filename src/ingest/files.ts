// Walking a source project: every file under the root except build output, dependencies and version control, as
// paths relative to the root with forward slashes. A source project is input, never executed: nothing here runs it.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const SKIPPED_DIRECTORIES = new Set(['.git', '.vs', '.idea', 'node_modules', 'bin', 'obj', 'packages', 'dist', 'build']);

/** Relative paths of every file under `root`, skipping folders `skip` accepts (relative path, forward slashes). */
export async function listSourceFiles(root: string, skip: (relativeDir: string) => boolean = () => false): Promise<string[]> {
  const found: string[] = [];
  const walk = async (relative: string) => {
    let entries;
    try {
      entries = await readdir(path.join(root, ...relative.split('/').filter(Boolean)), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name.toLowerCase()) || skip(child)) continue;
        await walk(child);
      } else if (entry.isFile()) {
        found.push(child);
      }
    }
  };
  await walk('');
  return found.sort();
}

/** A file's text with a leading BOM removed. */
export async function readText(root: string, relative: string): Promise<string> {
  return (await readFile(path.join(root, ...relative.split('/')), 'utf8')).replace(/^﻿/, '');
}

/** 1-based line number of an offset. */
export function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}
