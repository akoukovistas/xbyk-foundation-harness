// kfb prepare --source ingest:<ingestDir>: an existing project, ingested (kfb ingest scan / run / capture), into a
// brief. Two halves:
//
//   capture/        the slice rendered from the running source site, in the crawl format: the sales CLI reader turns
//                   it into the design mirror, tokens, navigation and the copy (sales-cli.ts, reused unchanged)
//   inventory/      what only the source knows replaces what a crawl has to guess: each route's archetype comes from
//                   its page template or page type, not the URL tree; the source's content types with their fields and
//                   usage become the evidence the content-model step (kfb model) remodels for Xperience by Kentico
//
// Local addresses the capture was made from (http://localhost:<port>) never reach the brief: the source site URL is
// left for the owner, and each page's provenance names its node in the source database instead.
import path from 'node:path';

import type { FormComponent, FormsInventory, InventoryForm } from '../../forms/detect.ts';
import { FORMS_FEATURE_DIR, FORMS_FEATURE_ID } from '../../forms/feature.ts';
import { SOURCE_ORIGIN } from '../../ingest/capture.ts';
import type { SourceInventory, SourcePage } from '../../ingest/inventory.ts';
import { BRIEF_PATHS, BriefError, hashFile, isDirectory, isFile, readJson } from '../load.ts';
import type { Archetype, BriefRoute, NavigationItem } from '../types.ts';
import { makeProv, type Contribution } from './common.ts';
import { salesCliContribution } from './sales-cli.ts';

export const SOURCE_MODEL_DOC = `${BRIEF_PATHS.modelDocs}/source-content-model.md`;

/** `Xperience.BlogPostTemplate` -> `blog-post`; `Acme.RobotsTxt` -> `robots-txt`. */
export function archetypeId(identifier: string): string {
  const last = identifier.split('.').pop() ?? identifier;
  const kebab = last.replace(/Template$/, '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2').toLowerCase();
  return kebab || 'content';
}

/** A page's archetype: home, else its page template, else its page type. */
export function archetypeOfPage(page: SourcePage): string {
  if (page.urlPath === '/') return 'home';
  return archetypeId(page.template ?? page.contentType);
}

