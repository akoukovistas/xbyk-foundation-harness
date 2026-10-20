---
name: "design-validation"
description: "Validates a live Xperience by Kentico site against static HTML designs — bundled Playwright scripts compare each design page with the rendered live page (content, structure, computed styles) and drive its interactive elements (dropdowns, accordions, carousels, forms) against a behavior checklist. Each difference is classified as a content, serving, styling, or interaction issue with the root cause and fix location identified. Use when asked to validate, QA, or compare pages against a design/mockup/static HTML, or why a page differs from the design; also proactively after changing a page, template, widget, view component, or stylesheet when a design for it exists."
argument-hint: "[design-file-or-folder] [live-site-url]"
compatibility: "Requires Node.js 22.18+ and npm 11.10+; first run downloads Playwright Chromium. Content verification uses the `xbyk manage` CLI."
---

# Design validation

The bundled scripts validate design vs live deterministically: `compare.ts` diffs content, structure,
and computed styles; `interactions.ts` drives interactive elements against a behavior checklist —
screenshot/DOM comparison alone is structurally blind to dead dropdowns, accordions, and forms.
Classify each finding as **content**, **serving**, **styling**, or **interaction** and drive the fix.
`<skill-dir>` is the directory containing this SKILL.md.

## Workflow

1. Locate the design HTML (file or folder) and the live site URL from the running site or `launchSettings.json`.
2. Read `references/cli-guidance.md` for setup and run, and `references/report-template.md` for the report format.
3. Set up all necessary dependencies for the scripts per the Setup section of `references/cli-guidance.md` (if not done before).
4. Run `compare.ts` to diff design vs live.
5. Run `interactions.ts` with a behavior checklist. In the demo pipeline the checklist comes from
   `RUN_DIR/demo/DESIGN-SPEC.md`'s interactive-element inventory (the creative spec from
   `demo-design-discovery`, not `collect-resources-for-content-modeling`'s evidence-based
   `RUN_DIR/design/DESIGN-SPEC.md`); otherwise derive it from the design
   (nav menus, accordions, carousels, tabs, filters, forms). Interactions the script's generic kinds
   can't drive (wizards, drag) you check manually with browser tools against the same checklist.
6. Classify each finding with the playbooks in `references/classification.md`.
7. When validating a demo build (`xbyk-demo-orchestration`), also run the guardrail audit from the
   pipeline's `VALIDATION-REPORT` template — widget configs reference content items where the page
   plan promised, every `<img>` serves 200 from a same-site URL, no hand-typed internal links — and
   assign each finding an owner stage for the orchestrator's retrigger routing.
8. Report findings grouped by classification, then severity, with root cause and fix location.
