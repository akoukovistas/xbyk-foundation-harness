---
name: "design-conventions"
description: "Provides guidance on how to handle design related questions and tasks. Use when the user wants to work with UI or other design related tasks."
---

## Design direction

Quiet, editorial logistics design: a wide measured container, generous vertical rhythm, borderless cards over photography, and one blue accent doing all the work. Headings are tight and dark; body copy is a mid-slate grey rather than black. Primary actions are pill buttons; secondary actions are outlined pills of the same shape, never a different component.

## Brand

- Primary: `#0f6fa8` — buttons, links, active nav, the promo tile. [stylesheet:site.css:11 --lw-primary]
- Primary pressed: `#0a5480`. [stylesheet:site.css:12 --lw-primary-press]
- Accent: `#e08a2b` — eyebrow labels and date stamps only, never a surface. [stylesheet:site.css:13 --lw-accent]
- Ink `#14202e` (headings), body text `#4d5b6b`, border `#dfe6ee`. [stylesheet:theme.css:2-4 --lw-ink/--lw-slate/--lw-mist]
- Surfaces: page `#ffffff`, alternating band `#f4f7fa`. [stylesheet:theme.css:5-6 --lw-wash/--lw-white]
- Inverse surface `#14202e` — footer and the consent bar only. Not an alternating band. [computed:backgroundColors, 34 occurrences]
- Logo: a single wordmark SVG at 180x32 in the header. There is no second lockup. [design/home.html header]
- No dark theme exists on the source site. If one is added, flip ink/surface and hold the primary constant. [substituted — no dark-theme evidence]

## Typography

- One family: `"Sora", system-ui, "Segoe UI", sans-serif`, weights 400/600/650/700. [stylesheet:site.css:26 + @font-face at site.css:3]
- Headings: weight 650, line-height 1.1, letter-spacing -0.02em. H1 48px, H2 32px, H3 22px. [stylesheet:site.css:35-52]
- H1 steps down to 34px at ≤768px. [stylesheet:site.css:198]
- Body 16px/1.6. [stylesheet:site.css:29-33]
- Eyebrow labels: 12px, uppercase, letter-spacing .09em, weight 600, accent-coloured. [stylesheet:site.css:158]

## Layout

- Container `max-width: 1200px`, outer padding 32px. [stylesheet:site.css:16 --lw-container]
- Section rhythm 96px, 72px at ≤1024px, 48px at ≤768px. [stylesheet:site.css:18 --lw-rhythm + media queries at 188 and 198]
- Breakpoints: 768 and 1024, both `max-width`. [stylesheet:site.css:188,198]
- Grid: three columns, two at ≤1024px, one at ≤768px. [stylesheet:site.css:130-134]
- Radii: 14px cards and media, 999px pills, 6px inputs. [stylesheet:site.css:14-15 --lw-radius-card/--lw-radius-pill]
- Header is sticky at 72px with a 1px bottom border; no blur, no shadow. [stylesheet:site.css:62-70]

## Components

- **Header / primary nav** — sticky, five links plus a disclosure button that opens a three-link mega panel. Observed: opens on click, `aria-expanded` false → true, three elements revealed. [inventory:primary-navigation]
- **Language switcher** — two anchors carrying `hreflang`. Chrome; it changes route, not content. [inventory:language-switcher]
- **Hero** — eyebrow, H1, lede, action pair, then a full-width image or video. Two variants observed: campaign (home, with video) and inner (every other page). [inventory:hero]
- **Card** — borderless: a 16:9 media block over a padded body with an H3 link and one paragraph. Used in three-up grids on home, services and news. [inventory:card, inventory:card-grid]
- **Buttons** — `.btn` filled primary, `.btn--ghost` outlined. Both pills. [design/home.html hero]
- **Location card** — bordered, address and telephone, carrying `data-lat`/`data-lng`. [inventory:map]
- **Form** — stacked label-over-input fields with a 6px radius and a filled submit. One instance, on contact. [inventory:form]
- **Footer** — inverse surface, an address paragraph, a six-link nav, a copyright line. [inventory:footer]
- **Consent banner** — fixed to the bottom on the inverse surface. Chrome; it reads nothing from the content hub. [inventory:consent-banner]
- **Embed placeholder** — the source site embeds one YouTube player; the mirror replaced it with a labelled `.embed-placeholder` div. Treat an embed as a widget with a content-item URL, never as inline markup. [inventory:embed]
- No tabs, accordion or carousel were found. Extend a variant of the above rather than introducing one.

## Imagery

- One asset per image; no `srcset` on the source site except the home hero, which offers 1600w and 4000w. Follow the single-asset pattern unless introducing responsive images project-wide.
- Aspect ratios in use: 16:9 for cards and heroes, 21:9 for the home hero band. Apply them with `aspect-ratio` and `object-fit: cover`. [design/css/site.css .card__media]
- The home hero video is `autoplay muted loop` with a poster still; provide the poster as the fallback under `prefers-reduced-motion`. [design/home.html]
- Below-the-fold images carry `loading="lazy" decoding="async"` and explicit `width`/`height`. [design/home.html]
- Three mirrored images carry no alt text on the source site; author one from the surrounding copy rather than shipping an empty alt. [inventory:card]

## Accessibility

- Keep the existing skip link to `#main` and the `.visually-hidden` utility. [design/home.html, stylesheet:theme.css:12]
- Ink on surface is 6.94:1 and primary on surface is 5.44:1 — both pass for body text. [a11y:contrast]
- White on primary is 5.44:1, so a filled primary button is safe at any size. [a11y:contrast]
- Accent `#e08a2b` on white is below 3:1; keep it for large uppercase eyebrows only, never for body copy. [a11y:contrast]
- Use `aria-expanded`/`aria-controls` on the nav disclosure, matching the existing usage. [inventory:primary-navigation]
- Gap to improve, not to copy: the source site has no visible `:focus-visible` style. Add a 2px primary outline at 2px offset. [substituted — no focus style in any captured stylesheet]
