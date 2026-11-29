---
name: "foundation-start"
description: "Starts a new Kentico foundation project: creates an empty foundation brief with kfb init and works out with the user which inputs (design, content model, custom instructions) they have and which skill imports each one. Use when the user wants to build an Xperience by Kentico foundation, starter, or first version of a site from an existing website, design, Figma file, codebase, or notes."
argument-hint: "[brief-folder?] [brand?]"
compatibility: "Requires the kfb foundation tool (KFB_HOME) and Node.js 22.18+."
---

# Start a foundation brief

A foundation build needs a **brief**: a folder holding the design, the content model, and the custom instructions. This skill creates it and plans which inputs fill it. Read `../_shared/references/kfb.md` first.

## Prerequisites

- `foundation-doctor` has no blockers on this machine (run it first if it has not run).

## Steps

1. **Ask for the identity**, unless the user gave it:
   - the customer-facing **brand** name;
   - a **prefix**: PascalCase, 2 to 21 letters or digits, starting with a capital. It becomes the project name and the content-type prefix. Propose one from the brand and let the user confirm it;
   - the **source URL** of the existing site, if there is one;
   - the **primary language** (culture such as `en-US`), default `en-US`.

2. **Choose the brief folder.** Short path, outside the tool's folder and outside any existing repository, for example `C:\foundation\{slug}\brief` on Windows. It must be new or empty.

3. **Ask which inputs they have.** List each with the skill that brings it in:

   | Input | Skill | State |
   |---|---|---|
   | A design built as HTML or React (recommended for a new design; from Figma, build this first) | `foundation-codebase-input` | agent stages it, `kfb prepare --source staged:` |
   | An existing codebase: KX13/KX12 | `foundation-codebase-input` | `kfb ingest`, deterministic |
   | An existing codebase: anything else (WordPress, Umbraco, Jekyll, Next.js, HTML) | `foundation-codebase-input` | agent stages it |
   | A Figma file read directly (untested) | `foundation-figma-input` | agent stages it |
   | Free-form notes, briefs, spreadsheets | `foundation-notes-input` | agent stages it |
   | A crawl of an existing site another tool made (`docs/CRAWL-FORMAT.md`) | `foundation-import` | deterministic |
   | A content-model JSON file, Markdown pages with page front matter, a run of the original foundation POC | `foundation-import` | deterministic |
   | A content model to derive from the evidence (no model yet) | `foundation-content-model` | `kfb model` |
   | No HTML design page for some page types | `foundation-design-reference` | agent writes generated references |

   Custom instructions (anything the build must respect that the design and model do not say) go in `scope/instructions.md`; offer to write them with the user now.

4. **Create the brief** (skip when the first input is a POC run: `kfb prepare` creates the brief from it):

   ```text
   kfb init "{brief}" --brand "{brand}" --prefix {Prefix} [--source-url {url}] [--primary-language {culture}]
   ```

5. **Hand over** to the skill for the first input.

## Decision points for the human

- Brand, prefix, and primary language. Do not invent a brand; propose a prefix and wait for a yes.
- Which inputs to use when several are available, and in which order (later sources are merged over earlier ones; disagreements become conflicts the owner resolves).

Do not ask about extra languages or a second channel here. They are decided later, and only if a source detects them.

## Report back

The brief folder, brand, prefix, primary language, and the input plan with the next skill to run.

## Failure handling

- Exit 2 with `--prefix must be PascalCase`: propose a corrected prefix and ask again.
- `is not empty; a brief starts in a new or empty folder`: never delete the folder's content; pick another folder or ask the user.
