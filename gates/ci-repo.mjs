#!/usr/bin/env node
// G5 (`ci-xml`) — everything the Continuous Integration repository can be asked about the content the
// builder produced, without starting the site. It runs in about a second over a few thousand XML files
// and it is the gate that catches the failures a 200 cannot see: a missing route key, a duplicated URL
// path, a page in the wrong place in the tree, a widget holding page copy, reuse that is really a copy.
//
//   node gates/ci-repo.mjs --spec <stage-spec.resolved.json> --workspace <path> --out <gate.json>
//                                 [--only <check>] [--log <path>]

import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { main, isMain, finding, requirementFor, severityFor } from './lib/gate.mjs';
import { ciRepositoryDir, relative, shorten } from './lib/fs.mjs';
import {
  loadCiRepository,
  parseBuilderJson,
  widgetPropertyStrings,
  widgetsOf,
  sectionTypesOf,
  referencedIdentifiers,
  VERSION_STATUS_PUBLISHED,
} from './lib/ci-repo.mjs';
import { itemText, nearDuplicates } from './lib/text.mjs';

const GATE = 'ci-xml';

/** Longest a widget property string may be before it is page copy rather than a layout choice. */
const MAX_WIDGET_LITERAL = 120;

/** Widget properties that legitimately hold a long string: they are layout, not copy. */
const LAYOUT_PROPERTY = /^(variant|layout|alignment|columns|theme|style|size|width|anchor|sectionId|cssClass|class)$/i;

async function repository(ctx) {
  if (!ctx._repo) {
    const root = await ciRepositoryDir(ctx.workspace, ctx.spec.prefix ?? '');
    ctx._repoRoot = root;
    ctx._repo = await loadCiRepository(root);
    if (!ctx._repo) {
      throw new Error(
        `No CI repository under ${relative(ctx.workspace, root)}. Store it with the site stopped: dotnet run --no-build --no-launch-profile --kxp-ci-store`,
      );
    }
  }
  return ctx._repo;
}

/** The channel folder that holds a channel's page items. */
function scopeOf(repo, channelCodeName) {
  return repo.channelScopes.includes(channelCodeName)
    ? channelCodeName
    : (repo.channelScopes.find((scope) => scope.toLowerCase() === String(channelCodeName).toLowerCase()) ?? channelCodeName);
}

/**
 * The web page item a channel serves at `/`. The Management API refuses an empty URL slug, so the root is never a URL
 * path row; it is the channel's WebsiteChannelHomePage tree path, and the item there answers `/` under its own slug.
 */
function homePageItemOf(repo, scope, channelCodeName) {
  const channel = repo.websiteChannels.find((entry) =>
    String(entry.channel).toLowerCase() === String(channelCodeName).toLowerCase() || String(entry.scope).toLowerCase() === String(scope).toLowerCase());
  const homePath = String(channel?.homePage ?? '').trim().toLowerCase();
  if (homePath === '') return null;
  const item = repo.pageItems(scope).find((candidate) => String(candidate.treePath ?? '').toLowerCase() === homePath);
  return item?.name ?? null;
}

/** `languages[].culture` -> Xperience content-language code name, as the repository spells it. */
function languageIndex(repo) {
  const byCulture = new Map();
  for (const language of repo.languages) {
    if (language.culture) byCulture.set(language.culture, language.name);
  }
  return byCulture;
}

function report(ctx, checkId, sentence, evidence, { severity = null, reproduce = null } = {}) {
  return finding({
    requirement: requirementFor(ctx.spec, GATE, checkId, sentence),
    severity: severity ?? severityFor(ctx.spec, GATE, checkId),
    evidence,
    reproduce: reproduce ?? `node gates/ci-repo.mjs --only ${checkId} --spec <spec> --workspace <workspace>`,
  });
}

