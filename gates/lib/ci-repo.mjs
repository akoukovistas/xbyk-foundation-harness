// Reads an Xperience Continuous Integration repository into the model the `ci-xml` gate asserts over.
//
// Layout, verified against the DevEx benchmark's committed repository:
//
//   App_Data/CIRepository/
//     repository.config
//     @global/cms.channel/<name>.xml                 ChannelName, ChannelDisplayName, ChannelType
//     @global/cms.contentlanguage/<name>.xml         ContentLanguageCultureFormat, ...IsDefault, ...Fallback...
//     @global/cms.contenttype/<name>.xml             ClassName, ClassDisplayName, ClassContentTypeType
//     @global/cms.taxonomy/<name>.xml                TaxonomyName
//     @global/cms.contentitem|...commondata|...languagemetadata|contentitemdata.<type>/**   reusable items
//     <Channel>/cms.websitechannel/**                WebsiteChannelDomain, ...PrimaryContentLanguageID
//     <Channel>/cms.webpageitem/**                   WebPageItemTreePath, ...Order, ...ParentID
//     <Channel>/cms.webpageurlpath/**                WebPageUrlPath, ...ContentLanguageID, ...IsCanonical
//     <Channel>/cms.contentitem|...commondata|...languagemetadata|contentitemdata.<type>/** page items
//
// Reusable field schema fields land on `cms.contentitemcommondata`: the SEO and Teaser schemas of stage
// 02 are why `<SEORouteKey>` is a child of that element and not of the page type's own data file.

import path from 'node:path';

import { walkFiles, readTextOrNull, relative } from './fs.mjs';
import { parseXml, documentElement, childText, reference } from './xml.mjs';

export const GLOBAL = '@global';

/** Published, per `ContentItemLanguageMetadataLatestVersionStatus` / `ContentItemCommonDataVersionStatus`. */
export const VERSION_STATUS_PUBLISHED = '2';

/**
 * Load a CI repository.
 * @returns {Promise<CiRepository|null>} null when the directory does not exist or holds no XML.
 */
export async function loadCiRepository(root) {
  const files = await walkFiles(root, { filter: (f) => f.toLowerCase().endsWith('.xml') });
  if (files.length === 0) return null;

  const objects = [];
  for (const file of files) {
    const text = await readTextOrNull(file);
    if (text === null) continue;
    let element;
    try {
      element = documentElement(parseXml(text));
    } catch {
      continue;
    }
    if (!element) continue;
    const rel = relative(root, file);
    const segments = rel.split('/');
    objects.push({
      file,
      rel,
      scope: segments[0],
      objectType: element.name,
      node: element,
    });
  }
  return new CiRepository(root, objects);
}

export class CiRepository {
  constructor(root, objects) {
    this.root = root;
    this.objects = objects;
    this.byType = new Map();
    for (const object of objects) {
      const list = this.byType.get(object.objectType);
      if (list) list.push(object);
      else this.byType.set(object.objectType, [object]);
    }
  }

  of(objectType, scope = null) {
    const list = this.byType.get(objectType) ?? [];
    return scope === null ? list : list.filter((object) => object.scope === scope);
  }

  /** Channel folder names, i.e. everything under the repository root that is not `@global`. */
  get channelScopes() {
    return [...new Set(this.objects.map((object) => object.scope))].filter((scope) => scope !== GLOBAL).sort();
  }

  get channels() {
    return this.of('cms.channel').map(({ node, rel }) => ({
      rel,
      codeName: childText(node, 'ChannelName'),
      displayName: childText(node, 'ChannelDisplayName'),
      type: childText(node, 'ChannelType'),
      guid: childText(node, 'ChannelGUID'),
    }));
  }

  get websiteChannels() {
    return this.of('cms.websitechannel').map(({ node, rel, scope }) => ({
      rel,
      scope,
      channel: reference(node, 'WebsiteChannelChannelID')?.codeName ?? scope,
      domain: childText(node, 'WebsiteChannelDomain'),
      homePage: childText(node, 'WebsiteChannelHomePage'),
      primaryLanguage: reference(node, 'WebsiteChannelPrimaryContentLanguageID')?.codeName ?? null,
    }));
  }

