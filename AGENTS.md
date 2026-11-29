# Working on the KentiCopilot foundation tool

This repository is the **harness**, not an Xperience site. It builds an Xperience by Kentico (XbyK) foundation project
from three inputs - a design, a content model and custom instructions - by running headless Claude Code builders
inside a deterministic Node pipeline: provisioning, then stages of work packages, deterministic gates, judges, up to
two fix passes, a commit and a `stage-NN-green` tag per stage.

It is the product successor of `Kentico/xbyk-foundation-poc` (PowerShell harness plus URL crawler). The POC stays
as it is: its ingest output is one of the input sources here and the like-for-like baseline for the Node port. Plan
and milestones: `docs/ROADMAP.md`. What was carried over and from where: `PROVENANCE.md` and `provenance.json`.

## Layout
| Path | Purpose |
|---|---|
| `bin/kfb.mjs`, `src/` | The `kfb` CLI and harness, TypeScript run directly by Node >= 22.18 (erasable syntax only) |
| `gates/` | Deterministic gate scripts (plain `.mjs`, zero dependencies) and their tests |
| `plugin/kentico-foundation-builder/` | The agent plugin (skills that drive `kfb`); `.claude-plugin/marketplace.json` publishes it from this repository |
| `packs/` | Feature packs: `<id>/pack.json` (gates, stages, work packages; `schemas/pack.schema.json`) beside its prompt templates. `_shared/` is used by every pack, `_profiles/` holds run profiles (e.g. `dryrun`) |
| `schemas/`, `contract/` | Stage-spec schema and the build-resources contract every input must satisfy |
| `agent-resources/` | Templates rendered into the generated workspace (CLAUDE.md, .mcp.json, settings, project files) |
| `vendor/design-validation/` | Pinned design comparer. Never edit; wrap it |
| `compile/poc/` | The POC ingest scripts, prompts (P2/P3/P4/P5), P2 references and sample answers `kfb compile` (`src/compile/`) and `kfb model` (`src/brief/model/`) drive, pinned verbatim; wrap them, do not edit |
| `fixtures/` | `demo-3page` (dry-run input), `amc-02` (contract golden) |
| `stub/` | `claude-stub.mjs`: the dry-run stand-in for the Claude CLI (same contract as the POC's stub) |
| `tools/` | Repository maintenance scripts (provenance ledger) |
| `test/` | Unit tests for `src/` and `tools/` (`node:test`) |

## Conventions
- Node 22.18+ ESM. `src/`, `test/`, `tools/` are TypeScript with erasable syntax only (no enums, namespaces or
  parameter properties); import with the `.ts` extension. Gates and workspace tools stay plain `.mjs`.
- `node --test` for tests, `tsc --noEmit` for types, dependencies pinned to exact versions, no build step for
  development.
- Cross-platform: everything must run on Windows and macOS. Use `path.join`, never assume a shell, never assume
  case-insensitive paths. Keep workspace paths short on Windows.
- Carried-over files are pinned by hash in `provenance.json`. Change one only on purpose, then run
  `node tools/provenance.ts record <path> "<what and why>"`. Never edit `vendor/**`.
- `stage-spec.json` is the single source of truth per stage; prompts, requirements and judge slots are rendered from
  it, never hand-authored. Do not change a shape without updating the schema, every consumer and the golden fixture.
- Secrets: licence by path only (`XBYK_LICENSE_FILE` or a CLI option); generated secrets stay in gitignored files and
  never reach prompts, logs, `workspace-info.json` or commits.
- Headless Claude: always `--session-id`, `--max-budget-usd`, `--permission-prompts none`; never
  `--strict-mcp-config` for builders (the Docs MCP may be a claude.ai connector); stream output to files, never a
  captured pipe; copy stdout, stderr and the transcript on every outcome. CI never runs the real `claude` CLI: the
  runner refuses unless the command is the stub (dry run, or `KFB_CLAUDE_COMMAND=node stub/claude-stub.mjs`). The
  child never inherits `CLAUDECODE` or `CLAUDE_CODE_*`; pass such a variable explicitly if a builder needs it.
- Agents operate the CLI (the `kentico-foundation-builder` plugin): a command an agent calls takes `--json` and prints
  one object with `schemaVersion`, `kind`, `exitCode` and `error` on stdout (progress on stderr); its `--help` states that
  contract and the exit codes. Change a field's meaning only with a new `schemaVersion`. Run folders are found through
  `src/core/runs-root.ts` only; long runs start with `--detach` (`src/cli/detach.ts`) and are read with `kfb status`.
- Scope the owner decides: never pick a second channel or extra languages for them. Ask only when something was
  detected.
- One-off reports and scratch notes go in `claude-local-artifacts/` (gitignored), never the repo root.

## Commands
```
npm install                                   # dev dependencies (TypeScript, Node types)
npm --prefix vendor/design-validation ci      # Playwright for the design comparer and the chrome gate test
npm test                                      # unit + gate tests
npm run typecheck
npm run test:integration                      # real step 01, site, builtin gates, checkpoint; $0, needs XBYK_LICENSE_FILE + LocalDB
npm run test:design-validation
npm run check:provenance
node bin/kfb.mjs help
```
