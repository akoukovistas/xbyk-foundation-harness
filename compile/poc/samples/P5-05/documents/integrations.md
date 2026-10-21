# Integrations

Two integrations, both under the same rule: the data is evidence collected at ingest, and the builder
never invents more of it.

## Search — Lucene

### Index topology

One index per channel and language, because an analyzer is per index and the two languages stem
differently.

| Index | Channel | Language | Analyzer |
| --- | --- | --- | --- |
| `LumenWebEnUs` | `LumenWeb` | `en-US` | Standard |
| `LumenWebCsCz` | `LumenWeb` | `cs-CZ` | Standard with a Czech stop-word set |
| `LumenDeEnUs` | `LumenDE` | `en-US` | Standard |

Index definitions are **declared in code and provisioned on first run**, keyed by a `definitionHash`.
A changed definition recreates the index; it is never edited in place. After provisioning the
database is authoritative, which is why a renamed strategy detaches silently — so the names are
consts, never literals at the call site.

### Documents

Every published page item except `/search` itself, container nodes, and any page carrying
`SEOFieldsNoIndex`. Fields indexed: route key, URL, channel, language, content type, title, summary,
image reference, body, taxonomy terms, date.

### The `/search` page

One per channel and language. A type facet always; a topic facet on `LumenWeb`, because `LumenTopic`
exists there. Paging, snippets, a zero-result state and an error state, every label localized.

Seed terms that must return at least one hit: `barge`, `rotterdam`, `reefer`, `terminal`. A nonsense
query must reach the zero state, not an error page.

## Map — OpenStreetMap

### The records

Three terminals, from `locations.json`, which took them from the source site's own JSON-LD.

| Id | Name | Latitude | Longitude | Source |
| --- | --- | --- | --- | --- |
| `lumen-works-prague-terminal` | Prague terminal | 50.0705 | 14.4166 | `json-ld` |
| `lumen-works-rotterdam-terminal` | Rotterdam terminal | 51.8955 | 4.4102 | `json-ld` |
| `lumen-works-bratislava-terminal` | Bratislava terminal | 48.1395 | 17.1352 | `json-ld` |

Default centre 50.0, 11.0 at zoom 5, which frames all three.

### Rules

- **The builder never geocodes.** Coordinates come from `locations.json` or they are absent. A
  missing coordinate is a documented empty state — the record still lists, the map centres on the
  default — and that is a minor finding, never a blocker. A geocoding request observed during the
  e2e run is a failure.
- **Leaflet is vendored** into `wwwroot/lib/leaflet/` with a README naming its version and licence.
  No CDN script tag anywhere.
- **Attribution always renders.** The tile licence requires it; a map without it is a licence
  violation, not a cosmetic gap.
- **Tile URL, subdomains, maxZoom and default centre live in `appsettings`**, never in code.
- **No restrictive `Referrer-Policy`**: the tile server refuses requests that arrive without one.
- **`/locations` lists every record without JavaScript.** The map is an enhancement; the addresses
  and the telephone numbers are the content.
