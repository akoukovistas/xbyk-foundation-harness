# Xperience by Kentico foundation harness

Build a first, working Xperience by Kentico project from what you already have: a Figma design, an existing site's
codebase, a crawl, or notes. The result is an ordinary Xperience project and git repository that a team keeps
extending.

> [!NOTE]
> Community project, not supported by Kentico. It runs on Windows today; macOS support is in progress. Builds call
> Claude Code and spend real money: a brochure site stage is around 100 USD at list prices.

## How it works

You give it three inputs:
- **Design**: an HTML or React build of the design, captured pages of a running site, or a Figma file.
- **Content model**: a model JSON file, or the evidence to propose one.
- **Custom instructions**: scope, languages, anything the build must respect.

They go into a **foundation brief**, a folder that records where every item came from. `kfb ready` checks the brief is
complete, and the build refuses a brief that isn't ready.

Then `kfb build` runs on its own for hours:
1. It provisions the project and database.
2. It runs headless Claude Code builders stage by stage.
3. It verifies each stage with deterministic gates and independent judges.
4. It runs up to two fix passes.
5. It commits and tags every green stage (`stage-NN-green`).
6. It adds a **Build summary** app to the project's admin (Development > Build summary): the run's stages, checks and
   cost, the pages brought over from the source, and links to every page, content type, template, widget, reusable item
   and form it built. Delete the `<Project>.BuildSummary` project to remove it.

Start from a static HTML design whenever you can: the build then has real rendered pages to match, and the judges
compare against them.

Inputs come in two ways:

| Input | How it gets into the brief |
|---|---|
| **Recommended for a new design:** an HTML or React build of the design, run locally | The agent captures its rendered pages as design references, derives tokens from its CSS and copies its text, then stages them (the codebase route) |
| Any other codebase (WordPress, Umbraco, Jekyll, Next.js), a Figma file, notes | An agent discovers it (source, design, content model), writes a staging folder in the brief's layout, and `kfb prepare --source staged:` validates and imports it. See [docs/STAGING.md](./docs/STAGING.md) |
| Kentico Xperience 13 or 12 site | `kfb ingest` reads the code and database, runs the site locally and captures it |
| A crawl of an existing site, made by any tool in the documented format | `kfb prepare --source crawl:` reads it. The harness doesn't crawl; see [docs/CRAWL-FORMAT.md](./docs/CRAWL-FORMAT.md) |
| A content-model JSON file, Markdown pages with page front matter | `kfb prepare` reads them directly |
| A run folder of the original PowerShell foundation POC | `kfb prepare --source poc-run:` imports it as it is, or takes it apart into a brief |

The agent side is the `kentico-foundation-builder` plugin in [`plugin/`](./plugin/kentico-foundation-builder/README.md).
You describe what you want in Claude Code, and its skills run the right `kfb` commands and ask you only the decisions
that are yours.

### Stages

| Stage | Builds | Maturity |
|---|---|---|
| 01 | Provisioning: project, database, licence, admin user | Proven |
| 02 brochure site | Content types, page templates, widgets, pages and copy, navigation, design | Proven on real sites |
| 04 multi-channel | A second website channel, when the source has one | Parity-tested only |
| 05 integrations | Search, sitemap, robots, structured data | Green on a real site |
| 06 admin localisation | Admin and content languages, when the owner chose an admin language or extra languages | Green on a real site |
| 07 forms | Form Builder forms with placeholder notification recipients | Green on a real site |
| 08 migration | Every page of an ingested Kentico site | Unproven |

`kfb compile --preview` shows which stages a brief enables.

## Requirements

