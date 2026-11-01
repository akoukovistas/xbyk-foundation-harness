// The source inventory: what an existing project holds, read from its code and its database, in one shape whatever
// the platform (Kentico Xperience 13 or 12, Umbraco, WordPress, ...). Platform adapters fill it deterministically
// (src/ingest/platforms/<platform>/); agent phases read it (never the raw database or code) to propose the content
// model, the design and the mapping; the ingest gates (gates.ts) check it is complete and that every entry ends up
// mapped onto the foundation or dropped for a stated reason.
//
// Written to <ingest dir>/inventory/source-inventory.json. Every entry carries `source`: where it was read (a file
// and line, a table and key), so a person or an agent can check it. Values that could be secrets are never copied:
// configuration keeps key names only.

export const INVENTORY_SCHEMA_VERSION = 1;

export type Platform = 'kx13' | 'kx12' | 'xbyk' | 'umbraco' | 'wordpress' | 'unknown';

/** Where an entry was read. `file` is relative to the source root, forward slashes. */
export interface SourceRef {
  file?: string;
  line?: number;
  table?: string;
  key?: string;
}

export interface ProjectEntry {
  name: string;
  file: string;
  /** e.g. net6.0, net48. */
  targetFrameworks: string[];
  /** web: serves the live site; admin: the CMS administration; library; test. */
  role: 'web' | 'admin' | 'library' | 'test';
  packages: { name: string; version: string | null }[];
  references: string[];
}

/** A property an editor sets on a widget, section or page template (the form component it uses, its label). */
export interface ComponentProperty {
  name: string;
  type: string;
  /** The editing component's identifier or the expression naming it. */
  editor: string | null;
  label: string | null;
  order: number | null;
  defaultValue: string | null;
  /** Other editing-component settings (DataSource, ...), as written. */
  settings: Record<string, string>;
}

export type ComponentKind = 'widget' | 'section' | 'page-template' | 'form-component' | 'form-section' | 'inline-editor';

export interface ComponentEntry {
  kind: ComponentKind;
  identifier: string;
  name: string;
  description: string | null;
  /** The class that renders it (a view component, controller), when registered with one. */
  implementation: string | null;
  propertiesType: string | null;
  properties: ComponentProperty[];
  /** Razor views that render it. */
  views: string[];
  /** Pages using it, from the database (null until a database was read). */
  usage: number | null;
  source: SourceRef;
}

export interface ContentField {
  name: string;
  dataType: string;
  required: boolean;
  size: number | null;
  /** The form control / editor the source admin used. */
  editor: string | null;
  caption: string | null;
  defaultValue: string | null;
  /** Inherited from a parent type (KX: isinherited), so the parent carries it. */
  inherited?: boolean;
}

/**
 * page: has its own URL; reusable: content stored without a URL (KX13 coupled page types with no URL, used by other
 * pages); folder: structure only (no fields of its own); system: the platform's own, never mapped.
 */
export type ContentTypeKind = 'page' | 'reusable' | 'folder' | 'custom-table' | 'module-class' | 'form' | 'system' | 'other';

export interface ContentTypeEntry {
  codeName: string;
  displayName: string;
  kind: ContentTypeKind;
  /** Inherited type, when the source supports inheritance (KX: ClassInheritsFromClassID). */
  inherits: string | null;
  fields: ContentField[];
  /** Items or pages of the type, per culture when known. */
  usage: { total: number; perCulture?: Record<string, number> } | null;
  /** A page route (controller) or template that renders it, from the code. */
  renderedBy: string[];
  source: SourceRef;
}

export interface ModuleEntry {
  codeName: string;
  displayName: string;
  custom: boolean;
  /** Classes the module owns (custom module classes, its data). */
  classes: string[];
  /** Code that implements it: CMS modules, admin UI, event handlers. */
  code: string[];
  source: SourceRef;
}

export interface RouteEntry {
  /** A content type routed to a controller (KX RegisterPageRoute), or a conventional/attribute route. */
  kind: 'page-route' | 'attribute-route' | 'conventional';
  pattern: string | null;
  contentType: string | null;
  controller: string;
  action: string | null;
  /** Razor views the controller renders (`View("~/Views/...")`), when it names them. */
  views?: string[];
  source: SourceRef;
}

export interface TaskEntry {
  name: string;
  /** scheduled-task, event-handler, startup-module. */
  kind: 'scheduled-task' | 'event-handler' | 'module';
  source: SourceRef;
}

export interface IntegrationEntry {
  name: string;
  /** crm, dam, webinar, analytics, search, payments, email, other. */
  category: string;
  evidence: string[];
}

export interface ConfigEntry {
  file: string;
  /** Key paths only (`ConnectionStrings:CMSConnectionString`); values are never read into the inventory. */
  keys: string[];
  /** Keys whose name says they hold a secret; ingest must ask the owner for these, never copy them. */
  secretKeys: string[];
}

