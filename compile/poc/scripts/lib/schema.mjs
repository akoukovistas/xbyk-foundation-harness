// A small JSON Schema 2020-12 validator, covering exactly the keywords
// `ingest/stage-spec.schema.json` uses.
//
// Why not a dependency: the schema is frozen and small, the gate has to report a path the spec
// writer can act on (`routes[3].variants.en-US.path`), and a pinned validator is one more
// supply-chain surface in a pipeline whose whole job is to be reproducible offline. Every keyword
// it does not implement is REPORTED rather than ignored, so the schema cannot quietly grow past
// the validator.

const SUPPORTED = new Set([
  '$schema', '$id', '$ref', '$defs', 'title', 'description', 'default', 'examples', 'deprecated',
  'type', 'enum', 'const', 'required', 'properties', 'additionalProperties', 'propertyNames',
  'items', 'prefixItems', 'minItems', 'maxItems', 'uniqueItems', 'minProperties', 'maxProperties',
  'minLength', 'maxLength', 'pattern', 'format', 'minimum', 'maximum', 'exclusiveMinimum',
  'exclusiveMaximum', 'multipleOf', 'allOf', 'anyOf', 'oneOf', 'not',
])

/**
 * @param {unknown} value
 * @param {object} schema
 * @returns {{ valid: boolean, errors: {path: string, message: string}[] }}
 */
export function validate (value, schema) {
  const errors = []
  const root = schema
  walk(value, schema, '', { root, errors })
  return { valid: errors.length === 0, errors }
}

/** Keywords present in the schema that this validator does not implement. */
export function unsupportedKeywords (schema, path = '') {
  const found = []
  if (schema === null || typeof schema !== 'object') return found
  if (Array.isArray(schema)) {
    schema.forEach((entry, index) => found.push(...unsupportedKeywords(entry, `${path}[${index}]`)))
    return found
  }
  for (const [key, child] of Object.entries(schema)) {
    if (!SUPPORTED.has(key) && path.endsWith('/properties') === false && !/\/(properties|\$defs)$/.test(path)) {
      found.push(`${path}/${key}`)
    }
    if (key === 'properties' || key === '$defs') {
      for (const [name, sub] of Object.entries(child ?? {})) found.push(...unsupportedKeywords(sub, `${path}/${key}/${name}`))
    } else if (typeof child === 'object' && child !== null) {
      found.push(...unsupportedKeywords(child, `${path}/${key}`))
    }
  }
  return found
}

function walk (value, schema, path, context) {
  if (schema === true || schema === undefined) return
  if (schema === false) return fail(context, path, 'no value is valid here')
  if (schema.$ref !== undefined) {
    const resolved = resolveRef(schema.$ref, context.root)
    if (resolved === undefined) return fail(context, path, `unresolvable $ref ${schema.$ref}`)
    walk(value, resolved, path, context)
    // A sibling keyword next to $ref still applies in 2020-12.
    const { $ref, ...rest } = schema
    if (Object.keys(rest).length > 0) walk(value, rest, path, context)
    return
  }

  if (schema.const !== undefined && !deepEqual(value, schema.const)) {
    return fail(context, path, `must equal ${JSON.stringify(schema.const)}`)
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => deepEqual(option, value))) {
    return fail(context, path, `must be one of ${schema.enum.map((option) => JSON.stringify(option)).join(', ')}, got ${JSON.stringify(value)}`)
  }
  if (schema.type !== undefined && !matchesType(value, schema.type)) {
    return fail(context, path, `must be ${[schema.type].flat().join(' or ')}, got ${typeName(value)}`)
  }

  if (Array.isArray(schema.allOf)) for (const sub of schema.allOf) walk(value, sub, path, context)
  if (Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf.map((sub) => validateBranch(value, sub, path, context.root))
    if (!branches.some((branch) => branch.length === 0)) {
      fail(context, path, `does not match any allowed shape (${branches.flat().map((error) => error.message).join('; ')})`)
    }
  }
  if (Array.isArray(schema.oneOf)) {
    const matched = schema.oneOf.filter((sub) => validateBranch(value, sub, path, context.root).length === 0)
    if (matched.length !== 1) fail(context, path, `must match exactly one allowed shape, matched ${matched.length}`)
  }
  if (schema.not !== undefined && validateBranch(value, schema.not, path, context.root).length === 0) {
    fail(context, path, 'must not match the excluded shape')
  }

  if (typeof value === 'string') walkString(value, schema, path, context)
  if (typeof value === 'number') walkNumber(value, schema, path, context)
  if (Array.isArray(value)) walkArray(value, schema, path, context)
  else if (value !== null && typeof value === 'object') walkObject(value, schema, path, context)
}

