// The sales CLI's content model is a Markdown document (assets/skills/content-modeling/SKILL.md template: Languages,
// Reusable field schemas, Reusable content types, Page types, Page templates, Taxonomies, Content folders,
// Sections, Widgets, Diagram, Assumptions). This parses it into the POC / sales content-model JSON
// (schemas/content-model.v1.schema.json, the P2 output shape) - but only claims success when the mapping is
// faithful: every table has the template's columns, every data type maps to an Xperience data type, every field can
// be typed, and the result passes the schema and the ported validator rules. Anything less is reported as problems
// and the caller keeps the document as evidence for the model step instead of guessing.

export interface ParsedModel {
  model: Record<string, unknown>;
  /** Why the mapping is not faithful; empty when it is. */
  problems: string[];
  /** Fields whose type was inferred from their name (page-type own fields): faithful, but medium confidence. */
  inferred: string[];
  namespace?: string;
  site?: string;
  languages: { code: string; displayName: string; culture: string; role: string }[];
}

interface Table {
  header: string[];
  rows: string[][];
  line: number;
}

interface Section {
  title: string;
  lines: { text: string; line: number }[];
}

const DATA_TYPES: Record<string, string> = {
  text: 'text',
  'long text': 'longtext',
  'rich text (html)': 'richtext',
  'rich text': 'richtext',
  number: 'integer',
  integer: 'integer',
  decimal: 'decimal',
  'decimal number': 'decimal',
  boolean: 'boolean',
  'true/false': 'boolean',
  date: 'date',
  'date and time': 'datetime',
  'pages and reusable content': 'contentitemreference',
  'content items': 'contentitemreference',
  'reusable content': 'contentitemreference',
  pages: 'webpages',
  taxonomy: 'taxonomy',
  'content item asset': 'contentitemasset',
  asset: 'contentitemasset',
};

const SELECTOR_TYPES = new Set(['contentitemreference', 'webpages', 'taxonomy']);

/** Code spans of a cell: `Brand.Type` -> Brand.Type. */
function codes(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
}

