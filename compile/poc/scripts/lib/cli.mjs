// Shared argument parsing for every deterministic ingest script.
//
// One shape for all of them: a declarative option table gives `--help` for free, rejects an
// unknown or valueless flag rather than silently shifting the arguments after it (the mistake the
// vendored crawler documents), and coerces values by declared type.

import process from 'node:process'

/**
 * @typedef {{ type?: 'string'|'number'|'boolean'|'list', default?: unknown, required?: boolean,
 *             describe: string, placeholder?: string }} OptionSpec
 */

/**
 * Parse `argv` against an option table.
 * @param {Record<string, OptionSpec>} spec keyed by long option name without the leading dashes
 * @param {{ argv?: string[], usage: string, description?: string, examples?: string[] }} meta
 * @returns {Record<string, unknown> & { _: string[] }}
 */
export function parseArgs (spec, meta) {
  const argv = meta.argv ?? process.argv.slice(2)
  const values = { _: [] }
  for (const [name, option] of Object.entries(spec)) {
    if (option.default !== undefined) values[camel(name)] = option.default
    else if (option.type === 'list') values[camel(name)] = []
    else if (option.type === 'boolean') values[camel(name)] = false
  }

  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${renderHelp(spec, meta)}\n`)
    process.exit(0)
  }

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) {
      values._.push(token)
      continue
    }
    const [rawName, inlineValue] = splitFlag(token.slice(2))
    const option = spec[rawName]
    if (option === undefined) throw new UsageError(`Unknown option --${rawName}`, spec, meta)
    const type = option.type ?? 'string'
    if (type === 'boolean') {
      // `--flag` means true; `--flag false` and `--flag=false` are both accepted so that a
      // PowerShell caller can pass a computed value without branching on it.
      if (inlineValue !== undefined) values[camel(rawName)] = truthy(inlineValue)
      else if (argv[index + 1] === 'true' || argv[index + 1] === 'false') {
        values[camel(rawName)] = truthy(argv[index + 1])
        index += 1
      } else values[camel(rawName)] = true
      continue
    }
    const value = inlineValue ?? argv[index + 1]
    if (value === undefined || (inlineValue === undefined && value.startsWith('--'))) {
      throw new UsageError(`Missing value for --${rawName}`, spec, meta)
    }
    if (inlineValue === undefined) index += 1
    if (type === 'number') {
      const parsed = Number(value)
      if (Number.isNaN(parsed)) throw new UsageError(`--${rawName} expects a number, got ${value}`, spec, meta)
      values[camel(rawName)] = parsed
    } else if (type === 'list') {
      values[camel(rawName)] = [...(values[camel(rawName)] ?? []), ...value.split(',').map((part) => part.trim()).filter(Boolean)]
    } else {
      values[camel(rawName)] = value
    }
  }

  for (const [name, option] of Object.entries(spec)) {
    if (option.required === true && values[camel(name)] === undefined) {
      throw new UsageError(`--${name} is required`, spec, meta)
    }
  }
  return values
}

export class UsageError extends Error {
  constructor (message, spec, meta) {
    super(message)
    this.name = 'UsageError'
    this.help = renderHelp(spec, meta)
  }
}

export function renderHelp (spec, meta) {
  const lines = []
  if (meta.description !== undefined) lines.push(meta.description, '')
  lines.push(`Usage: ${meta.usage}`, '', 'Options:')
  const width = Math.max(...Object.keys(spec).map((name) => name.length + (spec[name].placeholder?.length ?? 0) + 4), 20)
  for (const [name, option] of Object.entries(spec)) {
    const placeholder = option.type === 'boolean' ? '' : ` <${option.placeholder ?? (option.type ?? 'string')}>`
    const left = `  --${name}${placeholder}`
    const shown = option.default === undefined || option.default === false ? '' : ` (default ${JSON.stringify(option.default)})`
    lines.push(`${left.padEnd(width + 4)}${option.describe}${shown}`)
  }
  lines.push('  --help'.padEnd(width + 4), '')
  if (meta.examples !== undefined && meta.examples.length > 0) {
    lines.push('Examples:')
    for (const example of meta.examples) lines.push(`  ${example}`)
  }
  return lines.join('\n')
}

/**
 * Wrap a script main function so a usage error prints help and exits 2, an unexpected error
 * prints the stack and exits 1, and a returned number becomes the exit code.
 * @param {() => Promise<number|void>} main
 */
export async function runMain (main) {
  try {
    const code = await main()
    process.exitCode = typeof code === 'number' ? code : 0
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n\n${error.help}\n`)
      process.exitCode = 2
      return
    }
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`)
    process.exitCode = 1
  }
}

/** True when this module's importer was started directly rather than imported by a test. */
export function isMain (importMetaUrl) {
  const entry = process.argv[1]
  if (entry === undefined) return false
  return importMetaUrl === new URL(`file:///${entry.replaceAll('\\', '/')}`).href.replace('file:////', 'file:///')
}

function splitFlag (text) {
  const equals = text.indexOf('=')
  return equals === -1 ? [text, undefined] : [text.slice(0, equals), text.slice(equals + 1)]
}

function truthy (value) {
  return value !== 'false' && value !== '0' && value !== 'no'
}

function camel (name) {
  return name.replace(/-([a-z0-9])/g, (_, letter) => letter.toUpperCase())
}