const checks = [
  {
    id: 'channels',
    requirement: 'The website channels are exactly the ones the spec declares',
    async run(ctx) {
      const repo = await repository(ctx);
      const declared = (ctx.spec.channels ?? []).map((channel) => channel.codeName);
      const found = repo.channels.filter((channel) => channel.type === 'Website').map((channel) => channel.codeName);
      const missing = declared.filter((code) => !found.includes(code));
      const extra = found.filter((code) => !declared.includes(code));
      const problems = [];
      if (missing.length > 0) problems.push(`missing: ${missing.join(', ')}`);
      if (extra.length > 0) problems.push(`not in the spec: ${extra.join(', ')}`);
      if (problems.length === 0) return [];
      return [
        report(ctx, 'channels', 'The website channels are exactly the ones the spec declares', `Declared: ${declared.join(', ') || '(none)'}. Found: ${found.join(', ') || '(none)'}. ${problems.join('; ')}.`),
      ];
    },
  },
  {
    id: 'languages',
    requirement: 'Every declared language exists, with the right culture, one default and a fallback',
    async run(ctx) {
      const repo = await repository(ctx);
      const declared = ctx.spec.languages ?? [];
      const found = repo.languages;
      const problems = [];
      for (const language of declared) {
        const match = found.find((candidate) => candidate.culture === language.culture);
        if (!match) {
          problems.push(`${language.culture}: no content language with that culture`);
          continue;
        }
        if (language.isPrimary && !match.isDefault) problems.push(`${language.culture}: declared primary but ContentLanguageIsDefault is False`);
        if (!language.isPrimary && match.isDefault) problems.push(`${language.culture}: not declared primary but ContentLanguageIsDefault is True`);
        if (!language.isPrimary && !match.fallback) problems.push(`${language.culture}: no fallback language configured`);
      }
      const defaults = found.filter((language) => language.isDefault);
      if (defaults.length !== 1) problems.push(`${defaults.length} languages are marked default (${defaults.map((l) => l.culture).join(', ') || 'none'})`);
      if (problems.length === 0) return [];
      return [report(ctx, 'languages', 'Every declared language exists, with the right culture, one default and a fallback', shorten(problems))];
    },
  },
  {
    id: 'pageItemCount',
    requirement: 'Each channel holds exactly the number of page items the spec expects',
    async run(ctx) {
      const repo = await repository(ctx);
      const expected = ctx.spec.expected?.pageItemsPerChannel ?? {};
      const problems = [];
      for (const [channel, count] of Object.entries(expected)) {
        const scope = scopeOf(repo, channel);
        const actual = repo.pageItems(scope).length;
        if (actual !== count) problems.push(`${channel}: expected ${count} page items, found ${actual}`);
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'pageItemCount', 'Each channel holds exactly the number of page items the spec expects', shorten(problems))];
    },
  },
  {
    id: 'tree',
    requirement: 'Every page has its parent, and siblings have distinct explicit orders',
    async run(ctx) {
      const repo = await repository(ctx);
      const problems = [];
      for (const channel of ctx.spec.channels ?? []) {
        const scope = scopeOf(repo, channel.codeName);
        const items = repo.pageItems(scope);
        const byContentItem = new Map(items.map((item) => [item.contentItem, item]));
        const siblings = new Map();
        for (const item of items) {
          if (item.parent && !byContentItem.has(item.parent)) {
            problems.push(`${channel.codeName} ${item.treePath}: parent '${item.parent}' is not a page item of this channel (${item.rel})`);
          }
          if (!Number.isFinite(item.order)) {
            problems.push(`${channel.codeName} ${item.treePath}: WebPageItemOrder is not a number (${item.rel})`);
          }
          const key = item.parent ?? '#root';
          const group = siblings.get(key) ?? [];
          group.push(item);
          siblings.set(key, group);
        }
        for (const [parent, group] of siblings) {
          const orders = group.map((item) => item.order);
          const duplicated = orders.filter((order, index) => orders.indexOf(order) !== index);
          if (duplicated.length > 0) {
            const names = group
              .filter((item) => duplicated.includes(item.order))
              .map((item) => `${item.treePath}@${item.order}`)
              .join(', ');
            problems.push(
              `${channel.codeName} under ${parent}: sibling order ${[...new Set(duplicated)].join(', ')} is used more than once (${names}). A page created through the API lands first among its siblings and has to be moved.`,
            );
          }
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'tree', 'Every page has its parent, and siblings have distinct explicit orders', shorten(problems))];
    },
  },
  {
    id: 'urlPaths',
    requirement: 'Every route is served at the path the spec gives, and no URL path is used twice',
    async run(ctx) {
      const repo = await repository(ctx);
      const cultures = languageIndex(repo);
      const problems = [];
      for (const channel of ctx.spec.channels ?? []) {
        const scope = scopeOf(repo, channel.codeName);
        const live = repo.urlPaths(scope).filter((row) => row.isCanonical && row.isLatest && !row.isDraft);
        const seen = new Map();
        for (const row of live) {
          const key = `${row.language}|${row.path}`;
          if (seen.has(key)) {
            problems.push(`${channel.codeName}: URL path '/${row.path}' is used twice in language '${row.language}' (${seen.get(key)} and ${row.rel})`);
          } else {
            seen.set(key, row.rel);
          }
        }
        const expectedRoutes = (ctx.spec.routes ?? []).filter((route) => route.channel === channel.codeName);
        for (const route of expectedRoutes) {
          for (const [culture, variant] of Object.entries(route.variants ?? {})) {
            const languageName = cultures.get(culture) ?? culture.split('-')[0];
            const wanted = String(variant.path ?? '').replace(/^\/+/, '');
            // A language root (`/` or `/en`) is served by the channel home page under its own slug: Xperience stores
            // `en/home`, refuses an empty or language-named slug, and documents the language root as the canonical URL.
            const isLanguageRoot = wanted === '' || wanted.toLowerCase() === String(languageName).toLowerCase();
            const homeItem = isLanguageRoot ? homePageItemOf(repo, scope, channel.codeName) : null;
            const match = live.find((row) => row.language === languageName
              && (row.path === wanted || (homeItem !== null && String(row.webPageItem ?? '').toLowerCase() === homeItem.toLowerCase())));
            if (!match) {
              problems.push(`${channel.codeName} ${culture}: no canonical URL path '${variant.path}' for route '${route.routeKey}'`);
            }
          }
        }
        // The contract keys the count `Channel:culture`; a bare channel key, from older specs, applies to every language.
        const expectedCounts = ctx.spec.expected?.routesPerChannelLanguage ?? {};
        for (const culture of channel.languages ?? []) {
          const expectedCount = expectedCounts[`${channel.codeName}:${culture}`] ?? expectedCounts[channel.codeName];
          if (Number.isFinite(expectedCount)) {
            const languageName = cultures.get(culture) ?? culture.split('-')[0];
            const actual = live.filter((row) => row.language === languageName).length;
            if (actual !== expectedCount) {
              problems.push(`${channel.codeName} ${culture}: expected ${expectedCount} URL paths, found ${actual}`);
            }
          }
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'urlPaths', 'Every route is served at the path the spec gives, and no URL path is used twice', shorten(problems))];
    },
  },
  {
    id: 'published',
    requirement: 'Every page variant the spec declares is published',
    async run(ctx) {
      const repo = await repository(ctx);
      const cultures = languageIndex(repo);
      const problems = [];
      for (const channel of ctx.spec.channels ?? []) {
        const scope = scopeOf(repo, channel.codeName);
        const items = repo.pageItems(scope);
        const metadata = repo.languageMetadata(scope);
        for (const culture of channel.languages ?? []) {
          const languageName = cultures.get(culture) ?? culture.split('-')[0];
          for (const item of items) {
            const row = metadata.find((entry) => entry.contentItem === item.contentItem && entry.language === languageName);
            if (!row) {
              problems.push(`${channel.codeName} ${culture}: ${item.treePath} has no language metadata — the variant does not exist and the page serves fallback content with a 200`);
            } else if (row.latestVersionStatus !== VERSION_STATUS_PUBLISHED) {
              problems.push(`${channel.codeName} ${culture}: ${item.treePath} is not published (LatestVersionStatus ${row.latestVersionStatus})`);
            }
          }
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'published', 'Every page variant the spec declares is published', shorten(problems))];
    },
  },
  {
    id: 'routeKeys',
    requirement: 'SEORouteKey is populated on every routable page, unique per channel and identical across channels',
    async run(ctx) {
      const repo = await repository(ctx);
      const byChannel = new Map();
      const problems = [];
      for (const channel of ctx.spec.channels ?? []) {
        const scope = scopeOf(repo, channel.codeName);
        const pageContentItems = new Set(repo.pageItems(scope).map((item) => item.contentItem));
        const pathOf = new Map(repo.pageItems(scope).map((item) => [item.contentItem, item.treePath]));
        const keys = new Map();
        for (const row of repo.commonData(scope)) {
          if (!pageContentItems.has(row.contentItem)) continue;
          if (!row.isLatest) continue;
          const key = (row.routeKey ?? '').trim();
          if (key.length === 0) {
            problems.push(`${channel.codeName}: SEORouteKey is empty on ${pathOf.get(row.contentItem) ?? row.contentItem} (${row.language}) — ${row.rel}`);
            continue;
          }
          const existing = keys.get(key);
          if (existing && existing.contentItem !== row.contentItem) {
            problems.push(`${channel.codeName}: SEORouteKey '${key}' is used by two different pages (${pathOf.get(existing.contentItem)} and ${pathOf.get(row.contentItem)})`);
          } else {
            keys.set(key, row);
          }
        }
        byChannel.set(channel.codeName, keys);
      }
      // A route served by more than one channel must carry the same key in each.
      for (const route of ctx.spec.routes ?? []) {
        const owners = [...byChannel.entries()].filter(([, keys]) => keys.has(route.routeKey));
        if (owners.length > 0 && owners.length < byChannel.size) {
          const missing = [...byChannel.keys()].filter((channel) => !owners.some(([name]) => name === channel));
          const alsoExpected = (ctx.spec.routes ?? []).filter((other) => other.routeKey === route.routeKey).map((other) => other.channel);
          for (const channel of missing) {
            if (alsoExpected.includes(channel)) {
              problems.push(`${channel}: route '${route.routeKey}' is declared for this channel but no page carries that SEORouteKey`);
            }
          }
        }
      }
      if (problems.length === 0) return [];
      return [
        report(ctx, 'routeKeys', 'SEORouteKey is populated on every routable page, unique per channel and identical across channels', shorten(problems)),
      ];
    },
  },
  {
    id: 'contentTypes',
    requirement: 'Every content type and taxonomy the spec expects exists',
    async run(ctx) {
      const repo = await repository(ctx);
      const types = new Set(repo.contentTypes.map((type) => type.codeName));
      const taxonomies = new Set(repo.taxonomies.map((taxonomy) => taxonomy.codeName));
      const problems = [];
      for (const codeName of ctx.spec.expected?.contentTypeCodeNames ?? []) {
        if (!types.has(codeName)) problems.push(`content type '${codeName}' does not exist in the repository`);
      }
      for (const codeName of ctx.spec.expected?.taxonomyCodeNames ?? []) {
        if (!taxonomies.has(codeName)) problems.push(`taxonomy '${codeName}' does not exist in the repository`);
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'contentTypes', 'Every content type and taxonomy the spec expects exists', shorten(problems))];
    },
  },
  {
    id: 'languageFlags',
    requirement: 'Every content language has a flag icon',
    async run(ctx) {
      // Without a flag the admin's language dropdowns show the first two letters of the name, which reads as a
      // broken image. Cosmetic, so minor unless the spec says otherwise.
      const repo = await repository(ctx);
      const missing = repo.languages.filter((language) => !String(language.flagIcon ?? '').trim()).map((language) => language.culture ?? language.name);
      if (missing.length === 0) return [];
      return [
        report(ctx, 'languageFlags', 'Every content language has a flag icon', `No ContentLanguageFlagIconName on: ${missing.join(', ')}. Set it (e.g. xp-flag-united-kingdom) through the Management API's language update.`,
          { severity: severityFor(ctx.spec, GATE, 'languageFlags', 'minor') }),
      ];
    },
  },
  {
    id: 'homePageType',
    requirement: 'The home page has a page content type of its own, with the xp-home icon',
    async run(ctx) {
      // A home page type of its own gets its own tree icon, can carry its own workflow and its own set of templates.
      const repo = await repository(ctx);
      const typeOf = new Map(repo.contentItems().map((item) => [item.codeName, item.contentType]));
      const problems = [];
      for (const channel of ctx.spec.channels ?? []) {
        const scope = scopeOf(repo, channel.codeName);
        const home = homePageItemOf(repo, scope, channel.codeName);
        if (!home) continue;
        const items = repo.pageItems(scope);
        const homeItem = items.find((item) => item.name === home);
        const homeType = typeOf.get(homeItem?.contentItem) ?? null;
        if (!homeType) continue;
        const sharing = items.filter((item) => item !== homeItem && typeOf.get(item.contentItem) === homeType).map((item) => item.treePath);
        if (sharing.length > 0) problems.push(`${channel.codeName}: the home page's type ${homeType} is also used by ${sharing.slice(0, 5).join(', ')}${sharing.length > 5 ? ', ...' : ''}`);
        const icon = repo.contentTypes.find((type) => type.codeName === homeType)?.icon ?? '';
        if (icon !== 'xp-home') problems.push(`${channel.codeName}: ${homeType} has icon '${icon || '(none)'}', not xp-home`);
      }
      if (problems.length === 0) return [];
      return [
        report(ctx, 'homePageType', 'The home page has a page content type of its own, with the xp-home icon', shorten(problems),
          { severity: severityFor(ctx.spec, GATE, 'homePageType', 'minor') }),
      ];
    },
  },
  {
    id: 'templates',
    requirement: 'Every routable page has a page template, and every widget and section it uses is declared',
    async run(ctx) {
      const repo = await repository(ctx);
      const declaredWidgets = new Set((ctx.spec.pageBuilder?.widgets ?? []).map((widget) => widget.codeName));
      const declaredSections = new Set((ctx.spec.pageBuilder?.sections ?? []).map((section) => section.codeName));
      const containerKeys = new Set((ctx.spec.routes ?? []).filter((route) => route.container).map((route) => route.routeKey));
      const problems = [];
      for (const channel of ctx.spec.channels ?? []) {
        const scope = scopeOf(repo, channel.codeName);
        const pageContentItems = new Set(repo.pageItems(scope).map((item) => item.contentItem));
        const pathOf = new Map(repo.pageItems(scope).map((item) => [item.contentItem, item.treePath]));
        for (const row of repo.commonData(scope)) {
          if (!pageContentItems.has(row.contentItem) || !row.isLatest) continue;
          const where = `${channel.codeName} ${pathOf.get(row.contentItem) ?? row.contentItem} (${row.language})`;
          const template = parseBuilderJson(row.templateJson);
          if (!containerKeys.has((row.routeKey ?? '').trim()) && !template?.identifier) {
            problems.push(`${where}: no page template — a page created before its template exists cannot self-heal and renders a 500`);
          }
          const widgets = parseBuilderJson(row.widgetsJson);
          if (declaredWidgets.size > 0) {
            for (const { widget } of widgetsOf(widgets)) {
              if (widget.type && !declaredWidgets.has(widget.type)) problems.push(`${where}: widget '${widget.type}' is not declared in the spec`);
            }
          }
          if (declaredSections.size > 0) {
            for (const type of sectionTypesOf(widgets)) {
              if (!declaredSections.has(type)) problems.push(`${where}: section '${type}' is not declared in the spec`);
            }
          }
        }
      }
      if (problems.length === 0) return [];
      return [
        report(ctx, 'templates', 'Every routable page has a page template, and every widget and section it uses is declared', shorten(problems)),
      ];
    },
  },
  {
    id: 'contentItemFirst',
    requirement: 'No non-layout widget property holds page copy',
    async run(ctx) {
      const repo = await repository(ctx);
      const problems = [];
      for (const row of repo.commonData()) {
        if (!row.isLatest) continue;
        const configuration = parseBuilderJson(row.widgetsJson);
        if (!configuration) continue;
        for (const { widgetType, property, value } of widgetPropertyStrings(configuration)) {
          if (LAYOUT_PROPERTY.test(property)) continue;
          if (value.length <= MAX_WIDGET_LITERAL) continue;
          problems.push(
            `${row.scope} ${row.contentItem} (${row.language}): ${widgetType}.${property} holds ${value.length} characters of copy — "${value.slice(0, 60).replace(/\s+/g, ' ')}…"`,
          );
        }
      }
      if (problems.length === 0) return [];
      return [
        report(
          ctx,
          'contentItemFirst',
          'No non-layout widget property holds page copy',
          `A widget property holds a layout choice or a genuinely one-off phrase. Anything longer belongs in a content item referenced through a selector.\n${shorten(problems)}`,
        ),
      ];
    },
  },
  {
    id: 'hardCodedUrls',
    requirement: 'No widget property or field holds a hand-typed internal URL',
    async run(ctx) {
      const repo = await repository(ctx);
      const origins = (ctx.spec.channels ?? []).map((channel) => channel.origin).filter(Boolean);
      const problems = [];
      const suspicious = (value) =>
        /href\s*=\s*["']~?\//i.test(value) ||
        /(^|\s)~\//.test(value) ||
        origins.some((origin) => value.includes(origin));
      for (const row of repo.commonData()) {
        if (!row.isLatest) continue;
        const configuration = parseBuilderJson(row.widgetsJson);
        if (!configuration) continue;
        for (const { widgetType, property, value } of widgetPropertyStrings(configuration)) {
          if (suspicious(value)) {
            problems.push(`${row.scope} ${row.contentItem} (${row.language}): ${widgetType}.${property} — "${value.slice(0, 80).replace(/\s+/g, ' ')}"`);
          }
        }
      }
      for (const data of repo.typeData()) {
        for (const [field, value] of Object.entries(data.fields)) {
          if (typeof value !== 'string') continue;
          // Rich text carries the platform's own `~/` page links, resolved at render time; the hand-typed forms
          // there are a root-relative href and the channel's absolute origin. A plain field never holds a `~/`.
          const isRichText = /<(p|a|h[1-6]|ul|ol|li|div|span|blockquote)\b/i.test(value);
          const flagged = isRichText
            ? (/href\s*=\s*["']\//i.test(value) || origins.some((origin) => value.includes(origin)))
            : (/(^|\s|")~\//.test(value) || origins.some((origin) => value.includes(origin)));
          if (flagged) {
            problems.push(`${data.scope} ${data.contentItem ?? data.rel}: ${data.typeName}.${field} — "${value.slice(0, 80).replace(/\s+/g, ' ')}"`);
          }
        }
      }
      if (problems.length === 0) return [];
      return [
        report(
          ctx,
          'hardCodedUrls',
          'No widget property or field holds a hand-typed internal URL',
          `Internal links are page-selector or URL-selector references. A hand-typed slug breaks silently when a page moves, and a tilde path reaches the browser verbatim.\n${shorten(problems)}`,
        ),
      ];
    },
  },
  {
    id: 'reuse',
    requirement: 'The second channel reuses the first channel\'s content items rather than copying them',
    async run(ctx) {
      const plan = ctx.spec.secondChannel?.reuse;
      const channels = ctx.spec.channels ?? [];
      if (!plan || channels.length < 2) return [];
      const repo = await repository(ctx);
      const [first, second] = channels;
      const firstScope = scopeOf(repo, first.codeName);
      const secondScope = scopeOf(repo, second.codeName);

      const referencesIn = (scope) => {
        const pages = new Map();
        const pageContentItems = new Set(repo.pageItems(scope).map((item) => item.contentItem));
        const pathOf = new Map(repo.pageItems(scope).map((item) => [item.contentItem, item.treePath]));
        for (const row of repo.commonData(scope)) {
          if (!pageContentItems.has(row.contentItem) || !row.isLatest) continue;
          const identifiers = referencedIdentifiers(parseBuilderJson(row.widgetsJson));
          for (const data of repo.typeData(scope)) {
            if (data.commonDataGuid !== row.guid) continue;
            for (const value of Object.values(data.fields)) {
              for (const match of String(value).matchAll(/"(?:Identifier|identifier|WebPageGuid|webPageGuid)"\s*:\s*"([0-9a-fA-F-]{36})"/g)) {
                identifiers.add(match[1].toLowerCase());
              }
            }
          }
          const existing = pages.get(row.contentItem) ?? { path: pathOf.get(row.contentItem), identifiers: new Set() };
          for (const identifier of identifiers) existing.identifiers.add(identifier);
          pages.set(row.contentItem, existing);
        }
        return pages;
      };

      const firstPages = referencesIn(firstScope);
      const secondPages = referencesIn(secondScope);
      const firstIdentifiers = new Set([...firstPages.values()].flatMap((page) => [...page.identifiers]));

      const findings = [];
      const total = secondPages.size;
      const shared = [...secondPages.values()].filter((page) => [...page.identifiers].some((id) => firstIdentifiers.has(id)));
      const ratio = total === 0 ? 0 : shared.length / total;
      // A detected property is its own site: it shares types, templates and widgets, not copy (eventsite Europe
      // reused the US site's cards to reach a ratio and showed the wrong text).
      const minimum = ctx.spec.secondChannel?.kind === 'detected' ? 0 : Number(plan.minSharedRatio ?? 0.4);
      if (total > 0 && ratio < minimum) {
        findings.push(
          report(
            ctx,
            'reuse',
            `At least ${minimum} of the second channel's pages reference a content item the first channel also references`,
            `sharedRatio = ${shared.length}/${total} = ${ratio.toFixed(2)}, below the required ${minimum}. Pages that reference nothing shared: ${[...secondPages.values()]
              .filter((page) => ![...page.identifiers].some((id) => firstIdentifiers.has(id)))
              .map((page) => page.path)
              .slice(0, 10)
              .join(', ')}`,
          ),
        );
      }

      // Faked reuse: same type, different code name, nearly the same text.
      const byType = new Map();
      for (const data of repo.typeData()) {
        const key = data.typeName;
        const list = byType.get(key) ?? [];
        list.push({ key: data.contentItem ?? data.rel, rel: data.rel, scope: data.scope, text: itemText(data.fields) });
        byType.set(key, list);
      }
      const duplicates = [];
      // A later stage is graded on the items it added: stage 02's own near-duplicates (eventsite's FAQ and logo sets
      // repeat the live site's copy) passed when it went green, and a fix pass "repairing" them would delete real content.
      const added = addedSinceLastGreen(ctx.workspace, ctx._repoRoot);
      for (const [typeName, items] of byType) {
        for (const pair of pairsTouching(nearDuplicates(items), added)) {
          duplicates.push(`${typeName}: '${pair.a.key}' (${pair.a.scope}) and '${pair.b.key}' (${pair.b.scope}) are ${(pair.score * 100).toFixed(0)}% the same text`);
        }
      }
      if (duplicates.length > 0) {
        findings.push(
          report(
            ctx,
            'reuse',
            'Reuse means referencing the same content item, not copying it',
            `Two items of the same type with different code names and nearly identical text are a copy.\n${shorten(duplicates)}`,
          ),
        );
      }
      return findings;
    },
  },
];

/**
 * CI repository files (relative to its root, `/`-separated) added since the newest `stage-NN-green` tag, staged,
 * committed or untracked. Undefined when the workspace has no such tag or no git, so a first stage grades everything.
 */
export function addedSinceLastGreen(workspace, repoRoot) {
  const git = (...args) => execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .split(/\r?\n/).filter(Boolean);
  try {
    const [newest] = git('tag', '--list', 'stage-*-green', '--sort=-creatordate');
    if (newest === undefined) return undefined;
    const relRoot = path.relative(workspace, repoRoot).split(path.sep).join('/');
    const files = [
      ...git('diff', '--name-only', '--diff-filter=A', newest, '--', relRoot),
      ...git('ls-files', '--others', '--exclude-standard', '--', relRoot),
    ];
    return new Set(files.map((file) => path.posix.relative(relRoot, file)));
  } catch {
    return undefined;
  }
}

/** The near-duplicate pairs with at least one item in `added`; every pair when `added` is undefined. */
export function pairsTouching(pairs, added) {
  if (added === undefined) return pairs;
  const isAdded = (item) => added.has(String(item.rel).split(path.sep).join('/'));
  return pairs.filter((pair) => isAdded(pair.a) || isAdded(pair.b));
}

export { checks, GATE };

if (isMain(import.meta.url)) {
  await main({ gate: GATE, checks });
}