/** The source's content types as a document the content-model step reads: kinds, fields, usage and how each renders. */
export function sourceModelDocument(inventory: SourceInventory, pages: readonly SourcePage[]): string {
  const types = inventory.contentTypes.filter((t) => !['system', 'form'].includes(t.kind));
  const order = ['page', 'reusable', 'folder', 'custom-table', 'module-class', 'other'];
  const lines = [
    '# The source content model',
    '',
    `The content types of the existing ${inventory.source.platform.toUpperCase()}${inventory.source.version ? ` ${inventory.source.version}` : ''} site, read from its database by kfb ingest. Remodel them for Xperience by Kentico: what is a page and what is reusable content, which fields belong in a reusable field schema, what becomes a taxonomy. Keep every field a page actually uses; a type no page uses is listed for completeness, not as something to build.`,
    '',
    `Pages with a URL: ${pages.length} (${pages.filter((p) => p.published).length} live). Usage counts are pages or items per culture.`,
  ];
  for (const kind of order) {
    const group = types.filter((t) => t.kind === kind).sort((a, b) => (b.usage?.total ?? 0) - (a.usage?.total ?? 0));
    if (group.length === 0) continue;
    lines.push('', `## ${kind === 'page' ? 'Pages (have a URL)' : kind === 'reusable' ? 'Content without a URL (used by other pages)' : kind === 'folder' ? 'Folders' : kind === 'custom-table' ? 'Custom tables' : kind === 'module-class' ? 'Custom module classes' : 'Other'}`);
    for (const type of group) {
      const usage = type.usage ? `${type.usage.total} ${kind === 'custom-table' || kind === 'module-class' ? 'row(s)' : 'item(s)'}` : 'usage unknown';
      lines.push('', `### ${type.displayName} (\`${type.codeName}\`)`, '', `- ${usage}${type.inherits ? `; inherits ${type.inherits}` : ''}${type.renderedBy.length ? `; rendered by ${type.renderedBy.join(', ')}` : ''}`);
      const own = type.fields.filter((f) => !f.inherited);
      if (own.length > 0) {
        lines.push('', '| Field | Type | Required | Editor | Caption |', '| --- | --- | --- | --- | --- |');
        for (const field of own) lines.push(`| \`${field.name}\` | ${field.dataType}${field.size ? `(${field.size})` : ''} | ${field.required ? 'yes' : 'no'} | ${field.editor ?? ''} | ${(field.caption ?? '').replace(/\|/g, '\\|')} |`);
      }
      const inherited = type.fields.filter((f) => f.inherited).map((f) => f.name);
      if (inherited.length > 0) lines.push('', `Inherited fields: ${inherited.join(', ')}.`);
    }
  }
  const widgets = inventory.components.filter((c) => c.kind === 'widget' && (c.usage ?? 0) > 0).sort((a, b) => (b.usage ?? 0) - (a.usage ?? 0));
  if (widgets.length > 0) {
    lines.push('', '## Page Builder widgets in use', '', 'Content editors place these on pages; their properties are content too (a widget that picks pages or items is a relationship).', '');
    for (const widget of widgets) {
      const properties = widget.properties.filter((p) => p.editor).map((p) => `${p.name} (${(p.editor ?? '').replace(/\.IDENTIFIER$/, '')})`);
      lines.push(`- **${widget.name}** \`${widget.identifier}\`, ${widget.usage} page(s)${properties.length ? `: ${properties.join(', ')}` : ''}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

// The source's Form Builder components that have a default in Xperience by Kentico; any other is listed, not approximated.
const FORM_COMPONENTS: Readonly<Record<string, FormComponent>> = {
  'Kentico.TextInput': 'Text', 'Kentico.EmailInput': 'Email', 'Kentico.TextArea': 'Text area', 'Kentico.DropDown': 'Drop-down list',
  'Kentico.RadioButtons': 'Radio buttons', 'Kentico.CheckBox': 'Single checkbox', 'Kentico.MultipleChoice': 'Checkboxes',
  'Kentico.IntInput': 'Number', 'Kentico.FileUploader': 'Upload file',
};

/**
 * The forms the slice's pages show, from the source database rather than read off their markup: each with the fields
 * its Form Builder layout places, in that order, and the submit text the source set. A reCAPTCHA component is the form's
 * captcha, not a field. Forms on live pages outside the slice come with the content import, not this build.
 */
export function sourceFormsInventory(inventory: SourceInventory, pages: readonly SourcePage[], routeKeyByPath: ReadonlyMap<string, string>): { inventory: FormsInventory; missing: string[] } {
  const byCode = new Map(inventory.forms.map((f) => [f.codeName.toLowerCase(), f]));
  const placements = new Map<string, { routeKeys: string[]; paths: string[]; pageCount: number }>();
  for (const page of pages.filter((p) => p.published && !p.secured)) {
    for (const code of page.forms ?? []) {
      const entry = placements.get(code.toLowerCase()) ?? { routeKeys: [], paths: [], pageCount: 0 };
      entry.pageCount++;
      const routeKey = routeKeyByPath.get(page.urlPath.toLowerCase());
      if (routeKey && !entry.routeKeys.includes(routeKey)) {
        entry.routeKeys.push(routeKey);
        entry.paths.push(page.urlPath);
      }
      placements.set(code.toLowerCase(), entry);
    }
  }
  const forms: InventoryForm[] = [];
  const missing: string[] = [];
  for (const [code, placement] of [...placements].filter(([, p]) => p.routeKeys.length > 0).sort(([a], [b]) => a.localeCompare(b))) {
    const form = byCode.get(code);
    if (!form) {
      missing.push(code);
      continue;
    }
    const fields = form.fields ?? [];
    forms.push({
      codeName: form.codeName, displayName: form.displayName, placement: 'page', region: 'main', routeKeys: placement.routeKeys,
      sourcePages: placement.paths, pageCount: placement.pageCount, ...(form.submitText ? { submitText: form.submitText } : {}),
      captcha: fields.some((f) => /recaptcha/i.test(f.component ?? '')) ? 'recaptcha' : 'none', contextText: '',
      fields: fields.filter((f) => !/recaptcha/i.test(f.component ?? '')).map((f) => {
        const component = f.hidden ? null : FORM_COMPONENTS[f.component ?? ''] ?? null;
        return {
          name: f.name, label: f.label ?? f.name, sourceType: f.component ?? f.dataType, component, required: f.required,
          ...(component ? {} : { unsupported: f.hidden ? 'a hidden field the source site fills in itself (never shown to the visitor)' : f.component === 'Kentico.ConsentAgreement' ? 'a consent agreement (data protection)' : `the source's own form component ${f.component ?? f.dataType}` }),
          ...(f.options ? { options: f.options } : {}),
        };
      }),
    });
  }
  return { inventory: { schemaVersion: 1, kind: 'forms-inventory', forms, excluded: [], external: [] }, missing };
}

