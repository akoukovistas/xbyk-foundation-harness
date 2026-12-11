# Kentico foundation builder

Build a first, working Xperience by Kentico project from a design, an existing site or a set of notes, so your team can
keep extending it. The skills drive the foundation harness (`kfb`) in this repository:

1. They gather the inputs into a **foundation brief** and check it is complete.
2. They ask you only the decisions that are yours to make.
3. They run an autonomous build. The build provisions the project and database, builds each stage with Claude Code,
   verifies it with deterministic gates and independent judges, fixes what fails, and commits and tags every green
   stage.

> [!NOTE]
> Community project, not supported by Kentico. Tested on Windows; macOS support is in progress.

## Choose a skill

| Skill | Use it to |
|---|---|
| `foundation-doctor` | Check this machine and session can run a build |
| `foundation-start` | Create a brief and plan which inputs fill it |
| `foundation-codebase-input` | Bring in a codebase: an HTML or React build of the design (recommended for new designs), or an existing site. KX13/KX12 go through `kfb ingest`; anything else the agent discovers and stages |
| `foundation-figma-input` | Bring in a Figma file directly through the Figma MCP (a static HTML build of the design is still preferred) |
| `foundation-notes-input` | Bring in free-form notes, sitemaps and documents |
| `foundation-import` | Import a crawl of an existing site (any tool, documented format), a content-model JSON file, Markdown pages with page front matter, or a run of the original foundation POC |
| `foundation-design-reference` | Write a reference page for each page type that has no design yet |
| `foundation-content-model` | Propose (`kfb model`) and review the content model |
| `foundation-brief-review` | Run the readiness gate, answer its decisions, and loop until the brief is ready |
| `foundation-build` | Compile the brief and start, resume or revise the build |
| `foundation-status` | Check the progress of a running build |
| `foundation-results` | Read the build report and evidence, open the site, plan follow-ups |
| `foundation-handover` | Preview: check a finished project is ready to hand over |
| `foundation-report-issue` | Report a defect in the harness or this plugin as a GitHub issue, stripped of anything private |

Use them in roughly that order. You rarely name a skill: describe what you want, and the agent picks it.

Every agentic input follows the same pattern, whatever the source technology:

1. Source code discovery.
2. Design discovery.
3. Content-model discovery.
4. A staging folder in the brief's own layout.
5. `kfb prepare --source staged:<folder>`, which validates it and records it as agent-made.

The contract is [`docs/STAGING.md`](../../docs/STAGING.md).

## Requirements

- Claude Code, signed in. The builders are headless Claude Code sessions.
- The [`kentico-web-development`](https://github.com/Kentico/xperience-by-kentico-kenticopilot/tree/main/plugins/kentico-web-development)
  plugin, installed and enabled; the builders use its skills.
- The MCP servers on [MCP-setup.md](./MCP-setup.md), connected and authorised before the session starts.
- Node.js 22.18 or newer, npm, and git with `core.longpaths` enabled.
- The .NET SDK and ASP.NET Core runtime for the latest Xperience release, and the `Kentico.Xperience.Templates`
  package.
- SQL Server: LocalDB on Windows, or a SQL Server container on macOS.
- An Xperience by Kentico licence file, referenced by the `XBYK_LICENSE_FILE` environment variable.
- PowerShell 7.2 or newer to start the generated site with its workspace scripts.
- A clone of this repository with its dependencies installed, and `KFB_HOME` pointing at it. See the
  [repository README](../../README.md#install).

> [!IMPORTANT]
> MCP servers, plugins and environment variables load when your assistant session starts. After installing or
> registering any of them, restart the assistant before you continue. `foundation-doctor` checks all of the above and
> stops with this reminder when a fix needs a restart.

## Install

```text
claude plugin marketplace add akoukovistas/xperience-community-foundation-harness
claude plugin install kentico-foundation-builder@xperience-community-foundation-harness
```

Then restart Claude Code.

## Build your first foundation

1. Check the machine.

   ```text
   Check whether I can run a foundation build on this machine.
   ```

2. Start a brief and bring in your inputs.

   ```text
   Start a foundation brief for Contoso Council in C:\foundation\contoso\brief,
   from the design prototype in C:\projects\contoso-prototype (React, runs with npm run dev).
   ```

3. Review the page types, reference pages and copy the agent staged. Then review the content model it proposes, and
   change what doesn't fit your editors.

4. Review readiness. The agent explains the report and asks you only what it lists under **You must decide**: for
   example, which detected languages to build, or whether to accept placeholder copy. Nothing is asked when nothing was
   detected, and the agent never picks for you.

   ```text
   Is the brief ready to build?
   ```

5. Build. The agent shows the stage plan, agrees the stages with you, and starts the build in the background. A
   build takes hours; ask for its progress at any time.

   ```text
   Build it, brochure site stage first.
   How is the build going?
   ```

6. Review the results. The agent summarises the build report, starts the site and tells you where to sign in.

   ```text
   What did the build produce, and how do I open the site?
   ```

## Review the output

**The brief.** Every imported item records where it came from, how confident the import was, and whether a tool or an
agent made it.
- Read `readiness/READINESS.md` in the brief. Its three groups are **You must decide**, **You should fix** and
  **FYI**.
- The verdict holds only for the brief as it was checked. Any edit makes it stale, and the build refuses a stale or
  not-ready brief.

**The content model.** A proposed model is the agent's best estimate from the evidence. Validate it against your
editorial and governance requirements before you build; changing it later means rebuilding stages.

**The build report.** `BUILD-REPORT.md` in the run folder lists:
- what is green, and how each claim was established;
- what was downgraded;
- what still needs a human.

Each stage's gate and judge evidence sits beside it. A dry run (`--dry-run`) only proves the pipeline works on your
machine.

**The project.** The workspace is an ordinary Xperience project and git repository with a tag per green stage.
Continue it with the `kentico-web-development` skills, starting with `design-validation` against the brief's design
references.

## Limitations

- **Design from Figma:** build an HTML or React version of the design first (by hand, with a design-to-code tool, or
  with an agent) and bring it in as a codebase. Partners have had good results this way: the build gets real
  rendered pages to match. Reading Figma directly through the Figma MCP (`foundation-figma-input`) works, but a static HTML build gives the
  judges real pages to compare against.

- Stages and their maturity:
  - Brochure site (02): proven on real sites.
  - Integrations (05), admin localisation (06), forms (07): green on a real site.
  - Multi-channel (04): only parity-tested.
  - Migration (08, existing Kentico sites only): unproven.
- Reference pages generated from a design are graded leniently by the design comparison: the build matches tokens
  strictly and layout approximately.
- Packaging a finished project for hand-over is a preview.
- Marketing automation and commerce are not built.

## License

MIT. See [`LICENSE.md`](../../LICENSE.md).
