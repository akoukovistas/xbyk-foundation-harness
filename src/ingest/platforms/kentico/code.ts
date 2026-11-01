// The code half of the Kentico Xperience 13 / 12 adapter: what the solution itself declares, read without building
// it. Page Builder and Form Builder components (assembly Register* attributes and their properties classes), page
// routes, CMS modules and scheduled tasks, generated page type / form / module classes, projects and packages,
// configuration key names, third-party integrations and the frontend pipeline.
//
// The database half (database.ts) adds what only the database knows - class definitions, the page tree, widget
// usage, forms, custom module classes - and confirms or corrects what the code suggests.
import path from 'node:path';

import { assemblyAttributes, classesIn, stringLiteral, typeofName, type AttributeUse, type CsClass } from '../../csharp.ts';
import { lineAt, readText } from '../../files.ts';
import type {
  ComponentEntry, ComponentKind, ComponentProperty, ConfigEntry, ContentTypeEntry, FrontendEntry, IntegrationEntry, ModuleEntry, ProjectEntry,
  RouteEntry, SourceInventory, TaskEntry,
} from '../../inventory.ts';

/**
 * Folders of a KX12/KX13 administration project (CMSApp) that Kentico ships and hotfixes replace. They hold no site
 * code; customisations inside them are rare and are not read (a finding says so). Custom admin code lives beside them
 * (CustomModules, SiteFiles, App_Code, the project's own folders).
 */
export const SHIPPED_ADMIN_FOLDERS = [
  'App_Themes', 'CMSAdminControls', 'CMSFormControls', 'CMSInlineControls', 'CMSInstall', 'CMSMasterPages', 'CMSMessages',
  'CMSModules', 'CMSPages', 'CMSResources', 'CMSScripts', 'CMSSiteUtils', 'CMSWebParts', 'Old_App_Code/CMSModules', 'Old_App_Code/CMS',
];

/** The folder of the admin project (the one with CMSApp.csproj), if the solution has one. */
export function adminRoot(files: readonly string[]): string | null {
  const project = files.find((f) => /(^|\/)CMSApp\.csproj$/i.test(f));
  return project ? path.posix.dirname(project) : null;
}

export function isShippedAdminPath(relative: string, admin: string | null): boolean {
  if (admin === null) return false;
  const prefix = admin === '.' ? '' : `${admin}/`;
  return SHIPPED_ADMIN_FOLDERS.some((folder) => relative === `${prefix}${folder}` || relative.startsWith(`${prefix}${folder}/`));
}

// ---- C# symbol resolution ------------------------------------------------------------------------------------------

class Symbols {
  readonly byName = new Map<string, CsClass[]>();
  add(cls: CsClass): void {
    const list = this.byName.get(cls.name) ?? [];
    list.push(cls);
    this.byName.set(cls.name, list);
  }
  get(name: string | null): CsClass | undefined {
    return name ? this.byName.get(name)?.[0] : undefined;
  }
  /** A string constant, a literal or `nameof(X.Y)`; null when it is none of those or cannot be resolved. */
  resolve(expression: string | undefined, context?: CsClass): string | null {
    if (expression === undefined) return null;
    const text = expression.trim();
    const literal = stringLiteral(text);
    if (literal !== null) return literal;
    const nameOf = /^nameof\s*\(\s*([\w.]+)\s*\)$/.exec(text);
    if (nameOf) return nameOf[1].split('.').pop()!;
    const member = /^(?:([\w.]+)\.)?([A-Za-z_]\w*)$/.exec(text);
    if (!member) return null;
    const owner = member[1] ? this.get(member[1].split('.').pop()!) : context;
    const value = owner?.constants[member[2]];
    if (value !== undefined) return value;
    // A constant inherited from a base class.
    for (const base of owner?.bases ?? []) {
      const inherited = this.get(base.replace(/<.*$/, '').split('.').pop()!)?.constants[member[2]];
      if (inherited !== undefined) return inherited;
    }
    return null;
  }
  /** Properties of a class and of its bases found in the solution, base first. */
  propertiesOf(name: string | null, seen = new Set<string>()): CsClass['properties'] {
    const cls = this.get(name);
    if (!cls || seen.has(cls.name)) return [];
    seen.add(cls.name);
    const inherited = cls.bases.flatMap((base) => this.propertiesOf(base.replace(/<.*$/, '').split('.').pop()!, seen));
    return [...inherited, ...cls.properties];
  }
}