  get languages() {
    return this.of('cms.contentlanguage').map(({ node, rel }) => ({
      rel,
      name: childText(node, 'ContentLanguageName'),
      culture: childText(node, 'ContentLanguageCultureFormat'),
      displayName: childText(node, 'ContentLanguageDisplayName'),
      isDefault: (childText(node, 'ContentLanguageIsDefault') ?? 'False').toLowerCase() === 'true',
      fallback: reference(node, 'ContentLanguageFallbackContentLanguageID')?.codeName ?? null,
      flagIcon: childText(node, 'ContentLanguageFlagIconName'),
    }));
  }

  get contentTypes() {
    return this.of('cms.contenttype').map(({ node, rel }) => ({
      rel,
      codeName: childText(node, 'ClassName'),
      displayName: childText(node, 'ClassDisplayName'),
      kind: childText(node, 'ClassContentTypeType'),
      icon: childText(node, 'ClassIconClass'),
    }));
  }

  get taxonomies() {
    return this.of('cms.taxonomy').map(({ node, rel }) => ({
      rel,
      codeName: childText(node, 'TaxonomyName'),
      title: childText(node, 'TaxonomyTitle'),
    }));
  }

  /** Page items of one channel folder (or of every channel when `scope` is null). */
  pageItems(scope = null) {
    return this.of('cms.webpageitem', scope).map(({ node, rel, scope: found }) => ({
      rel,
      scope: found,
      contentItem: reference(node, 'WebPageItemContentItemID')?.codeName ?? null,
      name: childText(node, 'WebPageItemName'),
      order: Number.parseInt(childText(node, 'WebPageItemOrder') ?? '', 10),
      treePath: childText(node, 'WebPageItemTreePath'),
      parent: reference(node, 'WebPageItemParentID')?.codeName ?? null,
      channel: reference(node, 'WebPageItemWebsiteChannelID')?.parentCodeName ?? found,
    }));
  }

  urlPaths(scope = null) {
    return this.of('cms.webpageurlpath', scope).map(({ node, rel, scope: found }) => ({
      rel,
      scope: found,
      path: childText(node, 'WebPageUrlPath') ?? '',
      language: reference(node, 'WebPageUrlPathContentLanguageID')?.codeName ?? null,
      isCanonical: (childText(node, 'WebPageUrlPathIsCanonical') ?? 'True').toLowerCase() === 'true',
      isLatest: (childText(node, 'WebPageUrlPathIsLatest') ?? 'True').toLowerCase() === 'true',
      isDraft: (childText(node, 'WebPageUrlPathIsDraft') ?? 'False').toLowerCase() === 'true',
      webPageItem: reference(node, 'WebPageUrlPathWebPageItemID')?.codeName ?? null,
      channel: reference(node, 'WebPageUrlPathWebsiteChannelID')?.parentCodeName ?? found,
    }));
  }

  contentItems(scope = null) {
    return this.of('cms.contentitem', scope).map(({ node, rel, scope: found }) => ({
      rel,
      scope: found,
      codeName: childText(node, 'ContentItemName'),
      contentType: reference(node, 'ContentItemContentTypeID')?.codeName ?? null,
      channel: reference(node, 'ContentItemChannelID')?.codeName ?? null,
      isReusable: (childText(node, 'ContentItemIsReusable') ?? 'False').toLowerCase() === 'true',
      guid: childText(node, 'ContentItemGUID'),
    }));
  }

  /**
   * Common data rows: one per content item per language. This is where the reusable field schemas live,
   * so `seo` and `teaser` come from here, and so do the two Page Builder JSON blobs.
   */
  commonData(scope = null) {
    return this.of('cms.contentitemcommondata', scope).map(({ node, rel, scope: found }) => ({
      rel,
      scope: found,
      contentItem: reference(node, 'ContentItemCommonDataContentItemID')?.codeName ?? null,
      language: reference(node, 'ContentItemCommonDataContentLanguageID')?.codeName ?? null,
      versionStatus: childText(node, 'ContentItemCommonDataVersionStatus'),
      isLatest: (childText(node, 'ContentItemCommonDataIsLatest') ?? 'False').toLowerCase() === 'true',
      guid: childText(node, 'ContentItemCommonDataGUID'),
      routeKey: childText(node, 'SEORouteKey'),
      seoTitle: childText(node, 'SEOTitle'),
      seoDescription: childText(node, 'SEODescription'),
      noIndex: (childText(node, 'SEONoIndex') ?? 'False').toLowerCase() === 'true',
      excludeFromSitemap: (childText(node, 'SEOExcludeFromSitemap') ?? 'False').toLowerCase() === 'true',
      widgetsJson: childText(node, 'ContentItemCommonDataVisualBuilderWidgets'),
      templateJson: childText(node, 'ContentItemCommonDataVisualBuilderTemplateConfiguration'),
      node,
    }));
  }