- Windows 11 (macOS in progress), with `git config --global core.longpaths true`
- Node.js 22.18 or later, npm, git
- .NET SDK and ASP.NET Core runtime for the latest `Kentico.Xperience.Templates` (`dotnet new install Kentico.Xperience.Templates`)
- SQL Server: LocalDB on Windows
- PowerShell 7.2 or later
- Claude Code, signed in, with:
  - the [`kentico-web-development`](https://github.com/Kentico/xperience-by-kentico-kenticopilot) plugin;
  - the Kentico Docs MCP server, registered at user scope and authorised;
  - the Figma MCP server, only for the Figma route.
- An Xperience by Kentico licence file

`kfb doctor` checks all of these, and `kfb doctor --fix` installs the plugins and MCP servers it safely can.

## Install

```bash
git clone https://github.com/akoukovistas/xperience-community-foundation-harness.git
cd xperience-community-foundation-harness
npm install
npm --prefix vendor/design-validation ci
```

Then set two user environment variables, and restart your terminal and Claude Code so they're visible:

| Variable | Value |
|---|---|
| `KFB_HOME` | This clone's folder |
| `XBYK_LICENSE_FILE` | The path to your licence file (never copy the licence into a brief or a repository) |

Install the agent plugin:

```text
claude plugin marketplace add akoukovistas/xperience-community-foundation-harness
claude plugin install kentico-foundation-builder@xperience-community-foundation-harness
```

Restart Claude Code again; plugins load when a session starts.

## Run a build with an agent

In Claude Code, outside this repository (for example in `C:\foundation\<project>`):

```text
Check whether I can run a foundation build on this machine.
Start a foundation brief for Contoso Council from the design prototype in C:\projects\contoso-prototype (React, runs with npm run dev).
Propose the content model.
Is the brief ready to build?
Build it, brochure site stage first.
How is the build going?
```

The plugin's [README](./plugin/kentico-foundation-builder/README.md) walks through each step and what to review.

## Run a build by hand

```bash
node bin/kfb.mjs doctor
node bin/kfb.mjs init C:\foundation\contoso\brief --brand "Contoso Council" --prefix Contoso
# stage the source (docs/STAGING.md), then:
node bin/kfb.mjs prepare --brief C:\foundation\contoso\brief --source staged:C:\foundation\contoso\staging\codebase-20261130
node bin/kfb.mjs model --brief C:\foundation\contoso\brief            # propose the content model, then review OVERVIEW.html
node bin/kfb.mjs ready --brief C:\foundation\contoso\brief            # repeat until ready; answers in readiness/READINESS.md
node bin/kfb.mjs compile --brief C:\foundation\contoso\brief
node bin/kfb.mjs build --brief C:\foundation\contoso\brief --detach --json
node bin/kfb.mjs status --latest
```

Notes:
- A build creates its workspace under `C:\xbyk-builds\`. Keep that path short on Windows.
- Interrupted builds continue with `kfb resume <workspace>`.
- `node bin/kfb.mjs help` lists every command. Each command's `--help` gives its options, its `--json` output and its
  exit codes.

## Documentation

| Doc | What it covers |
|---|---|
| [docs/STAGING.md](./docs/STAGING.md) | The staging contract: how an agent hands any source to `kfb` |
| [docs/CRAWL-FORMAT.md](./docs/CRAWL-FORMAT.md) | The crawl format `kfb prepare --source crawl:` reads |
| [docs/PREREQUISITES.md](./docs/PREREQUISITES.md) | What must be set up before a session, and why |
| [docs/PITFALLS.md](./docs/PITFALLS.md) | Known traps on real builds |
| [docs/ROADMAP.md](./docs/ROADMAP.md), [docs/TODO.md](./docs/TODO.md) | What's done and what's next |
| [AGENTS.md](./AGENTS.md) | Layout and conventions for working on the harness itself |

## Issues

Found a problem with the harness or the plugin? Open an issue at
https://github.com/akoukovistas/xperience-community-foundation-harness/issues. Agents using the plugin do this through the
`foundation-report-issue` skill, which strips private details first. Xperience by Kentico product issues go to
Kentico, not here.

## Contributing

Read [AGENTS.md](./AGENTS.md). Run `npm test` and `npm run typecheck` before opening a pull request.

## License

[MIT](./LICENSE.md)