function walkString (value, schema, path, context) {
  if (schema.minLength !== undefined && value.length < schema.minLength) fail(context, path, `must be at least ${schema.minLength} characters`)
  if (schema.maxLength !== undefined && value.length > schema.maxLength) fail(context, path, `must be at most ${schema.maxLength} characters`)
  if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) fail(context, path, `must match ${schema.pattern}, got ${JSON.stringify(value)}`)
  if (schema.format === 'uri' && !isUri(value)) fail(context, path, `must be an absolute URI, got ${JSON.stringify(value)}`)
  if (schema.format === 'date-time' && Number.isNaN(Date.parse(value))) fail(context, path, 'must be an ISO date-time')
}

function walkNumber (value, schema, path, context) {
  if (schema.type === 'integer' && !Number.isInteger(value)) fail(context, path, 'must be an integer')
  if (schema.minimum !== undefined && value < schema.minimum) fail(context, path, `must be >= ${schema.minimum}`)
  if (schema.maximum !== undefined && value > schema.maximum) fail(context, path, `must be <= ${schema.maximum}`)
  if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) fail(context, path, `must be > ${schema.exclusiveMinimum}`)
  if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) fail(context, path, `must be < ${schema.exclusiveMaximum}`)
  if (schema.multipleOf !== undefined && value % schema.multipleOf !== 0) fail(context, path, `must be a multiple of ${schema.multipleOf}`)
}

function walkArray (value, schema, path, context) {
  if (schema.minItems !== undefined && value.length < schema.minItems) fail(context, path, `must have at least ${schema.minItems} item(s), has ${value.length}`)
  if (schema.maxItems !== undefined && value.length > schema.maxItems) fail(context, path, `must have at most ${schema.maxItems} item(s), has ${value.length}`)
  if (schema.uniqueItems === true) {
    const seen = new Set(value.map((entry) => JSON.stringify(entry)))
    if (seen.size !== value.length) fail(context, path, 'items must be unique')
  }
  if (Array.isArray(schema.prefixItems)) {
    schema.prefixItems.forEach((sub, index) => {
      if (index < value.length) walk(value[index], sub, `${path}[${index}]`, context)
    })
  }
  if (schema.items !== undefined) {
    const start = Array.isArray(schema.prefixItems) ? schema.prefixItems.length : 0
    for (let index = start; index < value.length; index += 1) walk(value[index], schema.items, `${path}[${index}]`, context)
  }
}

function walkObject (value, schema, path, context) {
  const keys = Object.keys(value)
  if (schema.minProperties !== undefined && keys.length < schema.minProperties) fail(context, path, `must have at least ${schema.minProperties} propert(ies), has ${keys.length}`)
  if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) fail(context, path, `must have at most ${schema.maxProperties} propert(ies), has ${keys.length}`)
  for (const name of schema.required ?? []) {
    if (!Object.hasOwn(value, name)) fail(context, path, `missing required property "${name}"`)
  }
  for (const [name, sub] of Object.entries(schema.properties ?? {})) {
    if (Object.hasOwn(value, name)) walk(value[name], sub, join(path, name), context)
  }
  if (schema.propertyNames !== undefined) {
    for (const name of keys) walk(name, schema.propertyNames, `${join(path, name)} (property name)`, context)
  }
  if (schema.additionalProperties !== undefined) {
    const declared = new Set(Object.keys(schema.properties ?? {}))
    for (const name of keys) {
      if (declared.has(name)) continue
      if (schema.additionalProperties === false) fail(context, path, `unexpected property "${name}"`)
      else walk(value[name], schema.additionalProperties, join(path, name), context)
    }
  }
}

function validateBranch (value, schema, path, root) {
  const errors = []
  walk(value, schema, path, { root, errors })
  return errors
}

function resolveRef (ref, root) {
  if (!ref.startsWith('#')) return undefined
  let node = root
  for (const segment of ref.slice(1).split('/').filter(Boolean)) {
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~')
    if (node === undefined || node === null) return undefined
    node = node[key]
  }
  return node
}

function matchesType (value, type) {
  return [type].flat().some((entry) => {
    switch (entry) {
      case 'string': return typeof value === 'string'
      case 'number': return typeof value === 'number' && Number.isFinite(value)
      case 'integer': return Number.isInteger(value)
      case 'boolean': return typeof value === 'boolean'
      case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value)
      case 'array': return Array.isArray(value)
      case 'null': return value === null
      default: return false
    }
  })
}

function typeName (value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (value === undefined) return 'undefined'
  return typeof value
}

function isUri (value) {
  try {
    const url = new URL(value)
    return url.protocol !== ''
  } catch {
    return false
  }
}

function deepEqual (left, right) {
  return JSON.stringify(sorted(left)) === JSON.stringify(sorted(right))
}

function sorted (value) {
  if (Array.isArray(value)) return value.map(sorted)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
}

function join (path, name) {
  return path === '' ? name : `${path}.${name}`
}

function fail (context, path, message) {
  context.errors.push({ path: path === '' ? '(root)' : path, message })
}