export interface FrontendEntry {
  root: string;
  packageManager: 'npm' | 'yarn' | 'pnpm' | null;
  scripts: string[];
  frameworks: string[];
  styleRoots: string[];
  scriptRoots: string[];
  /** Built output the live site serves (where design tokens can be read without building). */
  builtAssets: string[];
}

export interface SiteEntry {
  codeName: string;
  displayName: string;
  domains: string[];
  cultures: string[];
  defaultCulture: string | null;
  source: SourceRef;
}

/** A form as the source runs it: what happens after a submission, who hears about it, how alive it is. */
export interface FormEntry {
  codeName: string;
  displayName: string;
  /** The content type holding its fields (contentTypes[].codeName). */
  contentType: string;
  submissions: number;
  lastModified: string | null;
  afterSubmit: 'message' | 'redirect' | 'none';
  /** Notification recipients by count only; the addresses are the owner's to confirm, never copied here. */
  notificationRecipients: number;
  autoresponder: boolean;
  submitText: string | null;
  /** The fields a visitor sees, in the order the form shows them (KX: the Form Builder layout), labels resolved. */
  fields?: FormFieldEntry[];
  source: SourceRef;
}

export interface FormFieldEntry {
  name: string;
  label: string | null;
  /** The source's form component (KX: Kentico.TextInput, or a custom one). */
  component: string | null;
  dataType: string;
  required: boolean;
  options?: { value: string; text: string }[];
  /** Never shown to the visitor; the site fills it in (KX: the Kentico.NeverVisible visibility condition). */
  hidden?: boolean;
}

export interface MediaEntry {
  libraries: { codeName: string; displayName: string; files: number; megabytes: number }[];
  attachments: number;
}

export interface UrlEntry {
  /** URL paths per culture (KX13 CMS_PageUrlPath). */
  pathsPerCulture: Record<string, number>;
  /** Extra URLs that redirect to a page (KX13 alternative URLs): the redirect map must keep them. */
  alternative: number;
}

/**
 * A page of the source that has a URL (one per culture), as its CMS holds it. The page list is written beside the
 * inventory (inventory/pages.json): it is the site map a crawl would have had to discover.
 */
export interface SourcePage {
  /** Stable within the source: `<node>:<culture>` for Kentico. */
  id: string;
  nodeId: number;
  parentNodeId: number | null;
  /** Where the page sits in the content tree (KX: NodeAliasPath). */
  treePath: string;
  level: number;
  order: number | null;
  contentType: string;
  culture: string;
  name: string;
  /** The URL path the site serves it at, with a leading slash ('/' for home). */
  urlPath: string;
  inMenu: boolean;
  published: boolean;
  /** Only signed-in visitors may see it (KX: IsSecuredNode); not a design reference. */
  secured: boolean;
  template: string | null;
  widgets: string[];
  sections: string[];
  /** Forms its widgets show (KX: a widget's selectedForm property), by code name. */
  forms?: string[];
}

export interface InventoryFinding {
  severity: 'info' | 'warning';
  message: string;
  source?: SourceRef;
}

export interface SourceInventory {
  schemaVersion: typeof INVENTORY_SCHEMA_VERSION;
  kind: 'source-inventory';
  createdAt: string;
  source: {
    platform: Platform;
    /** e.g. 13.0.131 when known. */
    version: string | null;
    root: string;
    /** How the platform was recognised. */
    evidence: string[];
    /** The database read, by server and name only; null when only code was read. */
    database: { server: string; name: string } | null;
  };
  /** What has been read so far: an adapter fills code first, the database later. */
  coverage: { code: boolean; database: boolean };
  projects: ProjectEntry[];
  sites: SiteEntry[];
  contentTypes: ContentTypeEntry[];
  components: ComponentEntry[];
  modules: ModuleEntry[];
  routes: RouteEntry[];
  tasks: TaskEntry[];
  integrations: IntegrationEntry[];
  config: ConfigEntry[];
  frontend: FrontendEntry[];
  forms: FormEntry[];
  media: MediaEntry | null;
  urls: UrlEntry | null;
  findings: InventoryFinding[];
}

export function newInventory(platform: Platform, root: string, evidence: string[]): SourceInventory {
  return {
    schemaVersion: INVENTORY_SCHEMA_VERSION,
    kind: 'source-inventory',
    createdAt: new Date().toISOString(),
    source: { platform, version: null, root, evidence, database: null },
    coverage: { code: false, database: false },
    projects: [],
    sites: [],
    contentTypes: [],
    components: [],
    modules: [],
    routes: [],
    tasks: [],
    integrations: [],
    config: [],
    frontend: [],
    forms: [],
    media: null,
    urls: null,
    findings: [],
  };
}
