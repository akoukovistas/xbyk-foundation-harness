---
name: "design-conventions"
description: "Provides guidance on how to handle design related questions and tasks. Use when the user wants to work with UI or other design related tasks."
---

## Design direction

Quiet editorial pages with generous whitespace; one accent colour for actions, secondary actions as text links.

## Brand

- Primary and accent colours: the `roles` block of DESIGN-TOKENS.json, used for links and buttons only. [design/css/site.css]
- Neutrals: ink, surface and border from the same roles block. [design/css/site.css]

## Typography

- One sans-serif family for body and headings, as declared in the design stylesheet. [design/css/site.css]
- Headings step down by the type scale in DESIGN-TOKENS.json; body copy at the scale's base size. [design/css/site.css]

## Layout

- A single centred container with the width DESIGN-TOKENS.json records; sections stack vertically. [design/css/site.css]
- Breakpoints from DESIGN-TOKENS.json; no layout depends on hover. [design/css/site.css]

## Components

- **Hero** - the home page heading and lead paragraph, no carousel. [design/home.html]
- **Rich text** - every inner page body. [design/about.html]

## Imagery

- The demo design is text-only: no image is placed, and a later image needs authored alt text. [design/home.html]

## Accessibility

- One h1 per page, landmarks for header, main and footer, visible focus outlines. [design/home.html]
