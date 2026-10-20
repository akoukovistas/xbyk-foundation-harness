// Test helpers: copy the checked-in fixture workspace into a temp directory and mutate it, so each test
// starts from the same known-good state and breaks exactly one thing.

import { cp, mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
export const GATES = fileURLToPath(new URL('../../', import.meta.url));

// Gate JSON goes to stdout by contract; the tests do not need it in their own output.
process.env.XBYK_GATE_QUIET = '1';

const temporary = [];

/** A temp copy of the fixture workspace. Removed when the process exits. */
export async function workspace() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'xbyk-gate-'));
  temporary.push(dir);
  await cp(path.join(FIXTURES, 'workspace'), dir, { recursive: true });
  return dir;
}

/** The fixture spec, parsed. Mutate the object and pass it to `writeSpec`. */
export async function spec() {
  return JSON.parse(await readFile(path.join(FIXTURES, 'stage-spec.resolved.json'), 'utf8'));
}

/** Write a spec object to a temp file and return its path. */
export async function writeSpec(value, dir = null) {
  const target = dir ?? (await mkdtemp(path.join(os.tmpdir(), 'xbyk-spec-')));
  if (!dir) temporary.push(target);
  const file = path.join(target, 'stage-spec.resolved.json');
  await writeFile(file, JSON.stringify(value, null, 2), 'utf8');
  return file;
}

/** Standard argv for a gate run against a workspace and a spec. */
export function argv(specPath, workspaceDir, extra = []) {
  return ['--spec', specPath, '--workspace', workspaceDir, ...extra];
}

export function ci(workspaceDir, ...segments) {
  return path.join(workspaceDir, 'Acme.Web', 'App_Data', 'CIRepository', ...segments);
}

export async function readText(file) {
  return readFile(file, 'utf8');
}

export async function writeText(file, body) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, body, 'utf8');
}

/** Read a file, apply a string transformation, write it back. */
export async function edit(file, mutate) {
  const before = await readFile(file, 'utf8');
  const after = mutate(before);
  await writeFile(file, after, 'utf8');
  return after;
}

/** The single file under a directory (the fixture writes one per folder). */
export async function onlyFile(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const file = entries.find((entry) => entry.isFile());
  if (!file) throw new Error(`no file under ${dir}`);
  return path.join(dir, file.name);
}

/** The blocker findings of a gate result, as requirement strings. */
export function blockers(result) {
  return result.findings.filter((item) => item.severity === 'blocker');
}

export function evidenceOf(result) {
  return result.findings.map((item) => item.evidence).join('\n');
}

/**
 * Add a second website channel to the fixture, and extend the spec to match.
 *
 * `mode: 'shared'` composes the second channel's pages from the *same* reusable content items the first
 * channel uses — real reuse. `mode: 'copied'` creates near-identical duplicates under new code names,
 * which is the faked reuse the gate exists to catch.
 */