const number = (text: string | undefined) => (text !== undefined && /^-?\d+$/.test(text.trim()) ? Number(text.trim()) : null);

function componentProperties(symbols: Symbols, propertiesType: string | null): ComponentProperty[] {
  return symbols.propertiesOf(propertiesType).map((property) => {
    const editing = property.attributes.find((a) => a.name === 'EditingComponent');
    const settings: Record<string, string> = {};
    for (const extra of property.attributes.filter((a) => a.name === 'EditingComponentProperty')) {
      const key = symbols.resolve(extra.positional[0]) ?? extra.positional[0];
      settings[key] = symbols.resolve(extra.positional[1]) ?? extra.positional[1] ?? '';
    }
    return {
      name: property.name,
      type: property.type,
      editor: editing ? symbols.resolve(editing.positional[0]) ?? editing.positional[0] ?? null : null,
      label: editing ? symbols.resolve(editing.named.Label) ?? editing.named.Label ?? null : null,
      order: editing ? number(editing.named.Order) : null,
      defaultValue: property.initializer ?? null,
      settings,
    };
  });
}

const KINDS: Record<string, ComponentKind> = {
  RegisterWidget: 'widget', RegisterSection: 'section', RegisterPageTemplate: 'page-template', RegisterFormComponent: 'form-component',
  RegisterFormSection: 'form-section', RegisterInlineEditor: 'inline-editor',
};

/** One Register* component attribute, read whichever of its constructor overloads it uses. */
function componentFrom(symbols: Symbols, use: AttributeUse, file: string, line: number, views: readonly string[]): ComponentEntry {
  const kind = KINDS[use.name];
  const args = use.positional;
  const identifier = symbols.resolve(args[0]) ?? args[0] ?? '';
  let index = 1;
  const implementation = typeofName(args[index]);
  if (implementation) index++;
  const name = symbols.resolve(args[index]) ?? args[index] ?? identifier;
  index++;
  const propertiesType = typeofName(args[index]) ?? typeofName(use.named.PropertiesType);
  const explicitView = [...args, use.named.customViewName, use.named.CustomViewName]
    .map((arg) => (arg === undefined ? null : symbols.resolve(arg)))
    .find((value): value is string => value !== null && /\.cshtml$|^~\/|^[\w/]+\/_?\w+$/.test(value) && value !== identifier && value !== name);
  const found = new Set<string>();
  if (explicitView) {
    const wanted = explicitView.replace(/^~\//, '').replace(/\.cshtml$/i, '').toLowerCase();
    for (const view of views) if (view.toLowerCase().replace(/\.cshtml$/, '').endsWith(wanted)) found.add(view);
  }
  if (implementation && /ViewComponent$/.test(implementation)) {
    const folder = `/components/${implementation.replace(/ViewComponent$/, '').toLowerCase()}/`;
    for (const view of views) if (view.toLowerCase().includes(folder)) found.add(view);
  }
  if (found.size === 0 && (kind === 'page-template' || kind === 'section')) {
    const conventional = `/${kind === 'page-template' ? 'pagetemplates' : 'sections'}/_${identifier.toLowerCase()}.cshtml`;
    for (const view of views) if (view.toLowerCase().endsWith(conventional)) found.add(view);
  }
  return {
    kind,
    identifier,
    name,
    description: symbols.resolve(use.named.Description) ?? null,
    implementation,
    propertiesType,
    properties: componentProperties(symbols, propertiesType),
    views: [...found].sort(),
    usage: null,
    source: { file, line },
  };
}

// ---- projects, config, frontend, integrations ----------------------------------------------------------------------

function projectFrom(file: string, text: string, packagesConfig: string | null): ProjectEntry {
  const frameworks = [
    ...[...text.matchAll(/<TargetFrameworks?>([^<]+)<\/TargetFrameworks?>/g)].flatMap((m) => m[1].split(';')),
    ...[...text.matchAll(/<TargetFrameworkVersion>v([\d.]+)<\/TargetFrameworkVersion>/g)].map((m) => `net${m[1].replace(/\./g, '')}`),
  ].map((f) => f.trim()).filter(Boolean);
  const packages = [...text.matchAll(/<PackageReference\s+Include="([^"]+)"(?:\s+Version="([^"]*)")?/g)].map((m) => ({ name: m[1], version: m[2] ?? null }));
  if (packagesConfig) for (const m of packagesConfig.matchAll(/<package\s+id="([^"]+)"\s+version="([^"]+)"/g)) packages.push({ name: m[1], version: m[2] });
  const name = path.posix.basename(file).replace(/\.csproj$/i, '');
  // Serves requests itself: the web SDK, or an old-style web application project (WAP type GUID).
  const web = /Sdk="Microsoft\.NET\.Sdk\.Web"/.test(text) || /\{349c5851-65df-11da-9384-00065b846f21\}/i.test(text);
  const admin = /CMSApp\.csproj$/i.test(file) || (/\{349c5851-65df-11da-9384-00065b846f21\}/i.test(text) && /CMSModules/.test(text));
  const test = /test/i.test(name) || packages.some((p) => /^(xunit|nunit|MSTest\.TestFramework|Microsoft\.NET\.Test\.Sdk)$/i.test(p.name));
  return {
    name, file, targetFrameworks: [...new Set(frameworks)], role: admin ? 'admin' : test ? 'test' : web ? 'web' : 'library',
    packages, references: [...text.matchAll(/<ProjectReference\s+Include="([^"]+)"/g)].map((m) => path.posix.basename(m[1].replace(/\\/g, '/')).replace(/\.csproj$/i, '')),
  };
}

