# Localization and channels

One channel, `LumenWeb`, now serving two languages.

| Language | Culture | Path prefix | Default | Fallback | Copy source |
| --- | --- | --- | --- | --- | --- |
| English | `en-US` | none | yes | none | authored at stage 02 |
| Czech | `cs-CZ` | `/cs/` | no | **none** | `content_source/cs/` where it exists, machine translation elsewhere |

There is deliberately **no fallback**. A fallback makes a missing translation invisible: the page
renders, in the wrong language, and nothing reports it. Without one, an unauthored variant is a 404
that someone notices.

## Which pages have real Czech copy

| Route key | Czech source | How it is authored |
| --- | --- | --- |
| `home` | `content_source/cs/page-001.md` | **Port** — verbatim, not retranslated |
| `about` | `content_source/cs/page-005.md` | **Port** |
| `services` | `content_source/cs/page-002.md` | **Port** |
| `services/alpha` | `content_source/cs/page-007.md` | **Port** |
| the other 9 routes | none | **Translate** from `en-US`, then flag for human review |

Porting and translating are different jobs and must not be mixed. A ported page is the customer's
own wording and changing it is a defect; a translated page is a draft and must be marked as one.

## Rules

- **Suppression is presentation, divergence is a defect.** Every translatable field is authored in
  every language. A page that shows less in Czech does so because a widget was configured to, never
  because a field was left empty.
- **`SEOFieldsRouteKey` is never translated.** It is identical across variants and is the join key
  for hreflang, the language switcher and every later stage's lookups.
- **Slug policy: `containers-only`.** Container and section slugs are translated (`services` →
  `sluzby`, `about` → `o-nas`); proper nouns and product names are not (`alpha` stays `alpha`). This
  matches what the source site does.
- **The primary language carries no prefix.** English stays at the channel root; Czech is served
  under `/cs/`.
- **hreflang on every page**: `en-US`, `cs-CZ` and `x-default` pointing at English.
- **The language switcher links by route key**, so it lands on the same page in the other language
  rather than on that language's home page.
- **An unsupported language 404s.** No silent fallback to English.

## What this stage must not change

Content types, reusable field schemas, taxonomies, templates, sections and widgets are the same sets
before and after. Only language variants, routing configuration and the switcher are added. A new
content type in this stage means something was modelled wrong at stage 02.
