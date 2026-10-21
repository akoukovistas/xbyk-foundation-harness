// The structural rules of a content model beyond its JSON schema.
//
// Ported from the POC's vendored validator, ingest/scripts/vendor/content-model/validate-content-model.mjs
// (Kentico/xbyk-foundation-poc @ 2e335ae, itself vendored from the sales CLI's design-content-model skill). Same rule
// ids, same conditions, same messages; TypeScript and a function instead of a CLI. One addition, marked below: the
// POC's P2 models name selector targets `allowedTypes` (the vendored rule only reads `allowedContentTypes`), so both
// are checked.

export interface ModelRuleFinding {
  ruleId: string;
  severity: 'error';
  path: string;
  message: string;
}

interface Field {
  name?: string;
  dataType?: string;
  required?: boolean;
  formComponentConfiguration?: {
    allowedContentTypes?: string[];
    allowedTypes?: string[];
    minimumNumberOfSelectedItems?: number;
    maximumNumberOfSelectedItems?: number;
  };
}

interface ContentType {
  name?: string;
  fields?: Field[];
  reusableFieldSchemas?: string[];
  semanticAttributeMappings?: { fieldName?: string }[];
}

const SELECTOR_TYPES = new Set(['contentitemreference', 'webpages', 'taxonomy']);

export function validateModelRules(model: unknown): ModelRuleFinding[] {
  const m = (model ?? {}) as { contentTypes?: ContentType[]; reusableFieldSchemas?: { name?: string; fields?: Field[] }[] };
  const findings: ModelRuleFinding[] = [];
  const types = Array.isArray(m.contentTypes) ? m.contentTypes : [];
  const schemaList = Array.isArray(m.reusableFieldSchemas) ? m.reusableFieldSchemas : [];
  const schemas = new Map(schemaList.map((schema) => [schema.name, schema]));
  const typeNames = new Set(types.map((type) => type.name));
  const add = (ruleId: string, path: string, message: string) => findings.push({ ruleId, severity: 'error', path, message });
  const duplicates = (values: unknown[]) => values.length !== new Set(values.map((value) => String(value).normalize('NFKC').toLocaleLowerCase())).size;

  if (types.length === 0) add('content-types', 'contentTypes', 'At least one content type is required by the output contract.');
  if (duplicates(types.map((type) => type.name))) add('unique-content-type-names', 'contentTypes', 'Content type names must be unique.');
  if (duplicates(schemaList.map((schema) => schema.name))) add('unique-schema-names', 'reusableFieldSchemas', 'Reusable schema names must be unique.');

  for (const [index, type] of types.entries()) {
    const fields: Field[] = [
      ...(type.fields ?? []),
      ...(type.reusableFieldSchemas ?? []).flatMap((name) => schemas.get(name)?.fields ?? []),
    ];
    if (duplicates(fields.map((field) => field.name))) add('unique-effective-fields', `contentTypes[${index}]`, 'Direct and inherited field names must be unique.');
    for (const [fieldIndex, field] of fields.entries()) {
      // Addition: allowedTypes is the name the POC's P2 models use for the same list.
      const targets = [...(field.formComponentConfiguration?.allowedContentTypes ?? []), ...(field.formComponentConfiguration?.allowedTypes ?? [])];
      for (const target of targets) if (!typeNames.has(target)) add('selector-target', `contentTypes[${index}].fields[${fieldIndex}]`, `Unknown target ${target}.`);
      if (SELECTOR_TYPES.has(field.dataType ?? '')) {
        const minimum = field.formComponentConfiguration?.minimumNumberOfSelectedItems;
        const maximum = field.formComponentConfiguration?.maximumNumberOfSelectedItems;
        if (!Number.isInteger(minimum) || minimum! < 0 || !Number.isInteger(maximum) || maximum! < 1 || minimum! > maximum!) add('selector-limits', `contentTypes[${index}].fields[${fieldIndex}]`, 'Selector limits must satisfy 0 <= minimum <= maximum.');
        if (field.required !== ((minimum ?? 0) > 0)) add('selector-required', `contentTypes[${index}].fields[${fieldIndex}].required`, 'Required state must match the selector minimum.');
      }
    }
    for (const schema of type.reusableFieldSchemas ?? []) if (!schemas.has(schema)) add('schema-reference', `contentTypes[${index}].reusableFieldSchemas`, `Unknown reusable field schema ${schema}.`);
    for (const [mappingIndex, mapping] of (type.semanticAttributeMappings ?? []).entries()) if (!fields.some((field) => field.name === mapping.fieldName)) add('semantic-mapping-field', `contentTypes[${index}].semanticAttributeMappings[${mappingIndex}]`, `Unknown mapped field ${mapping.fieldName}.`);
  }
  return findings;
}