export async function ingestContribution(location: string, sourceId: string, briefDir: string): Promise<Contribution> {
  const dir = path.resolve(location);
  const inventoryFile = path.join(dir, 'inventory', 'source-inventory.json');
  const pagesFile = path.join(dir, 'inventory', 'pages.json');
  const captureDir = path.join(dir, 'capture');
  if (!isFile(inventoryFile)) throw new BriefError(`${dir} is not an ingest folder (no inventory/source-inventory.json; run kfb ingest scan)`);
  if (!isFile(pagesFile)) throw new BriefError(`${dir} has no page list (inventory/pages.json): scan the source with its database`);
  if (!isDirectory(captureDir)) throw new BriefError(`${dir} has no capture: run kfb ingest run, then kfb ingest capture`);
  const inventory = await readJson<SourceInventory>(inventoryFile);
  const pages = (await readJson<{ pages: SourcePage[] }>(pagesFile)).pages;

  // ---- the rendered slice: design, tokens, navigation, copy
  const c = await salesCliContribution(captureDir, sourceId, briefDir);
  c.kind = 'ingest';
  c.ref = dir;
  c.sourceFiles['inventory/source-inventory.json'] = await hashFile(inventoryFile);
  c.sourceFiles['inventory/pages.json'] = await hashFile(pagesFile);
  delete c.project.sourceUrl;
  const primary = c.project.primaryLanguage ?? inventory.sites[0]?.defaultCulture ?? 'en-US';

  // ---- routes: the archetype from the template or page type, provenance from the source database
  const byPath = new Map(pages.filter((p) => p.culture === primary).map((p) => [p.urlPath.toLowerCase(), p]));
  let matched = 0;
  for (const route of c.routes) {
    const variant = route.variants[primary];
    if (!variant) continue;
    delete variant.sourceUrl;
    if (route.container) continue;
    const page = byPath.get(variant.path.toLowerCase().replace(/\/+$/, '') || '/');
    if (!page) {
      c.warnings.push(`${variant.path}: captured, but not a page with a URL in the source database`);
      continue;
    }
    matched++;
    route.archetype = archetypeOfPage(page);
    route._prov = makeProv(sourceId, `inventory/pages.json#${page.id}`, 'high', {
      note: `${page.contentType}${page.template ? `, template ${page.template}` : ''}, tree ${page.treePath}; rendered from the running source site`,
    });
  }
  // ---- links to the site's pages outside the slice (SOURCE_ORIGIN): a route when the slice has the page, else the path
  const routeByPath = new Map(c.routes.map((r) => [(r.variants[primary]?.path ?? '').toLowerCase().replace(/\/+$/, '') || '/', r.routeKey]));
  const relink = (items: NavigationItem[]) => {
    for (const item of items) {
      if (item.href?.startsWith(SOURCE_ORIGIN)) {
        const target = item.href.slice(SOURCE_ORIGIN.length) || '/';
        const routeKey = routeByPath.get(target.split(/[?#]/)[0].toLowerCase().replace(/\/+$/, '') || '/');
        if (routeKey) {
          item.routeKey = routeKey;
          delete item.href;
        } else item.href = target;
      }
      if (item.children) relink(item.children);
    }
  };
  for (const menu of c.menus) relink(menu.items);
  // The copy names the address it was rendered from: keep the site path, never the local origin.
  const captureOrigin = new URL((await readJson<{ url: string }>(path.join(captureDir, 'crawl.json'))).url).origin;
  for (const page of c.pages) {
    page.body = page.body.split(SOURCE_ORIGIN).join('').split(captureOrigin).join('')
      .replace('from the sales CLI crawl (rendered.html)', 'from the source site as it rendered (kfb ingest capture)');
    delete page.frontMatter.sourceUrl;
  }
  for (const asset of c.assets?.entries ?? []) {
    if (Array.isArray(asset.sourceUrls)) asset.sourceUrls = (asset.sourceUrls as string[]).map((u) => (u.startsWith(captureOrigin) ? u.slice(captureOrigin.length) || '/' : u));
  }

  // Archetypes follow the routes' new ids: the first route of each is its reference.
  const archetypes = new Map<string, Archetype>();
  for (const route of c.routes.filter((r) => !r.container) as BriefRoute[]) {
    const existing = archetypes.get(route.archetype);
    if (existing) {
      existing.routeKeys = [...(existing.routeKeys ?? []), route.routeKey];
      continue;
    }
    archetypes.set(route.archetype, {
      id: route.archetype, status: 'captured-unverified', reference: route.variants[primary]?.design, locale: primary, routeKeys: [route.routeKey], fidelityScore: null,
      _prov: makeProv(sourceId, `capture (${route.routeKey})`, 'medium', { note: 'rendered from the running source site with its CSS, images and fonts; not yet checked to render offline like the original' }),
    });
  }
  c.archetypes = [...archetypes.values()];
  c.detectedLanguages = [...new Set(inventory.sites.flatMap((s) => s.cultures))].filter((culture) => culture !== primary).sort();

  // ---- forms: the brief's forms section, so compile builds the source's forms instead of detecting them in markup
  const routeKeyOfPage = new Map<string, string>();
  for (const route of c.routes.filter((r) => !r.container)) {
    const routePath = (route.variants[primary]?.path ?? '').toLowerCase().replace(/\/+$/, '') || '/';
    routeKeyOfPage.set(routePath, route.routeKey);
  }
  const forms = sourceFormsInventory(inventory, pages.filter((p) => p.culture === primary), routeKeyOfPage);
  c.files.push({ from: inventoryFile, to: `${FORMS_FEATURE_DIR}/pack.json`, text: `${JSON.stringify({ schemaVersion: 1, id: FORMS_FEATURE_ID, data: { inventory: forms.inventory }, _prov: makeProv(sourceId, 'inventory/source-inventory.json#forms', 'high') }, null, 2)}\n` });
  for (const code of forms.missing) c.warnings.push(`a page shows the form ${code}, which the source database does not have`);
  const liveForms = new Set(pages.filter((p) => p.published && !p.secured && p.culture === primary).flatMap((p) => p.forms ?? []).map((f) => f.toLowerCase()));
  if (liveForms.size > forms.inventory.forms.length) c.warnings.push(`${liveForms.size - forms.inventory.forms.length} more form(s) are on live pages outside the slice: they come with the content import, not this build`);

  // ---- the content-model step's evidence: the source model, not a guess from rendered pages
  c.files.push({ from: inventoryFile, to: SOURCE_MODEL_DOC, text: sourceModelDocument(inventory, pages) });
  c.followUps = c.followUps.filter((f) => f.step !== 'model');
  c.followUps.push({
    step: 'model',
    reason: `remodel the source's ${inventory.contentTypes.filter((t) => ['page', 'reusable'].includes(t.kind)).length} page and content types for Xperience by Kentico (kfb model), with ${SOURCE_MODEL_DOC} as evidence`,
    refs: [SOURCE_MODEL_DOC],
  });
  c.warnings = c.warnings.filter((w) => !/no content-model\.md found/.test(w));
  c.counts = { ...c.counts, forms: forms.inventory.forms.length, sourcePages: pages.length, livePages: pages.filter((p) => p.published).length, matchedRoutes: matched, archetypes: c.archetypes.length };
  return c;
}
