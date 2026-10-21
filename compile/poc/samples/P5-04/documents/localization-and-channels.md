# Localization and channels

Two channels, two languages. This document supersedes the stage 03 version and carries its rules
forward unchanged.

| Channel | Code name | Port role | Languages | Purpose |
| --- | --- | --- | --- | --- |
| Lumen Works | `LumenWeb` | primary | `en-US`, `cs-CZ` | The corporate site |
| Lumen Works Germany | `LumenDE` | secondary | `en-US` | A regional market channel for the Rhine corridor |

## Why a regional channel rather than a detected property

The crawl found no second property. `SITE-MAP.json` records one off-origin link — a partner portal —
and no regional subdomain, no off-origin hreflang and no sub-brand host. The regional archetype is
therefore a deliberate choice with a stated reason, not a default nobody noticed.

## What varies per channel

| Concern | Varies? | Why |
| --- | --- | --- |
| Content types, schemas, taxonomies | **No** | A channel is a publishing surface, not a data model |
| Templates, sections, widgets | **No** | Identical registrations; only placements differ |
| Canonical items (services, terminals, articles) | **No** | This is what makes it reuse rather than a second site |
| Page tree and route keys | Partly | `LumenDE` has 9 of the 13 routes; shared routes keep their route key |
| Page Builder composition | **Yes** | The market home leads with the Rhine corridor rather than the fleet |
| Channel configuration, origin, primary language | **Yes** | |

## The reuse plan

| Route key | Source | Canonical items reused |
| --- | --- | --- |
| `home` | **new** | none — a market home page with its own composition |
| `about` | shared | — |
| `services` | shared | — |
| `services/alpha` | shared | `ServiceAlphaBargeLine` |
| `services/beta` | shared | `ServiceBetaBulkTransfer` |
| `services/gamma` | shared | `ServiceGammaColdChain` |
| `locations` | shared | `TerminalPrague`, `TerminalRotterdam`, `TerminalBratislava` |
| `news` | shared | — |
| `contact` | **new** | none — a market booking desk with a German telephone number |

Seven of nine pages reuse. The floor is 0.4 and the target is 0.6.

## The rule reuse actually tests

**Reuse is by reference, never by copying.** A `Lumen.Service` item referenced from two channels is
reuse; the same paragraphs pasted into a second item called `ServiceAlphaBargeLineDE` is a second
site wearing the first one's clothes, and it fails the near-duplicate scan at 0.85 similarity.

The same applies to links: an internal link is a page selector, never a hand-typed URL. A hand-typed
`/services/alpha` breaks the moment the German channel serves that route from a different path.
