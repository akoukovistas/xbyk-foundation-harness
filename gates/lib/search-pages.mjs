// Where a stage's search page is served: the route with archetype "search", else `/search` on every channel.
// Stage 05's work packages build `/search` in every channel and language as the prompt asks; a spec whose route
// table has no search route (associationsite, councilsite) made the smoke and search gates fail a working search page.
import { joinUrl } from './http.mjs';

/** Every (channel, culture, url) the search page is served at, and whether it came from the route table. */
export function searchPages(spec) {
  const pages = [];
  for (const route of spec.routes ?? []) {
    if (route.archetype !== 'search') continue;
    const channel = (spec.channels ?? []).find((candidate) => candidate.codeName === route.channel);
    if (!channel?.origin) continue;
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      pages.push({ channel, culture, url: joinUrl(channel.origin, variant.path), declared: true });
    }
  }
  if (pages.length > 0) return pages;
  const primary = spec.primaryLanguage;
  for (const channel of spec.channels ?? []) {
    if (!channel.origin) continue;
    const cultures = channel.languages?.length > 0 ? channel.languages : [channel.primaryLanguage ?? primary];
    for (const culture of cultures) {
      const prefix = culture === (channel.primaryLanguage ?? primary) ? '' : `/${String(culture).split('-')[0]}`;
      pages.push({ channel, culture, url: joinUrl(channel.origin, `${prefix}/search`), declared: false });
    }
  }
  return pages;
}
