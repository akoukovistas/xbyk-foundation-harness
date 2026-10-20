# The map — coordinates are an input, the library is vendored, the list works without it

Reference for stage 05, work package `map`. The harness copies this file to
`<workspace>/.harness/reference/05-integrations/map-pattern.md`.

Provenance: the DevEx benchmark's `05-third_party_integrations` design and its
`content_model/integrations.md`, the benchmark's own final project
(`07-forms_[manual]/CLAUDE.md:28`, which vendors its front-end libraries), and the OpenStreetMap
Nominatim usage policy and tile usage policy.

## The builder never geocodes

Not at build time, not at request time, not to fill one gap. The Nominatim policy forbids autocomplete
and systematic querying, caps use at one request per second, requires an identifying user agent and
requires client-side caching — none of which an autonomous build session can honour responsibly, and all
of which would make the site depend on a third-party lookup it does not control.

Coordinates are therefore a **stage input**: `build_resources/locations.json`, produced by ingest, one
object per location with `name`, `address`, `lat`, `lng`, `source` and `confidence`. Ingest resolved them
in this order, and the `source` field records which rung answered:

1. `json-ld` — a `Place`, `LocalBusiness` or `Organization` with a `geo` property on the source page;
2. `embedded-map` — parameters lifted from an embedded map (`maps.google.com/@lat,lng`, `?q=lat,lng`,
   `maps.apple.com/?ll=`, an inline `setView([lat, lng], z)`);
3. `meta` / `data-attr` — `<meta name="geo.position">`, microformats, `data-lat` / `data-lng`;
4. `nominatim` — an ingest-time lookup, opt-out, capped at 25 addresses, one per second, cached, with
   `retrievedAt` recorded;
5. `footer` — the headquarters address from the site footer;
6. `none` — `lat` and `lng` are `null`.

`null` stays `null`. A record without coordinates appears in the list, is marked as not mapped, and the
map centres on the configured default. No coordinates at all: the map is replaced by the list and one
sentence saying the source site published none. That is a documented empty state and a **minor** finding,
not a failure — inventing a coordinate is the failure.

The `locations.page.spec.ts` spec asserts this from the outside: `page.route` intercepts every request
and none may go to a geocoding host.

## The library is vendored

Under `<Prefix>.Web/wwwroot/lib/<library>/`, committed, with a `README.md` recording version, source URL
and licence. Not a CDN: the `static` gate rejects `<script src="http…">` anywhere in the project.

This is the benchmark's own final position — `07-forms_[manual]/CLAUDE.md` describes
`AMC.Web/wwwroot/lib/` as "vendored third-party front-end libraries, committed rather than fetched from a
CDN. Each has a README recording version, source and licence". The benchmark's stage-05 *design mockup*
loads Leaflet 1.9.4 from unpkg; that is a mockup shortcut and not the pattern to copy.

## Configuration is not content

| Lives in `appsettings.json` | Lives in widget properties | Lives in content items |
|---|---|---|
| Tile URL template, tile subdomains, maximum zoom, default centre, attribution string | Initial centre, initial zoom, any filter, page size | The location records themselves |

There is no map-settings content type. An editor changes which locations exist and what they say; a
developer changes where the tiles come from.

**Attribution is always rendered.** It is a condition of the tile service, not a widget property and not
a toggle. Do not set a restrictive `Referrer-Policy`: the tile provider may reject requests that carry no
referrer.

## The page works without JavaScript

The list of locations is rendered server-side, complete, in a stable order, with each record's address
and contact details. The map is an enhancement over that list, and a `noscript` message says the list
below is complete. The markers are built from **escaped, server-serialised data** — never from
editor-authored HTML, and never by string-concatenating a record's fields into a script block.

Selecting a record in the list recentres the map and opens that record's popup. Both the list and the
markers consume the same result set, so a record can never be in one and not the other; the e2e spec
asserts exactly that by comparing the marker count with the record count.

## What the gates check

- `static` — no CDN `<script src="http…">`; the vendored directory exists with its README.
- `smoke` — the locations route answers 200 in every channel and language.
- `e2e` — `locations.page.spec.ts`: complete list with JavaScript disabled, marker count equals record
  count, attribution present, no geocoder request.
- `search` and `judge` do not grade the map. The runtime judge does: it looks at whether the markers are
  actually drawn and whether the list is readable.
