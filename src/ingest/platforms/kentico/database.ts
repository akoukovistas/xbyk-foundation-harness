// The database half of the Kentico Xperience 13 / 12 adapter: what only the database knows. Class definitions and
// their fields (page types, custom tables, forms, custom module classes), how many pages and items use each, which
// Page Builder widgets, sections and page templates the pages actually use, the forms with what happens after a
// submission, custom modules, sites and cultures, media and URLs.
//
// Read-only: SELECTs only, through the harness's SQL client (src/platform/sql). Of the settings only the default
// culture is read; user and contact tables and form submissions never are. A form contributes its definition, its
// submission count and how its notifications are set up, never an address or a submitted value.
import { runSql, type SqlTarget } from '../../../platform/sql/index.ts';
import type { ComponentEntry, ComponentKind, ContentField, ContentTypeEntry, ContentTypeKind, FormEntry, FormFieldEntry, ModuleEntry, SiteEntry, SourceInventory } from '../../inventory.ts';

export interface DatabaseSource {
  target: SqlTarget;
  database: string;
  /** For the inventory: the server as the owner named it (never a connection string). */
  server: string;
  /** Stands in for the SQL client (tests). */
  query?: (sql: string) => Promise<Record<string, unknown>[]>;
}

type Row = Record<string, unknown>;

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));
const num = (value: unknown) => (typeof value === 'number' ? value : Number(value ?? 0) || 0);

/** Resources Kentico ships: the classes in them are the platform's own. */
export function isPlatformResource(name: string): boolean {
  return name === '' || name === 'CMS' || name === 'Licenses' || /^CMS\./i.test(name);
}

const decodeXml = (value: string) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function xmlAttributes(tag: string): Map<string, string> {
  return new Map([...tag.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1].toLowerCase(), decodeXml(m[2])]));
}

const element = (inner: string, name: string) => {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i').exec(inner);
  return match ? decodeXml(match[1]).trim() : null;
};

/** The fields of a class form definition (`<form><field column=... /></form>`), primary key and system fields left out. */
export function classFields(definition: string | null | undefined): ContentField[] {
  if (!definition) return [];
  const fields: ContentField[] = [];
  for (const match of definition.matchAll(/<field\b([^>]*?)(?:\/>|>([\s\S]*?)<\/field>)/gi)) {
    const attributes = xmlAttributes(match[1]);
    if (attributes.get('ispk') === 'true' || attributes.get('system') === 'true') continue;
    const column = attributes.get('column');
    if (!column) continue;
    const inner = match[2] ?? '';
    fields.push({
      name: column,
      dataType: attributes.get('columntype') ?? 'text',
      required: attributes.get('allowempty') !== 'true',
      size: attributes.has('columnsize') ? Number(attributes.get('columnsize')) : null,
      editor: element(inner, 'componentidentifier') ?? element(inner, 'controlname'),
      caption: element(inner, 'fieldcaption'),
      defaultValue: element(inner, 'defaultvalue'),
      ...(attributes.get('isinherited') === 'true' ? { inherited: true } : {}),
    });
  }
  return fields;
}

/** `{$xperience.forms.firstname$}` -> `xperience.forms.firstname`; any other caption -> null. */
export const resourceKeyOf = (caption: string | null) => /^\{\$\s*([\w.-]+)\s*\$\}$/.exec(caption ?? '')?.[1] ?? null;

/**
 * A form's fields as a visitor sees them: the ones its Form Builder layout places, in that order (every visible field in
 * definition order when it has no layout), with the options of a drop-down or radio list (DataSource) and the caption's
 * resource string resolved through `strings`.
 */
