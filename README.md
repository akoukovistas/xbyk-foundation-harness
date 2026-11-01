# Xperience by Kentico: KentiCopilot foundation tool

[![Kentico support](https://img.shields.io/badge/Kentico-Supported-0078D4)](#support)

## What is the foundation tool?

The foundation tool builds a first, working Xperience by Kentico project that matches an existing website or design
as closely as possible, so a partner team can keep extending it. You give it three inputs:

- **Design**: static HTML pages, a Figma file, or a design captured from a live site
- **Content model**: a content-model JSON file, or evidence it can derive one from
- **Custom instructions**: scope, languages, channels and anything else the build must respect

It checks the inputs are complete before any build starts, then runs autonomously: it provisions the project and
database, runs Claude Code builders stage by stage, verifies each stage with deterministic gates and independent
judges, fixes what fails, and commits and tags every green stage.

> [!NOTE]
> Status: early development. The build pipeline is being ported from the internal proof of concept
> (`Kentico/xbyk-foundation-poc`) to Node so it runs on Windows and macOS. See [the roadmap](./docs/ROADMAP.md) for
> what works today.

## Requirements

- Node.js 22.18 or later
- .NET SDK and ASP.NET Core runtime for the latest `Kentico.Xperience.Templates` (`kfb build` builds on the latest stable
  Xperience release from NuGet unless `--xperience-version` names one)
- SQL Server: LocalDB on Windows, or a SQL Server container on macOS
- Claude Code with the [KentiCopilot](https://github.com/Kentico/xperience-by-kentico-kenticopilot)
  `kentico-web-development` plugin and the Kentico Docs MCP server
- An Xperience by Kentico license file

## Install

```bash
git clone https://github.com/Kentico/xperience-by-kentico-kenticopilot-foundation-tool.git
cd xperience-by-kentico-kenticopilot-foundation-tool
npm install
npm --prefix vendor/design-validation ci
node bin/kfb.mjs help
```

Partner developers will drive the tool from Claude Code through the `kentico-foundation-builder` plugin in the
KentiCopilot marketplace once it is published.

## Contributing

Read [AGENTS.md](./AGENTS.md) for the layout and conventions. Run `npm test` and `npm run typecheck` before opening a
pull request.

## Support

[![Kentico support](https://img.shields.io/badge/Kentico-Supported-0078D4)](#support)

This project is maintained by Kentico. Report problems through the repository's issues.

## License

[MIT](./LICENSE.md)
