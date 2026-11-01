// Every page of a KX13 site that has a URL, as the database holds it: where it sits in the tree, its page type and
// template, the Page Builder sections and widgets on it, and whether it is live. This is the site's page list - the
// thing a crawl would have to discover by following links, read exactly instead. Written to
// <ingest>/inventory/pages.json; the slice the brief builds is chosen from it (slice.ts), and the full list is what a
// bulk content import works from later.
import { runSql, type SqlTarget } from '../../../platform/sql/index.ts';
import type { SourcePage } from '../../inventory.ts';

type Row = Record<string, unknown>;
const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));

const PAGES = `
SELECT t.NodeID, t.NodeParentID, t.NodeAliasPath, t.NodeLevel, t.NodeOrder, c.ClassName, d.DocumentID, d.DocumentCulture, d.DocumentName,
  d.DocumentShowInMenu, u.PageUrlPathUrlPath AS UrlPath,
  CASE WHEN d.DocumentCanBePublished = 1 AND d.DocumentIsArchived = 0 AND (d.DocumentPublishFrom IS NULL OR d.DocumentPublishFrom <= GETDATE())
       AND (d.DocumentPublishTo IS NULL OR d.DocumentPublishTo > GETDATE()) THEN 1 ELSE 0 END AS Published,
  CASE WHEN ISJSON(d.DocumentPageTemplateConfiguration) = 1 THEN JSON_VALUE(d.DocumentPageTemplateConfiguration, '$.identifier') END AS Template
FROM CMS_Document d
JOIN CMS_Tree t ON t.NodeID = d.DocumentNodeID
JOIN CMS_Class c ON c.ClassID = t.NodeClassID
JOIN CMS_PageUrlPath u ON u.PageUrlPathNodeID = t.NodeID AND u.PageUrlPathCulture = d.DocumentCulture
ORDER BY t.NodeLevel, t.NodeParentID, t.NodeOrder`;

// One row per (document, component) the Page Builder JSON uses, unpacked on the server.
const COMPONENTS = `
SELECT DISTINCT u.DocumentID, u.Kind, u.Identifier FROM (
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
  -- the form a widget shows: Kentico's Form widget and the widgets built on its properties name it selectedForm
  SELECT d.DocumentID, 'form', JSON_VALUE(v.[value], '$.properties.selectedForm') FROM CMS_Document d
    CROSS APPLY OPENJSON(d.DocumentPageBuilderWidgets, '$.editableAreas') WITH (sections nvarchar(max) AS JSON) a
    CROSS APPLY OPENJSON(a.sections) WITH (zones nvarchar(max) AS JSON) s
    CROSS APPLY OPENJSON(s.zones) WITH (widgets nvarchar(max) AS JSON) z
    CROSS APPLY OPENJSON(z.widgets) WITH (variants nvarchar(max) AS JSON) w
    CROSS APPLY OPENJSON(w.variants) v
    WHERE ISJSON(d.DocumentPageBuilderWidgets) = 1
) u WHERE u.Identifier IS NOT NULL`;

/** `about-us/team` or `/about-us/team` -> `/about-us/team`; the home page's empty path -> `/`. */
export function urlPathOf(value: string): string {
  const trimmed = value.trim().replace(/^\/+|\/+$/g, '');
  return trimmed === '' ? '/' : `/${trimmed}`;
}

export async function readKenticoPages(target: SqlTarget, database: string, query?: (sql: string) => Promise<Row[]>): Promise<SourcePage[]> {
  const run = query ?? (async (sql: string) => (await runSql(target, sql, { database, timeoutSeconds: 1200 })).rows);
  const rows = await run(PAGES);
  const components = await run(COMPONENTS);
  // The site's home page (CMSHomePagePath, a tree path) is served at '/', whatever its own URL path says.
  const homes = await run(`SELECT SiteID, KeyValue FROM CMS_SettingsKey WHERE KeyName = 'CMSHomePagePath'`);
  // IsSecuredNode NULL means "as the parent": a page is secured when its nearest ancestor with a value says so.
  const tree = await run(`SELECT NodeID, NodeParentID, IsSecuredNode FROM CMS_Tree`);
  const nodes = new Map(tree.map((n) => [Number(n.NodeID), { parent: n.NodeParentID === null || n.NodeParentID === undefined ? null : Number(n.NodeParentID), own: n.IsSecuredNode }]));
  const securedCache = new Map<number, boolean>();
  const isSecured = (id: number): boolean => {
    if (securedCache.has(id)) return securedCache.get(id)!;
    const node = nodes.get(id);
    const value = !node ? false : node.own === true || node.own === 1 ? true : node.own === false || node.own === 0 ? false : node.parent === null ? false : isSecured(node.parent);
    securedCache.set(id, value);
    return value;
  };
  const homePath = text(homes.find((h) => h.SiteID !== null && h.SiteID !== undefined && text(h.KeyValue))?.KeyValue ?? homes.find((h) => text(h.KeyValue))?.KeyValue).toLowerCase();
  const byDocument = new Map<number, { widgets: string[]; sections: string[]; forms: string[] }>();
  for (const row of components) {
    const entry = byDocument.get(Number(row.DocumentID)) ?? { widgets: [], sections: [], forms: [] };
    (text(row.Kind) === 'widget' ? entry.widgets : text(row.Kind) === 'form' ? entry.forms : entry.sections).push(text(row.Identifier));
    byDocument.set(Number(row.DocumentID), entry);
  }
  return rows.map((row): SourcePage => {
    const parts = byDocument.get(Number(row.DocumentID));
    return {
      id: `${text(row.NodeID)}:${text(row.DocumentCulture)}`,
      nodeId: Number(row.NodeID),
      parentNodeId: row.NodeParentID === null || row.NodeParentID === undefined ? null : Number(row.NodeParentID),
      treePath: text(row.NodeAliasPath),
      level: Number(row.NodeLevel),
      order: row.NodeOrder === null || row.NodeOrder === undefined ? null : Number(row.NodeOrder),
      contentType: text(row.ClassName),
      culture: text(row.DocumentCulture),
      name: text(row.DocumentName),
      urlPath: homePath && text(row.NodeAliasPath).toLowerCase() === homePath ? '/' : urlPathOf(text(row.UrlPath)),
      inMenu: row.DocumentShowInMenu === true || row.DocumentShowInMenu === 1,
      published: Number(row.Published) === 1,
      secured: isSecured(Number(row.NodeID)),
      template: text(row.Template) || null,
      widgets: [...new Set(parts?.widgets ?? [])].sort(),
      sections: [...new Set(parts?.sections ?? [])].sort(),
      ...(parts?.forms.length ? { forms: [...new Set(parts.forms)].sort() } : {}),
    };
  });
}