export function formFields(definition: string | null | undefined, layout: string | null | undefined, strings: ReadonlyMap<string, string> = new Map()): FormFieldEntry[] {
  if (!definition) return [];
  const byGuid = new Map<string, { field: FormFieldEntry; visible: boolean }>();
  const all: { field: FormFieldEntry; visible: boolean }[] = [];
  for (const match of definition.matchAll(/<field\b([^>]*?)(?:\/>|>([\s\S]*?)<\/field>)/gi)) {
    const attributes = xmlAttributes(match[1]);
    const column = attributes.get('column');
    if (!column || attributes.get('ispk') === 'true' || attributes.get('system') === 'true') continue;
    const inner = match[2] ?? '';
    const caption = element(inner, 'fieldcaption');
    const key = resourceKeyOf(caption);
    const separator = element(inner, 'DataSourceValueSeparator') || ';';
    const options = (element(inner, 'DataSource') ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
      const at = line.indexOf(separator);
      return at < 0 ? { value: line, text: line } : { value: line.slice(0, at), text: line.slice(at + separator.length) };
    });
    const entry = {
      field: {
        name: column, label: key ? strings.get(key.toLowerCase()) ?? null : caption || null, component: element(inner, 'componentidentifier'),
        dataType: attributes.get('columntype') ?? 'text', required: attributes.get('allowempty') !== 'true', ...(options.length ? { options } : {}),
        // Never shown to the visitor (the Kentico.NeverVisible condition): a value the site fills in, e.g. a campaign.
        ...(/<Identifier>\s*Kentico\.NeverVisible\s*<\/Identifier>/i.test(inner) ? { hidden: true } : {}),
      },
      visible: attributes.get('visible') === 'true',
    };
    all.push(entry);
    if (attributes.get('guid')) byGuid.set(attributes.get('guid')!.toLowerCase(), entry);
  }
  const placed = [...(layout ?? '').matchAll(/"identifier"\s*:\s*"([0-9a-f-]{36})"/gi)].map((m) => byGuid.get(m[1].toLowerCase())).filter((e) => e !== undefined);
  return (placed.length > 0 ? placed : all.filter((e) => e.visible)).map((e) => e.field);
}

/**
 * The kind of a class. Page types Kentico installs as samples or as Portal Engine transformation containers
 * (`CMS.News`, `Ecommerce.Transformations`) count as the platform's own while no page uses them.
 */
export function kindOf(row: Row, pageCount = 0): ContentTypeKind {
  if (row.ClassIsDocumentType === true) {
    const name = text(row.ClassName);
    if (name === 'CMS.Root') return 'system';
    if (pageCount === 0 && (/^CMS\./.test(name) || /\.Transformations(V2)?$/.test(name))) return 'system';
    if (row.ClassHasURL === true) return 'page';
    return row.ClassIsCoupledClass === true ? 'reusable' : 'folder';
  }
  if (row.ClassIsCustomTable === true) return 'custom-table';
  if (row.ClassIsForm === true) return 'form';
  return isPlatformResource(text(row.ResourceName)) ? 'system' : 'module-class';
}

// Page Builder JSON, unpacked in SQL so 7 000 documents' JSON never leaves the server: one row per use.
const WIDGET_USAGE = `
SELECT u.Kind, u.Identifier, COUNT(DISTINCT u.DocumentID) AS Pages, COUNT(*) AS Uses FROM (
  SELECT d.DocumentID, 'section' AS Kind, s.[type] AS Identifier FROM CMS_Document d
    CROSS APPLY OPENJSON(d.DocumentPageBuilderWidgets, '$.editableAreas') WITH (sections nvarchar(max) AS JSON) a
    CROSS APPLY OPENJSON(a.sections) WITH ([type] nvarchar(400) '$.type') s
    WHERE ISJSON(d.DocumentPageBuilderWidgets) = 1
  UNION ALL
  SELECT d.DocumentID, 'widget', w.[type] FROM CMS_Document d
    CROSS APPLY OPENJSON(d.DocumentPageBuilderWidgets, '$.editableAreas') WITH (sections nvarchar(max) AS JSON) a
    CROSS APPLY OPENJSON(a.sections) WITH (zones nvarchar(max) AS JSON) s
    CROSS APPLY OPENJSON(s.zones) WITH (widgets nvarchar(max) AS JSON) z
    CROSS APPLY OPENJSON(z.widgets) WITH ([type] nvarchar(400) '$.type') w
    WHERE ISJSON(d.DocumentPageBuilderWidgets) = 1
  UNION ALL
  SELECT d.DocumentID, 'page-template', JSON_VALUE(d.DocumentPageTemplateConfiguration, '$.identifier') FROM CMS_Document d
    WHERE ISJSON(d.DocumentPageTemplateConfiguration) = 1
) u WHERE u.Identifier IS NOT NULL GROUP BY u.Kind, u.Identifier`;