const SECRET_KEY = /pass(word)?|pwd|secret|token|apikey|api[_-]?key|clientkey|privatekey|connectionstring|sas|credential|license/i;

function jsonKeys(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return prefix ? [prefix] : [];
  return Object.entries(value).flatMap(([key, child]) => jsonKeys(child, prefix ? `${prefix}:${key}` : key));
}

/** Key names of a configuration file; never its values. */
export function configKeys(file: string, text: string): ConfigEntry | null {
  let keys: string[] = [];
  if (/\.json$/i.test(file)) {
    try {
      keys = jsonKeys(JSON.parse(text.replace(/^\s*\/\/.*$/gm, '')));
    } catch {
      return null;
    }
  } else {
    keys = [
      ...[...text.matchAll(/<add\s+key="([^"]+)"/g)].map((m) => `appSettings:${m[1]}`),
      ...[...text.matchAll(/<connectionStrings[\s\S]*?<\/connectionStrings>/g)].flatMap((block) => [...block[0].matchAll(/<add\s+name="([^"]+)"/g)].map((m) => `connectionStrings:${m[1]}`)),
    ];
  }
  if (keys.length === 0) return null;
  return { file, keys, secretKeys: keys.filter((key) => SECRET_KEY.test(key) || /^connectionStrings:/i.test(key)) };
}

// Vendors an upgrade has to carry or replace, and the category the brief records them under.
const VENDORS: [RegExp, string, string][] = [
  [/dynamics|\bcrm\b/i, 'Microsoft Dynamics CRM', 'crm'], [/salesforce/i, 'Salesforce', 'crm'], [/hubspot/i, 'HubSpot', 'crm'],
  [/zoominfo/i, 'ZoomInfo', 'data-enrichment'], [/bigmarker/i, 'BigMarker', 'webinar'], [/cloudinary/i, 'Cloudinary', 'dam'],
  [/calendly/i, 'Calendly', 'scheduling'], [/googletagmanager|\bgtm\b/i, 'Google Tag Manager', 'analytics'], [/google.?analytics/i, 'Google Analytics', 'analytics'],
  [/recaptcha/i, 'reCAPTCHA', 'captcha'], [/algolia/i, 'Algolia', 'search'], [/azure.?search|cognitive.?search/i, 'Azure AI Search', 'search'],
  [/lucene/i, 'Lucene', 'search'], [/stripe/i, 'Stripe', 'payments'], [/paypal/i, 'PayPal', 'payments'], [/sendgrid/i, 'SendGrid', 'email'],
  [/mailchimp/i, 'Mailchimp', 'email'], [/vimeo/i, 'Vimeo', 'video'], [/wistia/i, 'Wistia', 'video'], [/youtube/i, 'YouTube', 'video'],
  [/intercom/i, 'Intercom', 'chat'], [/hotjar/i, 'Hotjar', 'analytics'], [/sharepoint/i, 'SharePoint', 'documents'],
  [/azure.?storage|blob/i, 'Azure Storage', 'storage'], [/amazon.?s3|amazonstorage/i, 'Amazon S3', 'storage'],
];

function integrationsFrom(inventory: SourceInventory, extra: string[]): IntegrationEntry[] {
  const evidence = new Map<string, IntegrationEntry>();
  const consider = (text: string, where: string) => {
    for (const [pattern, name, category] of VENDORS) {
      if (!pattern.test(text)) continue;
      const entry = evidence.get(name) ?? { name, category, evidence: [] };
      if (!entry.evidence.includes(where) && entry.evidence.length < 12) entry.evidence.push(where);
      evidence.set(name, entry);
    }
  };
  for (const project of inventory.projects) {
    consider(project.name, `project ${project.name}`);
    for (const pkg of project.packages) if (!/^(Kentico\.Xperience|Microsoft|System)\./.test(pkg.name)) consider(pkg.name, `package ${pkg.name} (${project.name})`);
  }
  for (const config of inventory.config) for (const key of config.keys) consider(key, `config ${config.file} ${key}`);
  for (const task of inventory.tasks) consider(task.name, `${task.kind} ${task.name}`);
  for (const component of inventory.components) consider(`${component.identifier} ${component.name}`, `${component.kind} ${component.identifier}`);
  for (const item of extra) consider(item, item);
  return [...evidence.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function frontendFrom(root: string, files: readonly string[]): Promise<FrontendEntry[]> {
  const entries: FrontendEntry[] = [];
  for (const manifest of files.filter((f) => /(^|\/)package\.json$/.test(f))) {
    let pkg: { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    try {
      pkg = JSON.parse(await readText(root, manifest));
    } catch {
      continue;
    }
    const dir = path.posix.dirname(manifest);
    const under = (f: string) => dir === '.' || f.startsWith(`${dir}/`);
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const frameworks = ['react', 'vue', '@angular/core', 'svelte', 'jquery', 'bootstrap', 'tailwindcss', 'sass', 'node-sass', 'webpack', 'vite', 'gulp', 'typescript']
      .filter((name) => name in deps);
    const folders = (pattern: RegExp) => [...new Set(files.filter((f) => under(f) && pattern.test(f)).map((f) => path.posix.dirname(f).split('/').slice(0, (dir === '.' ? 0 : dir.split('/').length) + 2).join('/')))].sort();
    entries.push({
      root: dir,
      packageManager: files.includes(`${dir === '.' ? '' : `${dir}/`}yarn.lock`) || files.includes('yarn.lock') ? 'yarn' : files.some((f) => f.endsWith('pnpm-lock.yaml')) ? 'pnpm' : 'npm',
      scripts: Object.keys(pkg.scripts ?? {}),
      frameworks,
      styleRoots: folders(/\.(scss|sass|less)$/i),
      scriptRoots: folders(/\.(tsx?|jsx?)$/i).filter((f) => !/\/(dist|build|wwwroot)\//.test(f)),
      builtAssets: [],
    });
  }
  // What a web project serves: built CSS/JS under wwwroot.
  // What a web project serves: built CSS/JS under wwwroot, given to the pipeline nearest the root (its main one).
  const served = files.filter((f) => /(^|\/)wwwroot\/.+\.(css|js)$/i.test(f) && !/\.min\.js$/i.test(f) && !/(^|\/)lib\//i.test(f));
  const main = [...entries].sort((a, b) => a.root.split('/').length - b.root.split('/').length)[0];
  if (main) main.builtAssets = served.slice(0, 50);
  return entries;
}

// ---- the adapter ---------------------------------------------------------------------------------------------------

/** Fills the code half of a KX13/KX12 inventory. `files` are the project's files (listSourceFiles). */
export async function readKenticoCode(inventory: SourceInventory, root: string, files: readonly string[]): Promise<void> {
  const admin = adminRoot(files);
  const shipped = files.filter((f) => isShippedAdminPath(f, admin));
  if (shipped.length > 0) {
    inventory.findings.push({ severity: 'info', message: `${shipped.length} file(s) in the admin folders Kentico ships (${SHIPPED_ADMIN_FOLDERS.join(', ')}) were not read; a customisation made inside them is not in this inventory.`, source: { file: admin ?? '.' } });
  }
  const sourceFiles = files.filter((f) => !isShippedAdminPath(f, admin));
  const csFiles = sourceFiles.filter((f) => f.endsWith('.cs') && !/\.designer\.cs$/i.test(f) && !/(^|\/)(Connected Services|Service References)\//i.test(f));
  const views = sourceFiles.filter((f) => f.endsWith('.cshtml'));
  const symbols = new Symbols();
  const texts = new Map<string, string>();
  for (const file of csFiles) {
    const text = await readText(root, file);
    texts.set(file, text);
    for (const cls of classesIn(text, file)) symbols.add(cls);
  }

  // ---- projects
  for (const file of sourceFiles.filter((f) => /\.csproj$/i.test(f))) {
    const configFile = `${path.posix.dirname(file) === '.' ? '' : `${path.posix.dirname(file)}/`}packages.config`;
    inventory.projects.push(projectFrom(file, await readText(root, file), sourceFiles.includes(configFile) ? await readText(root, configFile) : null));
  }

  // ---- registrations
  const components: ComponentEntry[] = [];
  const routes: RouteEntry[] = [];
  const tasks: TaskEntry[] = [];
  for (const [file, text] of texts) {
    // Views a controller in this file renders by path: a page template or page route registered here uses them.
    let renderedViews = [...new Set([...text.matchAll(/\b(?:Partial)?View\s*\(\s*"(~?\/[^"]+\.cshtml)"/g)].map((m) => m[1].replace(/^~\//, '')))]
      .map((view) => views.find((v) => v.toLowerCase().endsWith(view.toLowerCase())) ?? view).sort();
    // `return View(model)`: MVC's convention, Views/<Controller>/<Action>.cshtml.
    const controller = /\bclass\s+(\w+)Controller\b/.exec(text)?.[1];
    if (renderedViews.length === 0 && controller) renderedViews = views.filter((v) => v.toLowerCase().includes(`/views/${controller.toLowerCase()}/`));
    for (const use of assemblyAttributes(text)) {
      const line = lineAt(text, use.offset);
      if (KINDS[use.name]) {
        const component = componentFrom(symbols, use, file, line, views);
        if (component.kind === 'page-template' && component.views.length === 0) component.views = renderedViews;
        components.push(component);
      }
      else if (use.name === 'RegisterPageRoute') {
        const contentType = symbols.resolve(use.positional[0]);
        routes.push({
          kind: 'page-route', pattern: null, contentType: contentType ?? use.positional[0], controller: typeofName(use.positional[1]) ?? use.positional[1] ?? '',
          action: symbols.resolve(use.named.ActionName) ?? null, ...(renderedViews.length > 0 ? { views: renderedViews } : {}), source: { file, line },
        });
      } else if (use.name === 'RegisterModule') {
        tasks.push({ name: typeofName(use.positional[0]) ?? use.positional[0] ?? '', kind: 'module', source: { file, line } });
      }
    }
    // Attribute routes on controllers and actions.
    for (const match of text.matchAll(/\[(?:Route|Http(?:Get|Post|Put|Delete))\(\s*(@?"[^"]*")/g)) {
      const pattern = stringLiteral(match[1]);
      const controller = [...text.slice(0, match.index).matchAll(/\bclass\s+(\w+)/g)].pop()?.[1] ?? path.posix.basename(file, '.cs');
      if (pattern) routes.push({ kind: 'attribute-route', pattern, contentType: null, controller, action: null, source: { file, line: lineAt(text, match.index) } });
    }
    for (const match of text.matchAll(/Map(?:Controller|Area(?:Controller)?)?Route\s*\(\s*(?:name\s*:\s*)?(@?"[^"]*")\s*,\s*(?:pattern\s*:\s*|areaName\s*:\s*@?"[^"]*"\s*,\s*(?:pattern\s*:\s*)?)?(@?"[^"]*")?/g)) {
      routes.push({ kind: 'conventional', pattern: stringLiteral(match[2] ?? '') ?? stringLiteral(match[1]), contentType: null, controller: '(conventional)', action: null, source: { file, line: lineAt(text, match.index) } });
    }
    // Global event handlers (`DocumentEvents.Insert.After += ...`).
    const handlers = [...text.matchAll(/\b(\w+Events)\.(\w+)\.(Before|After|Execute)\s*\+=/g)].map((m) => `${m[1]}.${m[2]}.${m[3]}`);
    if (handlers.length > 0) tasks.push({ name: `${path.posix.basename(file, '.cs')}: ${[...new Set(handlers)].join(', ')}`, kind: 'event-handler', source: { file } });
  }
  for (const cls of [...symbols.byName.values()].flat()) {
    if (cls.bases.some((base) => /^(CMS\.Scheduler\.)?ITask$/.test(base))) tasks.push({ name: cls.name, kind: 'scheduled-task', source: { file: cls.file } });
  }
  inventory.components.push(...components.sort((a, b) => a.kind.localeCompare(b.kind) || a.identifier.localeCompare(b.identifier)));
  inventory.routes.push(...routes);
  inventory.tasks.push(...tasks);

  // ---- generated classes: page types, forms, custom tables, module classes (the database has their fields)
  const types: ContentTypeEntry[] = [];
  for (const cls of [...symbols.byName.values()].flat()) {
    const base = cls.bases[0]?.replace(/<.*$/, '').split('.').pop() ?? '';
    const kind = base === 'TreeNode' ? 'page' : base === 'BizFormItem' ? 'form' : base === 'CustomTableItem' ? 'custom-table' : /^(AbstractInfo|AbstractInfoBase)$/.test(base) ? 'module-class' : null;
    if (!kind) continue;
    const codeName = cls.constants.CLASS_NAME ?? cls.constants.OBJECT_TYPE ?? null;
    if (!codeName) continue;
    types.push({
      codeName, displayName: cls.name, kind, inherits: null, fields: [], usage: null,
      renderedBy: routes.filter((r) => r.contentType === codeName).map((r) => `${r.controller}${r.action ? `.${r.action}` : ''}`),
      source: { file: cls.file },
    });
  }
  inventory.contentTypes.push(...types.sort((a, b) => a.codeName.localeCompare(b.codeName)));

  // ---- custom CMS modules shipped with the admin (App_Data/CMSModules/<Module>): Kentico's own have no dot
  const modules = new Map<string, ModuleEntry>();
  for (const file of sourceFiles) {
    const match = /(^|\/)App_Data\/CMSModules\/([^/]+)\//.exec(file);
    if (!match || !match[2].includes('.')) continue;
    const entry = modules.get(match[2]) ?? { codeName: match[2], displayName: match[2], custom: true, classes: [], code: [], source: { file: `${file.slice(0, match.index + match[0].length - 1)}` } };
    modules.set(match[2], entry);
  }
  for (const [name, entry] of modules) {
    const token = name.split('.').pop()!.toLowerCase();
    entry.code = csFiles.filter((f) => f.toLowerCase().includes(token)).slice(0, 20);
  }
  inventory.modules.push(...[...modules.values()].sort((a, b) => a.codeName.localeCompare(b.codeName)));

  // ---- configuration (key names only), frontend, integrations
  for (const file of sourceFiles.filter((f) => /(^|\/)(appsettings[\w.]*\.json|connectionstring[\w.]*\.json|web[\w.]*\.config|ConnectionStrings[\w.]*\.config|app\.config)$/i.test(f))) {
    const entry = configKeys(file, await readText(root, file));
    if (entry) inventory.config.push(entry);
  }
  inventory.frontend.push(...await frontendFrom(root, sourceFiles));
  inventory.integrations.push(...integrationsFrom(inventory, inventory.modules.map((m) => `module ${m.codeName}`)));

  const unresolved = components.filter((c) => !c.identifier || /^[A-Za-z_][\w.]*$/.test(c.identifier) && !c.identifier.includes('.') && symbols.resolve(c.identifier) === null && c.identifier === c.identifier.toUpperCase());
  for (const component of unresolved) {
    inventory.findings.push({ severity: 'warning', message: `The ${component.kind} identifier '${component.identifier}' could not be resolved to a string.`, source: component.source });
  }
  inventory.coverage.code = true;
}
