#!/usr/bin/env node
// Self-contained structural validator for design-content-model.
import { readFile } from 'node:fs/promises'

const path = process.argv[2]
if (!path) {
  console.error('Usage: node validate-content-model.mjs <content-model.json>')
  process.exitCode = 2
} else {
  const model = JSON.parse(await readFile(path, 'utf8'))
  const findings = []
  const types = Array.isArray(model.contentTypes) ? model.contentTypes : []
  const schemas = new Map((model.reusableFieldSchemas ?? []).map((schema) => [schema.name, schema]))
  const typeNames = new Set(types.map((type) => type.name))
  const add = (ruleId, path, message) => findings.push({ ruleId, severity: 'error', path, message })
  const duplicates = (values) => values.length !== new Set(values.map((value) => String(value).normalize('NFKC').toLocaleLowerCase())).size

  if (types.length === 0) add('content-types', 'contentTypes', 'At least one content type is required by the output contract.')
  if (duplicates(types.map((type) => type.name))) add('unique-content-type-names', 'contentTypes', 'Content type names must be unique.')
  if (duplicates([...schemas.keys()])) add('unique-schema-names', 'reusableFieldSchemas', 'Reusable schema names must be unique.')

  for (const [index, type] of types.entries()) {
    const fields = [
      ...(type.fields ?? []),
      ...(type.reusableFieldSchemas ?? []).flatMap((name) => schemas.get(name)?.fields ?? []),
    ]
    if (duplicates(fields.map((field) => field.name))) add('unique-effective-fields', `contentTypes[${index}]`, 'Direct and inherited field names must be unique.')
    for (const [fieldIndex, field] of fields.entries()) {
      for (const target of field.formComponentConfiguration?.allowedContentTypes ?? []) if (!typeNames.has(target)) add('selector-target', `contentTypes[${index}].fields[${fieldIndex}]`, `Unknown target ${target}.`)
      if (field.dataType === 'contentitemreference' || field.dataType === 'webpages' || field.dataType === 'taxonomy') {
        const minimum = field.formComponentConfiguration?.minimumNumberOfSelectedItems
        const maximum = field.formComponentConfiguration?.maximumNumberOfSelectedItems
        if (!Number.isInteger(minimum) || minimum < 0 || !Number.isInteger(maximum) || maximum < 1 || minimum > maximum) add('selector-limits', `contentTypes[${index}].fields[${fieldIndex}]`, 'Selector limits must satisfy 0 <= minimum <= maximum.')
        if (field.required !== (minimum > 0)) add('selector-required', `contentTypes[${index}].fields[${fieldIndex}].required`, 'Required state must match the selector minimum.')
      }
    }
    for (const schema of type.reusableFieldSchemas ?? []) if (!schemas.has(schema)) add('schema-reference', `contentTypes[${index}].reusableFieldSchemas`, `Unknown reusable field schema ${schema}.`)
    for (const [mappingIndex, mapping] of (type.semanticAttributeMappings ?? []).entries()) if (!fields.some((field) => field.name === mapping.fieldName)) add('semantic-mapping-field', `contentTypes[${index}].semanticAttributeMappings[${mappingIndex}]`, `Unknown mapped field ${mapping.fieldName}.`)
  }

  const result = { valid: findings.length === 0, findings }
  console.log(JSON.stringify(result, null, 2))
  if (!result.valid) process.exitCode = 1
}