/** Fills the database half of a KX13/KX12 inventory and merges it with what the code half read. */
export async function readKenticoDatabase(inventory: SourceInventory, source: DatabaseSource): Promise<void> {
  const query = source.query ?? (async (sql: string): Promise<Row[]> => (await runSql(source.target, sql, { database: source.database, timeoutSeconds: 1200 })).rows);
  inventory.source.database = { server: source.server, name: source.database };

  // ---- sites
  const sites = await query(`SELECT SiteID, SiteName, SiteDisplayName, SiteDomainName, SitePresentationURL FROM CMS_Site ORDER BY SiteName`);
  const cultures = await query(`SELECT sc.SiteID, c.CultureCode FROM CMS_SiteCulture sc JOIN CMS_Culture c ON c.CultureID = sc.CultureID ORDER BY c.CultureCode`);
  const aliases = await query(`SELECT SiteID, SiteDomainAliasName FROM CMS_SiteDomainAlias WHERE ISNULL(SiteDomainAliasName, '') <> ''`);
  const defaults = await query(`SELECT SiteID, KeyValue FROM CMS_SettingsKey WHERE KeyName = 'CMSDefaultCultureCode'`);
  const globalDefault = text(defaults.find((d) => d.SiteID === null || d.SiteID === undefined)?.KeyValue) || null;
  inventory.sites = sites.map((site): SiteEntry => {
    const siteCultures = cultures.filter((c) => c.SiteID === site.SiteID).map((c) => text(c.CultureCode));
    const siteDefault = text(defaults.find((d) => d.SiteID === site.SiteID)?.KeyValue) || globalDefault;
    return {
      codeName: text(site.SiteName),
      displayName: text(site.SiteDisplayName),
      domains: [text(site.SitePresentationURL), text(site.SiteDomainName), ...aliases.filter((a) => a.SiteID === site.SiteID).map((a) => text(a.SiteDomainAliasName))].filter(Boolean),
      cultures: siteCultures,
      defaultCulture: siteDefault ?? (siteCultures.length === 1 ? siteCultures[0] : null),
      source: { table: 'CMS_Site', key: text(site.SiteName) },
    };
  });

  // ---- classes and their usage
  const classes = await query(`SELECT c.ClassID, c.ClassName, c.ClassDisplayName, c.ClassIsDocumentType, c.ClassIsCustomTable, c.ClassIsForm, c.ClassIsCoupledClass,
    c.ClassHasURL, c.ClassTableName, c.ClassFormDefinition, p.ClassName AS InheritsFrom, ISNULL(r.ResourceName, '') AS ResourceName
    FROM CMS_Class c LEFT JOIN CMS_Class p ON p.ClassID = c.ClassInheritsFromClassID LEFT JOIN CMS_Resource r ON r.ResourceID = c.ClassResourceID`);
  const pages = await query(`SELECT t.NodeClassID AS ClassID, d.DocumentCulture AS Culture, COUNT(*) AS N FROM CMS_Document d JOIN CMS_Tree t ON t.NodeID = d.DocumentNodeID GROUP BY t.NodeClassID, d.DocumentCulture`);
  const tableRows = await query(`SELECT t.name AS TableName, SUM(p.rows) AS N FROM sys.tables t JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1) GROUP BY t.name`);
  const rowsOf = new Map(tableRows.map((r) => [text(r.TableName).toLowerCase(), num(r.N)]));
  const fromCode = new Map(inventory.contentTypes.map((t) => [t.codeName.toLowerCase(), t]));
  const types: ContentTypeEntry[] = [];
  for (const row of classes) {
    const codeName = text(row.ClassName);
    const perCulture: Record<string, number> = {};
    for (const p of pages.filter((p) => p.ClassID === row.ClassID)) perCulture[text(p.Culture)] = num(p.N);
    const pageCount = Object.values(perCulture).reduce((a, b) => a + b, 0);
    const kind = kindOf(row, pageCount);
    let usage: ContentTypeEntry['usage'] = null;
    if (row.ClassIsDocumentType === true) {
      usage = { total: pageCount, perCulture };
    } else if (kind === 'custom-table' || kind === 'module-class' || kind === 'form') {
      usage = { total: rowsOf.get(text(row.ClassTableName).toLowerCase()) ?? 0 };
    }
    const code = fromCode.get(codeName.toLowerCase());
    fromCode.delete(codeName.toLowerCase());
    types.push({
      codeName,
      displayName: text(row.ClassDisplayName),
      kind,
      inherits: text(row.InheritsFrom) || null,
      fields: kind === 'system' ? [] : classFields(text(row.ClassFormDefinition)),
      usage,
      renderedBy: code?.renderedBy ?? [],
      source: { table: 'CMS_Class', key: codeName },
    });
  }
  for (const orphan of fromCode.values()) {
    inventory.findings.push({ severity: 'warning', message: `The code declares ${orphan.kind} class ${orphan.codeName}, which the database does not define (stale generated code).`, source: orphan.source });
  }
  inventory.contentTypes = types.sort((a, b) => a.kind.localeCompare(b.kind) || a.codeName.localeCompare(b.codeName));

  // ---- Page Builder usage, and components the pages use that the code no longer registers
  const usage = await query(WIDGET_USAGE);
  const used = new Map(usage.map((u) => [`${text(u.Kind)}:${text(u.Identifier)}`, num(u.Pages)]));
  for (const component of inventory.components) {
    if (['widget', 'section', 'page-template'].includes(component.kind)) component.usage = used.get(`${component.kind}:${component.identifier}`) ?? 0;
  }
  const registered = new Set(inventory.components.map((c) => `${c.kind}:${c.identifier}`));
  for (const u of usage) {
    const key = `${text(u.Kind)}:${text(u.Identifier)}`;
    if (registered.has(key) || /^Kentico\./.test(text(u.Identifier))) continue;
    inventory.components.push({
      kind: text(u.Kind) as ComponentKind, identifier: text(u.Identifier), name: text(u.Identifier), description: null, implementation: null,
      propertiesType: null, properties: [], views: [], usage: num(u.Pages), source: { table: 'CMS_Document', key: text(u.Identifier) },
    } satisfies ComponentEntry);
    inventory.findings.push({ severity: 'warning', message: `${num(u.Pages)} page(s) use the ${text(u.Kind)} ${text(u.Identifier)}, which no code registers; its content renders nowhere today.`, source: { table: 'CMS_Document' } });
  }

  // ---- forms
  const forms = await query(`SELECT f.FormName, f.FormDisplayName, c.ClassName, f.FormItems, f.FormLastModified, f.FormSubmitButtonText, f.FormBuilderLayout, c.ClassFormDefinition,
    CASE WHEN ISNULL(f.FormRedirectToUrl, '') <> '' THEN 'redirect' WHEN ISNULL(CAST(f.FormDisplayText AS nvarchar(max)), '') <> '' THEN 'message' ELSE 'none' END AS AfterSubmit,
    f.FormSendToEmail, CASE WHEN ISNULL(f.FormConfirmationEmailField, '') <> '' THEN 1 ELSE 0 END AS Autoresponder
    FROM CMS_Form f JOIN CMS_Class c ON c.ClassID = f.FormClassID ORDER BY f.FormName`);
  // Field captions that are resource strings (`{$key$}`), in the site's default culture.
  const keys = [...new Set(forms.flatMap((form) => [...text(form.ClassFormDefinition).matchAll(/<fieldcaption>([^<]*)<\/fieldcaption>/gi)].map((m) => resourceKeyOf(decodeXml(m[1]).trim())?.toLowerCase()).filter((key) => key !== undefined)))];
  const culture = inventory.sites.find((site) => site.defaultCulture)?.defaultCulture ?? 'en-US';
  const strings = new Map<string, string>();
  for (let i = 0; i < keys.length; i += 500) {
    const list = keys.slice(i, i + 500).map((key) => `N'${key.replace(/'/g, "''")}'`).join(', ');
    const rows = await query(`SELECT s.StringKey, t.TranslationText FROM CMS_ResourceString s JOIN CMS_ResourceTranslation t ON t.TranslationStringID = s.StringID
      JOIN CMS_Culture c ON c.CultureID = t.TranslationCultureID WHERE c.CultureCode = N'${culture.replace(/'/g, "''")}' AND s.StringKey IN (${list})`);
    for (const row of rows) strings.set(text(row.StringKey).toLowerCase(), text(row.TranslationText));
  }
  inventory.forms = forms.map((form): FormEntry => ({
    codeName: text(form.FormName),
    displayName: text(form.FormDisplayName),
    contentType: text(form.ClassName),
    submissions: num(form.FormItems),
    lastModified: form.FormLastModified ? text(form.FormLastModified) : null,
    afterSubmit: text(form.AfterSubmit) as FormEntry['afterSubmit'],
    // Counted here, never kept: the recipients are the owner's to confirm.
    notificationRecipients: text(form.FormSendToEmail).split(/[;,]/).filter((address) => address.trim()).length,
    autoresponder: num(form.Autoresponder) === 1,
    submitText: text(form.FormSubmitButtonText) || null,
    fields: formFields(text(form.ClassFormDefinition), text(form.FormBuilderLayout), strings),
    source: { table: 'CMS_Form', key: text(form.FormName) },
  }));

  // ---- custom modules: the database's resources are authoritative; the code adds where they are implemented
  const resources = await query(`SELECT ResourceName, ResourceDisplayName FROM CMS_Resource ORDER BY ResourceName`);
  const modulesFromCode = new Map(inventory.modules.map((m) => [m.codeName.toLowerCase(), m]));
  const classesByResource = new Map<string, string[]>();
  for (const row of classes) {
    const resource = text(row.ResourceName);
    if (!isPlatformResource(resource)) classesByResource.set(resource.toLowerCase(), [...(classesByResource.get(resource.toLowerCase()) ?? []), text(row.ClassName)]);
  }
  const modules: ModuleEntry[] = [];
  for (const resource of resources.filter((r) => !isPlatformResource(text(r.ResourceName)))) {
    const name = text(resource.ResourceName);
    const code = modulesFromCode.get(name.toLowerCase());
    modulesFromCode.delete(name.toLowerCase());
    modules.push({
      codeName: name, displayName: text(resource.ResourceDisplayName), custom: true, classes: classesByResource.get(name.toLowerCase()) ?? [],
      code: code?.code ?? [], source: { table: 'CMS_Resource', key: name },
    });
  }
  for (const leftover of modulesFromCode.values()) {
    inventory.findings.push({ severity: 'warning', message: `The admin project ships module data for ${leftover.codeName}, which the database does not have as a module.`, source: leftover.source });
  }
  inventory.modules = modules;

  // ---- media and URLs
  const libraries = await query(`SELECT l.LibraryName, l.LibraryDisplayName, COUNT(f.FileID) AS Files, ISNULL(SUM(CAST(f.FileSize AS bigint)), 0) / 1048576.0 AS MB
    FROM Media_Library l LEFT JOIN Media_File f ON f.FileLibraryID = l.LibraryID GROUP BY l.LibraryName, l.LibraryDisplayName ORDER BY l.LibraryName`);
  const attachments = await query(`SELECT COUNT(*) AS N FROM CMS_Attachment`);
  inventory.media = {
    libraries: libraries.map((l) => ({ codeName: text(l.LibraryName), displayName: text(l.LibraryDisplayName), files: num(l.Files), megabytes: Math.round(num(l.MB) * 10) / 10 })),
    attachments: num(attachments[0]?.N),
  };
  const urlPaths = await query(`SELECT PageUrlPathCulture AS Culture, COUNT(*) AS N FROM CMS_PageUrlPath GROUP BY PageUrlPathCulture`);
  const alternative = await query(`SELECT COUNT(*) AS N FROM CMS_AlternativeUrl`);
  inventory.urls = {
    pathsPerCulture: Object.fromEntries(urlPaths.map((u) => [text(u.Culture), num(u.N)])),
    alternative: num(alternative[0]?.N),
  };
  inventory.coverage.database = true;
}
