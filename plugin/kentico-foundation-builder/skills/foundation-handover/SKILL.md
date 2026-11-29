---
name: "foundation-handover"
description: "Preview: prepares a finished Kentico foundation workspace for hand-over to the team that continues it - checks it is complete and free of secrets, and lists what a package must contain (source, database backup, deployment notes). Use when the user wants to package, ship, or hand over a built foundation project. The tool's package command is not implemented yet."
argument-hint: "[workspace]"
compatibility: "Requires the kfb foundation tool (KFB_HOME) and git; packaging needs a tool release with kfb package."
---

# Foundation hand-over (preview)

> **Preview.** The foundation tool has no package command yet (`kfb package` is planned). This skill checks the workspace is ready to hand over and reports what to include. Check `kfb help`; when `package` is listed, run it with `--help` first and use it for the package itself.

Read `../_shared/references/kfb.md` first.

## Prerequisites

- A finished run whose `BUILD-REPORT.md` the owner has reviewed (`foundation-results`).

## Steps

1. **Completeness.** From `build-result.json` and the workspace's git history: which stages are green and tagged (`git tag --list "stage-*-green"`), which are not, and the downgrades the report lists. A partial build can be handed over only if the owner says so.

2. **Clean tree.** `git status` in the workspace; uncommitted changes are reported, not committed by this skill.

3. **No secrets in history.** Confirm `.harness/secrets.json`, `appsettings.Development.json`, the licence file, and any `*.bak`/`*.bacpac` are not tracked (`git ls-files`) and do not appear in the history. A finding stops the hand-over until the owner decides.

4. **Contents of the package** (once the tool can build it): the source tree at the last green tag, a database backup, deployment notes for the target host, and the build report. The licence file and generated secrets are never included; the receiving team uses its own.

5. **When `kfb package` exists**, run it and report the package path and its own checks.

## Decision points for the human

- Hand over a partial build or not; who receives it; the deployment target.

## Report back

Green and non-green stages, tree and secret checks, what the package would contain, and what blocks the hand-over.

## Failure handling

- A secret found in history: stop, report the file and commit, and leave remediation to the owner.