export async function addSecondChannel(workspaceDir, specValue, { mode = 'shared' } = {}) {
  const HERO = '00000bba-0000-4000-8000-000000000bba';
  const ARTICLE = '00000bb9-0000-4000-8000-000000000bb9';
  const CHANNEL = { code: 'AcmeDe', display: 'Acme Germany', guid: 'aaaa0001-0000-4000-8000-0000aaaa0001', website: 'aaaa0002-0000-4000-8000-0000aaaa0002' };
  const DE_LANGUAGE = '000003eb-0000-4000-8000-0000000003eb';

  const pages = [
    { key: 'home', item: 'DeHome-f1', order: 1, parent: null, treePath: '/Home', path: '', title: 'Acme Deutschland' },
    { key: 'about', item: 'DeAbout-f2', order: 2, parent: 'DeHome-f1', treePath: '/Home/About', path: 'ueber-uns', title: 'Über uns' },
  ];

  const write = async (rel, body) => writeText(ci(workspaceDir, rel), `<?xml version="1.0" encoding="utf-8"?>\n${body.trim()}\n`);

  await write('@global/cms.channel/acmede.xml', `
<cms.channel>
  <ChannelDisplayName>${CHANNEL.display}</ChannelDisplayName>
  <ChannelGUID>${CHANNEL.guid}</ChannelGUID>
  <ChannelName>${CHANNEL.code}</ChannelName>
  <ChannelType>Website</ChannelType>
</cms.channel>`);

  await write(`${CHANNEL.code}/cms.websitechannel/acmede/${CHANNEL.website}.xml`, `
<cms.websitechannel>
  <WebsiteChannelChannelID>
    <CodeName>${CHANNEL.code}</CodeName>
    <GUID>${CHANNEL.guid}</GUID>
    <ObjectType>cms.channel</ObjectType>
  </WebsiteChannelChannelID>
  <WebsiteChannelDomain>localhost:5100</WebsiteChannelDomain>
  <WebsiteChannelGUID>${CHANNEL.website}</WebsiteChannelGUID>
  <WebsiteChannelHomePage>/Home</WebsiteChannelHomePage>
  <WebsiteChannelPrimaryContentLanguageID>
    <CodeName>de</CodeName>
    <GUID>${DE_LANGUAGE}</GUID>
    <ObjectType>cms.contentlanguage</ObjectType>
  </WebsiteChannelPrimaryContentLanguageID>
</cms.websitechannel>`);

  let n = 0;
  const localGuid = () => `bbbb${String(++n).padStart(4, '0')}-0000-4000-8000-0000bbbb${String(n).padStart(4, '0')}`;
  const itemGuids = new Map(pages.map((page) => [page.item, localGuid()]));

  const referencedItem = mode === 'shared' ? HERO : 'cccc0001-0000-4000-8000-0000cccc0001';

  for (const page of pages) {
    const itemGuid = itemGuids.get(page.item);
    const slug = page.item.toLowerCase();
    const commonGuid = localGuid();

    await write(`${CHANNEL.code}/cms.webpageitem/${slug}.xml`, `
<cms.webpageitem>
  <WebPageItemContentItemID>
    <CodeName>${page.item}</CodeName>
    <GUID>${itemGuid}</GUID>
    <ObjectType>cms.contentitem</ObjectType>
  </WebPageItemContentItemID>
  <WebPageItemGUID>${localGuid()}</WebPageItemGUID>
  <WebPageItemName>${page.item}</WebPageItemName>
  <WebPageItemOrder>${page.order}</WebPageItemOrder>${page.parent ? `
  <WebPageItemParentID>
    <CodeName>${page.parent}</CodeName>
    <GUID>${itemGuids.get(page.parent)}</GUID>
    <ObjectType>cms.webpageitem</ObjectType>
  </WebPageItemParentID>` : ''}
  <WebPageItemTreePath>${page.treePath}</WebPageItemTreePath>
  <WebPageItemWebsiteChannelID>
    <GUID>${CHANNEL.website}</GUID>
    <ObjectType>cms.websitechannel</ObjectType>
    <Parent>
      <CodeName>${CHANNEL.code}</CodeName>
      <GUID>${CHANNEL.guid}</GUID>
      <ObjectType>cms.channel</ObjectType>
    </Parent>
  </WebPageItemWebsiteChannelID>
</cms.webpageitem>`);

    await write(`${CHANNEL.code}/cms.contentitem/${slug}.xml`, `
<cms.contentitem>
  <ContentItemChannelID>
    <CodeName>${CHANNEL.code}</CodeName>
    <GUID>${CHANNEL.guid}</GUID>
    <ObjectType>cms.channel</ObjectType>
  </ContentItemChannelID>
  <ContentItemContentTypeID>
    <CodeName>Acme.StandardContentPage</CodeName>
    <GUID>${localGuid()}</GUID>
    <ObjectType>cms.contenttype</ObjectType>
  </ContentItemContentTypeID>
  <ContentItemGUID>${itemGuid}</ContentItemGUID>
  <ContentItemIsReusable>False</ContentItemIsReusable>
  <ContentItemName>${page.item}</ContentItemName>
</cms.contentitem>`);

    await write(`${CHANNEL.code}/cms.webpageurlpath/${slug}/${slug}_de.xml`, `
<cms.webpageurlpath>
  <WebPageUrlPath>${page.path}</WebPageUrlPath>
  <WebPageUrlPathContentLanguageID>
    <CodeName>de</CodeName>
    <GUID>${DE_LANGUAGE}</GUID>
    <ObjectType>cms.contentlanguage</ObjectType>
  </WebPageUrlPathContentLanguageID>
  <WebPageUrlPathGUID>${localGuid()}</WebPageUrlPathGUID>
  <WebPageUrlPathIsCanonical>True</WebPageUrlPathIsCanonical>
  <WebPageUrlPathIsDraft>False</WebPageUrlPathIsDraft>
  <WebPageUrlPathIsLatest>True</WebPageUrlPathIsLatest>
  <WebPageUrlPathWebPageItemID>
    <CodeName>${page.item}</CodeName>
    <GUID>${itemGuid}</GUID>
    <ObjectType>cms.webpageitem</ObjectType>
  </WebPageUrlPathWebPageItemID>
  <WebPageUrlPathWebsiteChannelID>
    <GUID>${CHANNEL.website}</GUID>
    <ObjectType>cms.websitechannel</ObjectType>
    <Parent>
      <CodeName>${CHANNEL.code}</CodeName>
      <GUID>${CHANNEL.guid}</GUID>
      <ObjectType>cms.channel</ObjectType>
    </Parent>
  </WebPageUrlPathWebsiteChannelID>
</cms.webpageurlpath>`);

    const widgets = JSON.stringify(
      {
        editableAreas: [
          {
            identifier: 'content',
            sections: [
              {
                identifier: localGuid(),
                type: 'Acme.Sections.Plain',
                properties: {},
                zones: [
                  {
                    identifier: localGuid(),
                    widgets: [
                      {
                        identifier: localGuid(),
                        type: 'Acme.Widgets.HeroBanner',
                        variants: [
                          {
                            identifier: localGuid(),
                            properties: { variant: 'split', selectedItem: [{ identifier: referencedItem }], eyebrow: page.title },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      null,
      2,
    );

    await write(`${CHANNEL.code}/cms.contentitemcommondata/${slug}/${commonGuid}_de.xml`, `
<cms.contentitemcommondata>
  <ContentItemCommonDataContentItemID>
    <CodeName>${page.item}</CodeName>
    <GUID>${itemGuid}</GUID>
    <ObjectType>cms.contentitem</ObjectType>
  </ContentItemCommonDataContentItemID>
  <ContentItemCommonDataContentLanguageID>
    <CodeName>de</CodeName>
    <GUID>${DE_LANGUAGE}</GUID>
    <ObjectType>cms.contentlanguage</ObjectType>
  </ContentItemCommonDataContentLanguageID>
  <ContentItemCommonDataGUID>${commonGuid}</ContentItemCommonDataGUID>
  <ContentItemCommonDataIsLatest>True</ContentItemCommonDataIsLatest>
  <ContentItemCommonDataVersionStatus>2</ContentItemCommonDataVersionStatus>
  <ContentItemCommonDataVisualBuilderTemplateConfiguration>
<![CDATA[
{ "identifier": "Acme.Templates.Inner", "properties": null, "fieldIdentifiers": null }
]]>
  </ContentItemCommonDataVisualBuilderTemplateConfiguration>
  <ContentItemCommonDataVisualBuilderWidgets>
<![CDATA[
${widgets}
]]>
  </ContentItemCommonDataVisualBuilderWidgets>
  <SEONoIndex>False</SEONoIndex>
  <SEORouteKey>
    <![CDATA[${page.key}]]>
  </SEORouteKey>
  <SEOTitle>${page.title}</SEOTitle>
</cms.contentitemcommondata>`);

    await write(`${CHANNEL.code}/cms.contentitemlanguagemetadata/${slug}_de.xml`, `
<cms.contentitemlanguagemetadata>
  <ContentItemLanguageMetadataContentItemID>
    <CodeName>${page.item}</CodeName>
    <GUID>${itemGuid}</GUID>
    <ObjectType>cms.contentitem</ObjectType>
  </ContentItemLanguageMetadataContentItemID>
  <ContentItemLanguageMetadataContentLanguageID>
    <CodeName>de</CodeName>
    <GUID>${DE_LANGUAGE}</GUID>
    <ObjectType>cms.contentlanguage</ObjectType>
  </ContentItemLanguageMetadataContentLanguageID>
  <ContentItemLanguageMetadataDisplayName>${page.title}</ContentItemLanguageMetadataDisplayName>
  <ContentItemLanguageMetadataGUID>${localGuid()}</ContentItemLanguageMetadataGUID>
  <ContentItemLanguageMetadataLatestVersionStatus>2</ContentItemLanguageMetadataLatestVersionStatus>
</cms.contentitemlanguagemetadata>`);
  }

  if (mode === 'copied') {
    // A copy of the hero banner under a new code name, with one word changed. This is what "reuse"
    // looks like when it was done by duplicating rather than referencing.
    const original = await readFile(await onlyFile(ci(workspaceDir, '@global', 'contentitemdata.acme.herobanner', 'herohomebanner_en')), 'utf8');
    const copied = original
      .replace('Engineered simply', 'Engineered simple')
      .replace(/<GUID>00000bba[^<]*<\/GUID>/g, '<GUID>cccc0001-0000-4000-8000-0000cccc0001</GUID>')
      .replace(/<CodeName>HeroHomeBanner<\/CodeName>/g, '<CodeName>HeroHomeBannerDe</CodeName>');
    await writeText(ci(workspaceDir, '@global', 'contentitemdata.acme.herobanner', 'herohomebannerde_en', 'copy.xml'), copied);
    await write('@global/cms.contentitem/herohomebannerde.xml', `
<cms.contentitem>
  <ContentItemContentTypeID>
    <CodeName>Acme.HeroBanner</CodeName>
    <GUID>${localGuid()}</GUID>
    <ObjectType>cms.contenttype</ObjectType>
  </ContentItemContentTypeID>
  <ContentItemGUID>cccc0001-0000-4000-8000-0000cccc0001</ContentItemGUID>
  <ContentItemIsReusable>True</ContentItemIsReusable>
  <ContentItemName>HeroHomeBannerDe</ContentItemName>
</cms.contentitem>`);
  }

  specValue.channels.push({
    codeName: CHANNEL.code,
    displayName: CHANNEL.display,
    portRole: 'secondary',
    origin: 'http://localhost:5100',
    primaryLanguage: 'de-DE',
    languages: ['de-DE'],
  });
  specValue.secondChannel = {
    kind: 'regional',
    codeName: CHANNEL.code,
    displayName: CHANNEL.display,
    region: 'Germany',
    reuse: {
      targetSharedRatio: 0.5,
      minSharedRatio: 0.4,
      pages: [
        { routeKey: 'home', source: 'shared', canonicalItems: ['HeroHomeBanner'] },
        { routeKey: 'about', source: 'shared', canonicalItems: ['HeroHomeBanner'] },
      ],
    },
  };
  specValue.expected.pageItemsPerChannel[CHANNEL.code] = 2;
  specValue.expected.routesPerChannelLanguage[CHANNEL.code] = 2;
  for (const page of pages) {
    specValue.routes.push({
      routeKey: page.key,
      archetype: page.key === 'home' ? 'home' : 'inner',
      channel: CHANNEL.code,
      pageType: 'Acme.StandardContentPage',
      template: 'Acme.Templates.Inner',
      parentRouteKey: page.parent ? 'home' : null,
      navOrder: page.order,
      inSitemap: true,
      container: false,
      variants: { 'de-DE': { path: `/${page.path}`.replace(/\/$/, '/'), title: page.title } },
    });
  }
  return specValue;
}

process.on('exit', () => {
  for (const dir of temporary) {
    try {
      rm(dir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
});