  languageMetadata(scope = null) {
    return this.of('cms.contentitemlanguagemetadata', scope).map(({ node, rel, scope: found }) => ({
      rel,
      scope: found,
      contentItem: reference(node, 'ContentItemLanguageMetadataContentItemID')?.codeName ?? null,
      language: reference(node, 'ContentItemLanguageMetadataContentLanguageID')?.codeName ?? null,
      displayName: childText(node, 'ContentItemLanguageMetadataDisplayName'),
      latestVersionStatus: childText(node, 'ContentItemLanguageMetadataLatestVersionStatus'),
    }));
  }

  /** The per-content-type data rows (`contentitemdata.<type>`), with their own fields as text. */
  typeData(scope = null) {
    const rows = [];
    for (const [objectType, list] of this.byType) {
      if (!objectType.startsWith('contentitemdata.')) continue;
      for (const object of list) {
        if (scope !== null && object.scope !== scope) continue;
        const ref = reference(object.node, 'ContentItemDataCommonDataID');
        const fields = {};
        for (const child of object.node.children) {
          if (child.name.startsWith('ContentItemData')) continue;
          fields[child.name] = child.text;
        }
        rows.push({
          rel: object.rel,
          scope: object.scope,
          typeName: objectType.slice('contentitemdata.'.length),
          commonDataGuid: ref?.guid ?? null,
          contentItem: ref?.parentCodeName ?? null,
          fields,
        });
      }
    }
    return rows;
  }
}

/** Parse one of the two Page Builder JSON blobs, tolerating the CDATA whitespace Xperience writes. */
export function parseBuilderJson(raw) {
  if (!raw) return null;
  const text = raw.trim();
  if (text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Every widget instance in a stored Page Builder configuration, flattened. */
export function widgetsOf(configuration) {
  const widgets = [];
  for (const area of configuration?.editableAreas ?? []) {
    for (const section of area.sections ?? []) {
      for (const zone of section.zones ?? []) {
        for (const widget of zone.widgets ?? []) {
          widgets.push({ area: area.identifier, section: section.type, widget });
        }
      }
    }
  }
  return widgets;
}

/** Every section type used in a stored Page Builder configuration. */
export function sectionTypesOf(configuration) {
  const types = [];
  for (const area of configuration?.editableAreas ?? []) {
    for (const section of area.sections ?? []) {
      if (section.type) types.push(section.type);
    }
  }
  return types;
}

/** Every widget property value that is a string, with the widget type and property name beside it. */
export function widgetPropertyStrings(configuration) {
  const values = [];
  for (const { widget } of widgetsOf(configuration)) {
    for (const variant of widget.variants ?? []) {
      for (const [name, value] of Object.entries(variant.properties ?? {})) {
        if (typeof value === 'string' && value.length > 0) {
          values.push({ widgetType: widget.type, property: name, value });
        }
      }
    }
  }
  return values;
}

/** Every content-item identifier a stored Page Builder configuration references. */
export function referencedIdentifiers(configuration) {
  const identifiers = new Set();
  const visit = (value) => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
      return;
    }
    if (value && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) {
        if ((key === 'identifier' || key === 'webPageGuid' || key === 'Identifier' || key === 'WebPageGuid') && typeof entry === 'string') {
          identifiers.add(entry.toLowerCase());
        } else {
          visit(entry);
        }
      }
    }
  };
  for (const { widget } of widgetsOf(configuration)) {
    for (const variant of widget.variants ?? []) visit(variant.properties ?? {});
  }
  return identifiers;
}

/** `App_Data/CIRepository` relative to a file, for evidence that a human can open. */
export function repoRelative(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}
