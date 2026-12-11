---
name: "foundation-report-issue"
description: "Reports a defect or a clear shortcoming in the foundation harness itself (the kfb CLI, its gates, judges, packs, schemas, the staging contract, or this plugin's skills and docs) as a GitHub issue on akoukovistas/xperience-community-foundation-harness, after checking it is a harness problem, searching for an existing issue, and stripping anything private. Use when kfb exits 2 with a harness error, crashes, contradicts its own --help or docs, a gate or judge fails something that is demonstrably correct, prepare refuses a staging folder that matches docs/STAGING.md, or a skill's instructions are wrong or missing a step; also when something works but badly, such as a stage running that the site doesn't need, a run costing far more than its stages explain, or output that misled the user. Not for Xperience by Kentico product bugs, the site being built, or the user's own inputs."
argument-hint: "[what went wrong]"
compatibility: "Requires the GitHub CLI (gh), signed in, or a browser to open the prefilled issue link."
---

# Report a harness issue

The foundation harness is a community project maintained by its author. Problems with the harness itself go to
**https://github.com/akoukovistas/xperience-community-foundation-harness/issues**. A good report there gets it fixed for every team
that uses it. The repository is public, so whatever you file is public too.

## Is it a harness issue?

| Report it | Don't report it here |
|---|---|
| `kfb` exits 2 with a harness or usage error that the command's `--help` says should work | Xperience by Kentico itself misbehaving (APIs, admin UI, Page Builder, Management API): that is Kentico product feedback; in a generated workspace, the builders use the Kentico feedback MCP for it |
| A crash, a stack trace, a hang, a run left `interrupted` that `kfb resume` cannot continue | The site's own design, copy or content model being wrong: fix the inputs, the brief or the staging folder |
| A gate or judge blocks a stage on something you can show is correct (quote the finding and the evidence) | A stage failing because the builder's code is wrong and the gate caught it: that's the harness working |
| `kfb prepare --source staged:` refuses a folder that follows `docs/STAGING.md`, or accepts one it should refuse | Machine setup the doctor reports (missing licence, SQL Server, MCP not authorised): follow `kfb doctor`'s fix |
| A skill or doc in this plugin is wrong, out of date or missing a step you needed | Usage limits, rate limits or model quality in general: those belong to Claude Code, not the harness |
| `kfb doctor` passes but a build fails on a prerequisite it should have checked | A question about how to use the tool: answer it from the docs, and file a docs issue only if they don't cover it |
| It works, but badly: a stage or feature built that nothing in the inputs or the owner's choices asked for, a step that costs or takes far more than the work explains, a message or report that misled the user, a skill asking a question the brief already answers | A preference about how the site should look or what it should contain: that is the owner's input, not the harness |

A "works, but badly" report needs evidence like any other: the run, the stage or command, what it did, and why that
was more than the inputs called for (the cost and time from `kfb status`, the input that shows the feature wasn't
asked for). One observation is enough to file; don't wait for it to happen twice.

If you're unsure, say so to the user and ask whether to file it. Never file to work around a decision the owner has
to make.

## Steps

1. **Collect the facts** (only what the issue needs):
   - `kfb version`, and the harness commit: `git -C "{KFB_HOME}" rev-parse --short HEAD`;
   - the OS, `node --version`, and for build problems the Xperience version from the run's `run.json`;
   - the exact command and its `--json` output (`kind`, `exitCode`, `error`);
   - for a run: `kfb status --json` (state, stage, failing gate or judge, `failureReason`) and the names of the
     evidence files involved (for example `gates/<gate>.json`, a judge verdict). Quote the few relevant lines; don't
     attach whole files;
   - what you expected, and which doc or `--help` says so;
   - the smallest steps to reproduce.

2. **Strip everything private.** The issue is public. Replace with neutral stand-ins (`example.com`, `Contoso`,
   `<workspace>`, `<brief>`):
   - customer or brand names, site URLs and hostnames, page copy, content-model names that reveal the client;
   - people's names and email addresses, user names in paths (`C:\Users\<name>`);
   - secrets of any kind: licence content or path, admin passwords, the Management API secret, connection strings,
     `appsettings*.json`, tokens. Never read `.harness/secrets.json` for a report.

   Check the draft once more for these before you show it.

3. **Look for an existing issue:**

   ```text
   gh issue list -R akoukovistas/xperience-community-foundation-harness --state all --search "<key words from the error>"
   ```

   If one matches, add only what is new as a comment, with the user's agreement, instead of a new issue.

4. **Show the user the draft** (title and body) and ask whether to file it. Filing is a public post in their name:
   don't file without a yes in this conversation.

5. **File it:**

   ```text
   gh issue create -R akoukovistas/xperience-community-foundation-harness --title "<area>: <what goes wrong>" --label bug --body-file <draft.md>
   ```

   Use `--label documentation` for a docs or skill problem, `enhancement` for a missing capability or a "works, but badly" report. Without `gh`,
   give the user the link `https://github.com/akoukovistas/xperience-community-foundation-harness/issues/new` and the draft to
   paste.

## Issue body

```markdown
## What happens
<one paragraph: the command or stage, what it did, the error or finding quoted>

## Expected
<what should happen, and where the docs or --help say so>

## Reproduce
1. ...

## Environment
kfb <version> (<commit>), <OS>, Node <version>, Xperience <version if a build>

## Evidence
<the few relevant lines from --json output, status, gate or judge files; nothing private>

Reported by an agent using the kentico-foundation-builder plugin.
```

Title it `<area>: <what goes wrong>`, with the area being `prepare`, `ready`, `model`, `compile`, `build`,
`gate:<id>`, `judge`, `doctor`, `status`, `staging` or `plugin:<skill>`.

## Report back

The issue URL, or the existing issue you commented on, or why you decided not to file. Then carry on with the user's
task where you can: a workaround from the docs, `kfb resume`, or a decision for the owner.
