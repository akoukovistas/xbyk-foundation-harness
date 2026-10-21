// File and JSON helpers shared by the ingest scripts.
//
// Every JSON artifact is written with sorted object keys and a trailing newline so a re-run over
// unchanged inputs produces a byte-identical file: the pipeline is resumable and diffable only if
// its outputs are stable.

import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

export async function ensureDir (path) {
  await mkdir(path, { recursive: true })
  return path
}

export async function exists (path) {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}

export async function readJson (path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (fallback !== undefined && error?.code === 'ENOENT') return fallback
    throw error
  }
}

/** Write pretty JSON with deterministic key order. */
export async function writeJson (path, value) {
  await ensureDir(dirname(path))
  await writeFile(path, `${JSON.stringify(sortKeys(value), undefined, 2)}\n`, 'utf8')
  return path
}

export async function writeText (path, text) {
  await ensureDir(dirname(path))
  await writeFile(path, text.endsWith('\n') ? text : `${text}\n`, 'utf8')
  return path
}

export async function writeBinary (path, buffer) {
  await ensureDir(dirname(path))
  await writeFile(path, buffer)
  return path
}

/**
 * Recursively sort object keys. Arrays keep their order - order is meaningful in every array the
 * pipeline writes (tree order, priority order, page order).
 */
export function sortKeys (value) {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Date) return value.toISOString()
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]))
}

export function sha1 (input) {
  return createHash('sha1').update(input).digest('hex')
}

export function sha256 (input) {
  return createHash('sha256').update(input).digest('hex')
}

/** Copy a directory tree, creating parents. Returns the number of files copied. */
export async function copyDir (from, to, { filter } = {}) {
  let copied = 0
  const entries = await readdir(from, { withFileTypes: true }).catch(() => [])
  for (const entry of [...entries].sort((left, right) => left.name.localeCompare(right.name, 'en'))) {
    const source = join(from, entry.name)
    const target = join(to, entry.name)
    if (entry.isDirectory()) {
      copied += await copyDir(source, target, { filter })
      continue
    }
    if (filter !== undefined && !filter(source)) continue
    await ensureDir(dirname(target))
    await copyFile(source, target)
    copied += 1
  }
  return copied
}

/** All files under `root`, as paths relative to it, in sorted order. */
export async function listFiles (root, { extension } = {}) {
  const found = []
  async function walk (directory) {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (extension === undefined || entry.name.endsWith(extension)) found.push(relative(root, path).split(sep).join('/'))
    }
  }
  await walk(root)
  return found.sort((left, right) => left.localeCompare(right, 'en'))
}

export async function fileSize (path) {
  try {
    return (await stat(path)).size
  } catch {
    return 0
  }
}

export async function removeDir (path) {
  await rm(path, { recursive: true, force: true })
}

export function toPosix (path) {
  return path.split(sep).join('/')
}

export function absolute (path) {
  return resolve(path)
}