function plain(cell: string): string {
  return cell.replace(/`/g, '').trim();
}

function isEmptyCell(cell: string): boolean {
  return /^(–|—|-|n\/a|none|)$/i.test(plain(cell));
}

function splitRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '`') inCode = !inCode;
    if (ch === '\\' && text[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function tablesIn(lines: { text: string; line: number }[]): Table[] {
  const tables: Table[] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].text.trim().startsWith('|') || !/^\s*\|?\s*:?-{2,}/.test(lines[i + 1].text)) continue;
    const header = splitRow(lines[i].text).map((h) => plain(h).toLowerCase());
    const rows: string[][] = [];
    let j = i + 2;
    for (; j < lines.length && lines[j].text.trim().startsWith('|'); j++) rows.push(splitRow(lines[j].text));
    tables.push({ header, rows, line: lines[i].line });
    i = j - 1;
  }
  return tables;
}

function column(table: Table, ...names: string[]): number {
  return table.header.findIndex((h) => names.some((n) => h === n || h.startsWith(n)));
}

function sectionsOf(text: string): { title?: string; intro: string[]; sections: Section[] } {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const sections: Section[] = [];
  let title: string | undefined;
  const intro: string[] = [];
  let current: Section | null = null;
  let fenced = false;
  lines.forEach((raw, index) => {
    if (/^\s*```/.test(raw)) fenced = !fenced;
    if (!fenced && /^# /.test(raw) && title === undefined) {
      title = raw.slice(2).trim();
      return;
    }
    if (!fenced && /^## /.test(raw)) {
      current = { title: raw.slice(3).trim(), lines: [] };
      sections.push(current);
      return;
    }
    if (current) (current as Section).lines.push({ text: raw, line: index + 1 });
    else intro.push(raw);
  });
  return { title, intro, sections };
}

/** `### `Name` – what; attached to: A, B; seen: ...` -> its parts. */
function subsections(section: Section): { heading: string; name?: string; parts: Record<string, string>; description: string; lines: { text: string; line: number }[]; line: number }[] {
  const out: ReturnType<typeof subsections> = [];
  let current: (typeof out)[number] | null = null;
  for (const entry of section.lines) {
    const match = /^###\s+(.*)$/.exec(entry.text);
    if (match) {
      const heading = match[1].trim();
      const name = codes(heading)[0];
      const rest = heading.replace(/^`[^`]*`\s*/, '').replace(/^[–—-]\s*/, '');
      const pieces = rest.split(';').map((p) => p.trim()).filter(Boolean);
      const parts: Record<string, string> = {};
      const free: string[] = [];
      for (const piece of pieces) {
        // `attached to: A`, `seen: ...`, `schemas: ...`; a template heading says `for `Type`` without a colon.
        const kv = /^(attached to|seen|schemas|folder|used by)\s*:\s*(.*)$/i.exec(piece) ?? /^(for)\s*:?\s+(`.*)$/i.exec(piece);
        if (kv) parts[kv[1].toLowerCase()] = kv[2].trim();
        else free.push(piece);
      }
      current = { heading, name, parts, description: free.join('; '), lines: [], line: entry.line };
      out.push(current);
    } else if (current) {
      current.lines.push(entry);
    }
  }
  return out;
}

interface FieldResult {
  field?: Record<string, unknown>;
  problem?: string;
}

/** One field row of a schema or type table. */
function fieldFromRow(table: Table, row: string[], owner: string): FieldResult {
  const at = (index: number) => (index >= 0 ? row[index] ?? '' : '');
  const name = codes(at(column(table, 'field')))[0] ?? plain(at(column(table, 'field')));
  if (!name) return { problem: `${owner}: a field row has no field name` };
  const typeCell = plain(at(column(table, 'data type'))).toLowerCase();
  const dataType = DATA_TYPES[typeCell] ?? DATA_TYPES[typeCell.replace(/\s*\(.*\)$/, '')];
  if (!dataType) return { problem: `${owner}.${name}: data type '${plain(at(column(table, 'data type')))}' has no Xperience equivalent in the mapping` };
  const componentCell = at(column(table, 'form component'));
  const formComponent = plain(componentCell.replace(/\(.*\)\s*$/, '')) || undefined;
  const requiredCell = plain(at(column(table, 'required'))).toLowerCase();
  const required = /^(yes|true|required|y)$/.test(requiredCell);
  const guidance = plain(at(column(table, 'guidance', 'note')));
  const validationCell = plain(at(column(table, 'validation')));
  const field: Record<string, unknown> = { name, dataType, required, ...(formComponent ? { formComponent } : {}) };
  if (guidance && !isEmptyCell(guidance)) field.instructions = guidance;
  if (validationCell && !isEmptyCell(validationCell)) field.validation = validationCell.split(/,\s*(?=[A-Z])/).map((v) => v.trim()).filter(Boolean);
  const inside = /\((.*)\)\s*$/.exec(componentCell)?.[1] ?? '';
  if (dataType === 'taxonomy') {
    const taxonomy = codes(inside)[0] ?? codes(componentCell)[0];
    if (taxonomy) field.taxonomy = taxonomy;
  }
  if (/dropdown/i.test(componentCell) && inside) {
    field.options = inside.replace(/`/g, '').split(/[,/]/).map((o) => o.trim()).filter(Boolean);
  }
  if (SELECTOR_TYPES.has(dataType)) {
    const config: Record<string, unknown> = {};
    const targets = codes(inside);
    if (targets.length > 0 && dataType === 'contentitemreference') {
      if (/schema/i.test(inside)) config.allowedSchemas = targets;
      else config.allowedTypes = targets;
    }
    const max = /\bmax(?:imum)?\.?\s*(\d+)/i.exec(inside)?.[1];
    const min = /\bmin(?:imum)?\.?\s*(\d+)/i.exec(inside)?.[1];
    const minimum = min !== undefined ? Number(min) : required ? 1 : 0;
    config.minimumNumberOfSelectedItems = minimum;
    if (max !== undefined) config.maximumNumberOfSelectedItems = Number(max);
    field.formComponentConfiguration = config;
    field.required = minimum > 0;
    if (max === undefined) return { field, problem: `${owner}.${name}: the selector states no maximum number of items (the P2 selector-limit repair decides it)` };
  }
  return { field };
}

function fieldsFromTables(lines: { text: string; line: number }[], owner: string, problems: string[]): Record<string, unknown>[] {
  const tables = tablesIn(lines);
  if (tables.length === 0) {
    problems.push(`${owner}: no field table`);
    return [];
  }
  const fields: Record<string, unknown>[] = [];
  for (const table of tables) {
    if (column(table, 'field') < 0 || column(table, 'data type') < 0) {
      problems.push(`${owner}: a table without Field and Data type columns (line ${table.line})`);
      continue;
    }
    for (const row of table.rows) {
      const { field, problem } = fieldFromRow(table, row, owner);
      if (problem) problems.push(problem);
      if (field) fields.push(field);
    }
  }
  return fields;
}

/** The type of a page-type own field named in prose, from the template's naming rules; undefined when unclear. */
function pageFieldFromText(text: string, owner: string, inferred: string[]): FieldResult {
  const name = codes(text)[0];
  if (!name) return { problem: `${owner}: own field '${text}' has no code name` };
  const inside = /\((.*)\)/.exec(text)?.[1] ?? '';
  if (/→|->/.test(inside) || /→|->/.test(text)) {
    const targets = codes(inside);
    const max = /\bmax(?:imum)?\.?\s*(\d+)/i.exec(inside)?.[1];
    const pages = /page/i.test(inside) && !/schema|type/i.test(inside);
    const config: Record<string, unknown> = { minimumNumberOfSelectedItems: 0 };
    if (targets.length > 0) config[/schema/i.test(inside) ? 'allowedSchemas' : 'allowedTypes'] = targets;
    if (max !== undefined) config.maximumNumberOfSelectedItems = Number(max);
    const field = { name, dataType: pages ? 'webpages' : 'contentitemreference', required: false, formComponent: pages ? 'Page selector' : 'Combined content selector', formComponentConfiguration: config };
    return max === undefined ? { field, problem: `${owner}.${name}: the selector states no maximum number of items` } : { field };
  }
  const rules: [RegExp, Record<string, unknown>][] = [
    [/(Link|Page|Target)$/, { dataType: 'webpages', formComponent: 'Page selector', formComponentConfiguration: { minimumNumberOfSelectedItems: 0, maximumNumberOfSelectedItems: 1 } }],
    [/(Name|Title|Label|Heading|Caption)$/, { dataType: 'text', formComponent: 'Text input' }],
    [/(Text|Body|Content)$/, { dataType: 'richtext', formComponent: 'Rich text editor' }],
    [/(Summary|Description|Teaser|Intro)$/, { dataType: 'longtext', formComponent: 'Text area' }],
    [/(Date)$/, { dataType: 'date', formComponent: 'Date input' }],
    [/(Url)$/, { dataType: 'text', formComponent: 'Text input', validation: ['URL format'] }],
  ];
  for (const [pattern, shape] of rules) {
    if (pattern.test(name)) {
      inferred.push(`${owner}.${name}`);
      return { field: { name, ...shape, required: false, instructions: `Type inferred from the field name by kfb prepare; the source names the field without a type.` } };
    }
  }
  return { problem: `${owner}.${name}: own field with no stated type, and its name does not tell` };
}

function listCell(cell: string): string[] {
  const named = codes(cell);
  if (named.length > 0) return named;
  return isEmptyCell(cell) ? [] : plain(cell).split(',').map((s) => s.trim()).filter(Boolean);
}

/** Parses the document. `brandHint` is used when the document names no namespace. */
export function parseContentModelMarkdown(text: string, sourceRef: string): ParsedModel {
  const problems: string[] = [];
  const inferred: string[] = [];
  const { title, intro, sections } = sectionsOf(text);
  const site = title?.replace(/^content model:\s*/i, '').trim() || undefined;
  const introText = intro.join('\n');
  const namespace = /namespace\s+`([^`]+)`/i.exec(introText)?.[1];
  const summary = intro.map((l) => l.trim()).filter((l) => l && !/^source\s/i.test(l)).join(' ').trim();
  const find = (name: string) => sections.find((s) => s.title.toLowerCase().replace(/[^a-z ]/g, '').trim() === name);
  const known = new Set(['languages', 'reusable field schemas', 'reusable content types', 'page types', 'page templates', 'taxonomies', 'content folders', 'sections', 'widgets', 'diagram', 'assumptions']);
  for (const section of sections) {
    const key = section.title.toLowerCase().replace(/[^a-z ]/g, '').trim();
    if (!known.has(key)) problems.push(`unknown section "## ${section.title}": not mapped`);
  }

  // ---- languages
  const languages: ParsedModel['languages'] = [];
  const languageSection = find('languages');
  for (const table of languageSection ? tablesIn(languageSection.lines) : []) {
    const code = column(table, 'code');
    const culture = column(table, 'culture');
    for (const row of table.rows) {
      languages.push({ code: plain(row[code] ?? ''), displayName: plain(row[column(table, 'display')] ?? ''), culture: plain(row[culture] ?? ''), role: plain(row[column(table, 'role')] ?? '') });
    }
  }

  // ---- reusable field schemas
  const schemas: Record<string, unknown>[] = [];
  const schemaSection = find('reusable field schemas');
  for (const sub of schemaSection ? subsections(schemaSection) : []) {
    if (!sub.name) {
      problems.push(`schema heading without a code name: "### ${sub.heading}"`);
      continue;
    }
    schemas.push({
      name: sub.name,
      description: sub.description,
      usedBy: listCell(sub.parts['attached to'] ?? ''),
      fields: fieldsFromTables(sub.lines, sub.name, problems),
    });
  }

  // ---- reusable content types
  const contentTypes: Record<string, unknown>[] = [];
  const typeSection = find('reusable content types');
  for (const sub of typeSection ? subsections(typeSection) : []) {
    if (!sub.name) {
      problems.push(`type heading without a code name: "### ${sub.heading}"`);
      continue;
    }
    const attached = listCell(sub.parts.schemas ?? '');
    contentTypes.push({
      name: sub.name,
      useFor: 'Reusable content',
      description: sub.description,
      evidence: sub.parts.seen ? [sub.parts.seen] : [],
      reusableFieldSchemas: attached,
      fields: fieldsFromTables(sub.lines, sub.name, problems),
    });
  }
  // A schema's "attached to" list is the other half of the same fact.
  for (const schema of schemas) {
    for (const typeName of schema.usedBy as string[]) {
      const type = contentTypes.find((t) => t.name === typeName);
      if (type && !(type.reusableFieldSchemas as string[]).includes(schema.name as string)) (type.reusableFieldSchemas as string[]).push(schema.name as string);
    }
  }

  // ---- page types
  const pageSection = find('page types');
  const pageTables = pageSection ? tablesIn(pageSection.lines) : [];
  if (pageSection && pageTables.length === 0) problems.push('page types: no table');
  for (const table of pageTables) {
    const nameColumn = column(table, 'page type');
    if (nameColumn < 0) {
      problems.push(`page types: a table without a "Page type" column (line ${table.line})`);
      continue;
    }
    for (const row of table.rows) {
      const name = codes(row[nameColumn] ?? '')[0];
      if (!name) {
        problems.push(`page types: a row without a code name: ${row.join(' | ')}`);
        continue;
      }
      const ownCell = row[column(table, 'own fields')] ?? '';
      const fields: Record<string, unknown>[] = [];
      if (!isEmptyCell(ownCell)) {
        // Split on commas outside parentheses: `A` (→ `X`, max 1), `B`
        const parts: string[] = [];
        let depth = 0;
        let current = '';
        for (const ch of ownCell) {
          if (ch === '(') depth++;
          if (ch === ')') depth--;
          if (ch === ',' && depth === 0) {
            parts.push(current);
            current = '';
          } else {
            current += ch;
          }
        }
        parts.push(current);
        for (const part of parts.map((p) => p.trim()).filter(Boolean)) {
          const { field, problem } = pageFieldFromText(part, name, inferred);
          if (problem) problems.push(problem);
          if (field) fields.push(field);
        }
      }
      const role = plain(row[column(table, 'role')] ?? '');
      contentTypes.push({
        name,
        useFor: 'Pages',
        role,
        description: role,
        evidence: [plain(row[column(table, 'example')] ?? ''), `count ${plain(row[column(table, 'count')] ?? '')}`].filter((e) => e && !isEmptyCell(e) && e !== 'count '),
        allowedChildren: listCell(row[column(table, 'allowed children')] ?? ''),
        templates: listCell(row[column(table, 'templates')] ?? ''),
        reusableFieldSchemas: [],
        fields,
      });
    }
  }
  // Schemas attached to page types by their "attached to" list.
  for (const schema of schemas) {
    for (const typeName of schema.usedBy as string[]) {
      const type = contentTypes.find((t) => t.name === typeName && t.useFor === 'Pages');
      if (type && !(type.reusableFieldSchemas as string[]).includes(schema.name as string)) (type.reusableFieldSchemas as string[]).push(schema.name as string);
    }
  }

  // ---- page templates
  const templates: Record<string, unknown>[] = [];
  const templateSection = find('page templates');
  for (const sub of templateSection ? subsections(templateSection) : []) {
    if (!sub.name) {
      problems.push(`template heading without a code name: "### ${sub.heading}"`);
      continue;
    }
    const prose = sub.lines.map((l) => l.text.trim()).filter((l) => l && !l.startsWith('|'));
    const areas = tablesIn(sub.lines).flatMap((table) => table.rows.map((row) => ({
      name: codes(row[column(table, 'editable area')] ?? '')[0] ?? plain(row[0] ?? ''),
      defaultSection: codes(row[column(table, 'default section')] ?? '')[0],
      allowedSections: plain(row[column(table, 'allowed sections')] ?? ''),
      allowedWidgets: plain(row[column(table, 'allowed widgets')] ?? ''),
    })));
    templates.push({
      name: sub.name,
      contentTypes: listCell(sub.parts.for ?? ''),
      evidence: sub.parts.seen ? [sub.parts.seen] : [],
      renders: prose.find((l) => /^fixed regions/i.test(l)) ?? '',
      editableAreas: areas.map((a) => a.name),
      editableAreaDetails: areas,
      properties: prose.find((l) => /^properties/i.test(l))?.replace(/^properties:\s*/i, '') ?? '',
    });
  }

  // ---- taxonomies, folders, sections, widgets
  const taxonomies: Record<string, unknown>[] = [];
  const taxonomySection = find('taxonomies');
  for (const table of taxonomySection ? tablesIn(taxonomySection.lines) : []) {
    for (const row of table.rows) {
      const name = codes(row[column(table, 'taxonomy')] ?? '')[0] ?? plain(row[0] ?? '');
      if (!name) continue;
      const tags = plain(row[column(table, 'tags')] ?? '').split(/[,;]/).map((t) => t.trim()).filter((t) => t && !isEmptyCell(t));
      taxonomies.push({ name, terms: tags.map((title) => ({ title, children: [] })), appliedTo: listCell(row[column(table, 'applied')] ?? '') });
    }
  }
  const contentFolders: Record<string, unknown>[] = [];
  const folderSection = find('content folders');
  for (const table of folderSection ? tablesIn(folderSection.lines) : []) {
    for (const row of table.rows) {
      const folder = codes(row[column(table, 'folder')] ?? '')[0] ?? plain(row[0] ?? '');
      const holds = listCell(row[column(table, 'holds')] ?? '');
      contentFolders.push({ path: folder, holds, note: plain(row[column(table, 'note')] ?? '') });
      for (const typeName of holds) {
        const type = contentTypes.find((t) => t.name === typeName);
        if (type && !type.contentFolder) type.contentFolder = folder;
      }
    }
  }
  const pbSections: Record<string, unknown>[] = [];
  const sectionSection = find('sections');
  for (const table of sectionSection ? tablesIn(sectionSection.lines) : []) {
    for (const row of table.rows) {
      const name = codes(row[column(table, 'section')] ?? '')[0];
      if (name) pbSections.push({ name, description: plain(row[column(table, 'layout')] ?? ''), properties: plain(row[column(table, 'properties')] ?? '') });
    }
  }
  const widgets: Record<string, unknown>[] = [];
  const widgetSection = find('widgets');
  for (const table of widgetSection ? tablesIn(widgetSection.lines) : []) {
    for (const row of table.rows) {
      const name = codes(row[column(table, 'widget')] ?? '')[0];
      if (!name) continue;
      const shows = row[column(table, 'shows')] ?? '';
      const propertiesCell = row[column(table, 'properties')] ?? '';
      widgets.push({
        name,
        contentMode: /own content/i.test(shows) ? 'OwnContent' : 'ReferencedContent',
        description: plain(shows),
        shows: codes(shows).filter((c) => c.includes('.')),
        properties: codes(propertiesCell).filter((c) => !c.includes('.')).map((propertyName) => ({ name: propertyName })),
        propertiesText: plain(propertiesCell),
      });
    }
  }

  const assumptionSection = find('assumptions');
  const assumptions = (assumptionSection?.lines ?? []).map((l) => /^\s*[-*]\s+(.*)$/.exec(l.text)?.[1]?.trim()).filter((s): s is string => Boolean(s) && s !== '…' && s !== '...').map((statement) => ({ statement }));

  // ---- relationships from selector fields
  const relationships: Record<string, unknown>[] = [];
  for (const owner of [...contentTypes, ...schemas]) {
    for (const field of owner.fields as Record<string, any>[]) {
      if (!SELECTOR_TYPES.has(field.dataType) || field.dataType === 'taxonomy') continue;
      const config = field.formComponentConfiguration ?? {};
      for (const target of [...(config.allowedTypes ?? []), ...(config.allowedSchemas ?? [])]) {
        relationships.push({ from: `${owner.name}.${field.name}`, to: target, cardinality: `${config.minimumNumberOfSelectedItems ?? 0}..${config.maximumNumberOfSelectedItems ?? 'n'}` });
      }
    }
  }
  if (contentTypes.length === 0) problems.push('no content type was found (no Reusable content types and no Page types table)');

  const primary = languages.find((l) => /default|primary|crawled/i.test(l.role)) ?? languages[0];
  const model: Record<string, unknown> = {
    schemaVersion: 1,
    kind: 'proposed-content-model',
    knowledge: { skill: 'content-modeling (sales agent CLI)', version: 'markdown template', officialSources: [] },
    requirements: {
      businessGoals: summary ? [summary] : [],
      audiences: [],
      journeys: [],
      approach: 'Reconstruction from a crawl by the sales agent CLI content-modeling skill; parsed from its Markdown by kfb prepare.',
      channels: site ? [{ name: site, type: 'Website' }] : [],
      languages: {
        primary: primary?.culture || undefined,
        inScope: primary?.culture ? [primary.culture] : [],
        proposedBySource: languages,
        note: 'The sales demo always proposes a second language; which languages are built is the owner\'s decision (scope/scope.json, kfb confirm).',
      },
      assumptions,
      exclusions: [],
    },
    reusableFieldSchemas: schemas,
    taxonomies,
    contentTypes,
    contentFolders,
    relationships,
    pageBuilder: { templates, sections: pbSections, widgets },
    rationale: [],
    evidence: [`sales agent CLI content model ${sourceRef}`],
    ...(namespace ? { namespace } : {}),
  };
  return { model, problems, inferred, namespace, site, languages };
}
