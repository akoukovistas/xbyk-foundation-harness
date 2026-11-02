// What a KX13 page holds, for the migration: its own page type's fields (the coupled table row), the Page Builder
// content (widgets, sections and their properties), the page template and its properties, and the GUIDs other
// content links it by. Read for the pages the migration covers; records.ts writes them as one file per page.
import { quoteSqlName, runSql, type SqlTarget } from '../../../platform/sql/index.ts';
import type { SourcePage } from '../../inventory.ts';
import type { PageData } from '../../records.ts';

type Row = Record<string, unknown>;
const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));

const parseJson = (value: unknown): unknown => {
  const raw = text(value).trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

/** A column value as JSON can carry it: dates as ISO strings, binary left out. */
export function fieldValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return undefined;
  return value;
}

export async function readKenticoPageData(
  target: SqlTarget, database: string, pages: readonly SourcePage[], query?: (sql: string) => Promise<Row[]>,
): Promise<Map<string, PageData>> {
  const run = query ?? (async (sql: string) => (await runSql(target, sql, { database, timeoutSeconds: 1200 })).rows);
  const wanted = new Map(pages.map((page) => [`${page.nodeId}:${page.culture}`, page]));
  const documents = await run(`SELECT d.DocumentNodeID, d.DocumentCulture, d.DocumentGUID, t.NodeGUID, d.DocumentForeignKeyValue, c.ClassName,
  d.DocumentPageBuilderWidgets, d.DocumentPageTemplateConfiguration
FROM CMS_Document d JOIN CMS_Tree t ON t.NodeID = d.DocumentNodeID JOIN CMS_Class c ON c.ClassID = t.NodeClassID`);

  // The coupled rows, one query per page type the pages use, keyed by the type's identity column.
  const classes = await run('SELECT ClassName, ClassTableName FROM CMS_Class WHERE ClassIsDocumentType = 1 AND ClassIsCoupledClass = 1');
  const tableOf = new Map(classes.filter((row) => text(row.ClassTableName)).map((row) => [text(row.ClassName).toLowerCase(), text(row.ClassTableName)]));
  const coupled = new Map<string, Map<number, Row>>();
  for (const className of new Set(pages.map((page) => page.contentType.toLowerCase()))) {
    const table = tableOf.get(className);
    if (!table) continue;
    const identity = text((await run(`SELECT c.name AS N FROM sys.identity_columns c WHERE c.object_id = OBJECT_ID(N'${table.replace(/'/g, "''")}')`))[0]?.N);
    if (!identity) continue;
    const rows = await run(`SELECT * FROM ${quoteSqlName(table)}`);
    coupled.set(className, new Map(rows.map((row) => [Number(row[identity]), row])));
  }

  const data = new Map<string, PageData>();
  for (const row of documents) {
    const id = `${text(row.DocumentNodeID)}:${text(row.DocumentCulture)}`;
    if (!wanted.has(id)) continue;
    const own = coupled.get(text(row.ClassName).toLowerCase())?.get(Number(row.DocumentForeignKeyValue));
    const fields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(own ?? {})) {
      const converted = fieldValue(value);
      if (converted !== undefined) fields[key] = converted;
    }
    data.set(id, {
      keys: { nodeGuid: text(row.NodeGUID).toLowerCase(), documentGuid: text(row.DocumentGUID).toLowerCase() },
      fields,
      pageBuilder: parseJson(row.DocumentPageBuilderWidgets),
      template: parseJson(row.DocumentPageTemplateConfiguration),
    });
  }
  return data;
}
