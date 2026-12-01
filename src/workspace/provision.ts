// Step 01: provisions a runnable Xperience by Kentico foundation workspace - project, database, ports, agent
// resources, front-end toolchain, site tools and the first commit - and proves it builds, boots and answers. Port of
// the POC's scripts/New-FoundationWorkspace.ps1; everything a later stage depends on is created here, and nothing here
// depends on a model.
//
// What lands in the workspace is what the POC wrote, byte for byte where the parity comparison or a builder can see it:
// the same templates rendered the same way (Set-Content: the text plus the platform newline), appsettings.json
// rewritten by ConvertTo-Json's formatter, the project file by XmlDocument.Save's rules (csproj.ts), the same JSON
// records, the same commit subject and tag. Logs of the tools step 01 runs go to .harness/ (the POC printed them).
//
// Secrets (administrator password, hash string salt, management API secret) are generated here and written only to
// the gitignored appsettings.Development.json and .harness/secrets.json; the licence is used by path and never read
// except for the staged-diff secret scan. Command lines that carry a secret are redacted in the logs.
//
// Deliberate differences from the POC (parity/KNOWN-POC-DIFFERENCES.md D-01 and the report of this port):
// - dbmanager gets the password as `--admin-password=<value>` (D-01), and provisioning fails when dbmanager's output
//   lacks "The license key was successfully imported." - the silent half of POC issue #2, where the site then answered
//   every request with "You don't have a valid license".
// - LocalDB is started with `sqllocaldb start` first; a container target fails with "not implemented yet" (M8).
// - A missing `claude` CLI is a downgrade (no Docs connector known, workspace MCP not listed), not a crash.
// - An existing workspace folder of the same name is refused rather than deleted.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getPropertyValue, isPlainObject, parseJson, psArray, psEquals, psString, psTruthy, quoteJson, toPsJson, writeJsonFile } from '../core/json.ts';
import { roundTripTimestamp, writeJournalEvent } from '../core/journal.ts';
import { assertExitCode, runNative, type RunNativeResult } from '../core/proc.ts';
import { compareText, convertToSlug, dotnetTrim } from '../core/text.ts';
import { parseMcpListOutput, McpServerStates } from '../claude/mcp-list.ts';
import { installedTemplateVersion } from '../platform/dotnet-templates.ts';
import { findExecutable } from '../platform/exe.ts';
import { clearTcpPortReservation, newTcpPortReservation } from '../platform/ports.ts';
import { appConnectionString, dbManagerServerArguments, prepareSqlTarget, redactedSqlServer, resolveSqlTarget, sqlDataSource, sqlSecrets } from '../platform/sql/index.ts';
import type { ProvisionOptions, ProvisionResult } from '../pipeline/contracts.ts';
import { expandPromptTemplateFile, type PromptValues } from '../template/expand.ts';
import { testMcpStdioServer } from '../gates/builtin/mcp-probe.ts';
import { copyFolderInto, linkBuildResources } from './build-resources.ts';
import { addAssetPublishItem, addManagementApiReference } from './csproj.ts';
import { restErrorText, restRequest, HttpStatusError } from './http.ts';
import { saveWorkspaceInfo } from './info.ts';
import { scanStagedDiff } from './git.ts';
import { flagIconFor } from './language-flags.ts';
import { newWorkspaceSecret, saveWorkspaceSecret } from './secrets.ts';
import { siteHealthUrl, startSite, stopSite, hasSiteRecord } from './site.ts';
import { securityPinsFor } from './xperience.ts';

export const HARNESS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The line dbmanager prints once the licence is in the database; without it the site refuses every request. */
export const LICENSE_IMPORTED_LINE = 'The license key was successfully imported.';

export interface Downgrade {
  number: number;
  capability: string;
  reason: string;
  consequence: string;
}

/** The POC's -ProjectName / -Prefix rule; ValidatePattern ignores case. */
const NAME_PATTERN = /^[A-Z][A-Za-z0-9]{1,20}$/i;

/** yyyyMMdd-HHmmss in local time (Get-Date -Format). */
export function localTimestamp(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/**
 * dbmanager's arguments after `dotnet kentico-xperience-dbmanager --`. The administrator password goes in the
 * `--admin-password=<value>` form so a value starting with '-' is never parsed as an option (D-01; verified against
 * dbmanager 31.8.4, whose parser accepts the `=` form and reports "Option 'v' is unknown" for `-a -v...`).
 */
export function dbManagerArguments(options: { serverArguments: string[]; databaseName: string; adminPassword: string; hashStringSalt: string; licenseFile: string }): string[] {
  return [
    ...options.serverArguments,
    '-d', options.databaseName,
    `--admin-password=${options.adminPassword}`,
    '--hash-string-salt', options.hashStringSalt,
    '--license-file', options.licenseFile,
  ];
}

/** Whether dbmanager's output shows the licence was imported (POC issue #2: it can succeed without importing it). */
export function licenseImported(output: string): boolean {
  return output.split(/\r?\n/).some((line) => line.trim() === LICENSE_IMPORTED_LINE);
}

/**
 * Repair-AppSettingsJson: the project template substitutes the connection string verbatim, so a single backslash in
 * '(localdb)\MSSQLLocalDB' lands in the JSON as an invalid escape and every consumer rejects the file. Returns whether
 * the file was repaired.
 */
export function repairAppSettingsJson(file: string): boolean {
  const raw = readFileSync(file, 'utf8').replace(/^﻿/, '');
  try {
    JSON.parse(raw);
    return false;
  } catch {
    const repaired = raw.replace(/(?<!\\)\\(?![\\/"bfnrtu])/g, '\\\\');
    JSON.parse(repaired);
    writeTextFile(file, repaired);
    return true;
  }
}

/** Set-Content -Encoding UTF8: the text, the platform newline, no BOM. */
function writeTextFile(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text + os.EOL, 'utf8');
}

/** Copy-TemplateFile: renders {{NAME}} placeholders and writes the result as Set-Content does. */
export async function copyTemplateFile(templatePath: string, destinationPath: string, values: PromptValues = {}): Promise<string> {
  const rendered = await expandPromptTemplateFile(templatePath, { values });
  mkdirSync(path.dirname(destinationPath), { recursive: true });
  await writeFile(destinationPath, rendered + os.EOL, 'utf8');
  return destinationPath;
}

/** .NET CultureInfo's TwoLetterISOLanguageName and EnglishName ("English (United States)"), from Intl. */
export function cultureInfo(culture: string): { twoLetter: string; englishName: string } {
  const locale = new Intl.Locale(culture);
  const languages = new Intl.DisplayNames(['en'], { type: 'language' });
  const regions = new Intl.DisplayNames(['en'], { type: 'region' });
  const language = languages.of(locale.language) ?? locale.language;
  const region = locale.region ? regions.of(locale.region) : undefined;
  return { twoLetter: locale.language, englishName: region ? `${language} (${region})` : language };
}

interface StepContext {
  options: ProvisionOptions;
  workspacePath: string;
  harnessLog: (name: string) => string;
  downgrades: Downgrade[];
  journal: boolean;
  progress: (line: string) => void;
}

function addDowngrade(context: StepContext, capability: string, reason: string, consequence: string): void {
  const entry: Downgrade = { number: context.downgrades.length + 1, capability, reason, consequence };
  context.downgrades.push(entry);
  context.progress(`WARNING: Downgrade ${entry.number}: ${capability} - ${reason}. ${consequence}`);
  if (context.journal) writeJournalEvent(context.options.runDir, 'downgrade', { stageId: '01-foundation', data: { ...entry } });
}

const text = (value: unknown) => psString(value);

/** Provisions the workspace and returns its path and the downgrades step 01 recorded. */
export async function provisionWorkspace(options: ProvisionOptions): Promise<ProvisionResult> {
  const projectName = options.projectName;
  if (!NAME_PATTERN.test(projectName)) throw new Error(`Cannot validate argument on parameter 'ProjectName'. The argument "${projectName}" does not match the "^[A-Z][A-Za-z0-9]{1,20}$" pattern.`);
  const prefix = options.prefix || projectName;
  if (!NAME_PATTERN.test(prefix)) throw new Error(`Cannot validate argument on parameter 'Prefix'. The argument "${prefix}" does not match the "^[A-Z][A-Za-z0-9]{1,20}$" pattern.`);
  if (!existsSync(options.licenseFile) || !statSync(options.licenseFile).isFile()) throw new Error(`Cannot validate argument on parameter 'LicenseFile'. License file not found.`);
  if (/[[\]]/.test(options.workspaceRoot)) throw new Error(`Cannot validate argument on parameter 'WorkspaceRoot'. WorkspaceRoot must not contain square brackets.`);

  const brand = options.brand || projectName;
  const xperienceVersion = options.xperienceVersion;
  const templateVersion = options.templateVersion || xperienceVersion;
  const harnessRoot = options.harnessRoot ?? HARNESS_ROOT;
  const agentResources = path.join(harnessRoot, 'agent-resources');
  const scheme = options.useHttps ? 'https' : 'http';
  const sqlTarget = resolveSqlTarget(options.sqlServer);
  // Fails for the container target (M8) before anything is created.
  sqlDataSource(sqlTarget);

  const timestamp = localTimestamp();
  const slug = convertToSlug(projectName);
  const workspacePath = path.resolve(options.workspaceRoot, `${slug}-${timestamp}`);
  const databaseName = `Xbyk.${projectName}.${timestamp}`;
  const licenseFile = path.resolve(options.licenseFile);
  const projectFolderName = `${projectName}.Web`;
  const solutionFileName = `${projectName}.slnx`;

  if (existsSync(workspacePath)) throw new Error(`Workspace already exists: ${workspacePath}; refusing to replace it.`);
  const context: StepContext = {
    options,
    workspacePath,
    harnessLog: (name) => path.join(workspacePath, '.harness', name),
    downgrades: [],
    journal: options.journal !== false && Boolean(options.runDir),
    progress: options.onProgress ?? (() => {}),
  };
  const step = (line: string) => context.progress(`\n=== ${line}`);

  step(`Creating workspace ${workspacePath}`);
  mkdirSync(workspacePath, { recursive: true });
  const projectPath = path.join(workspacePath, projectFolderName);
  const secret = newWorkspaceSecret();
  const redact = [secret.AdminPassword, secret.HashStringSalt, secret.ManagementApiSecret, ...sqlSecrets(sqlTarget)];
  const native = (command: string, args: string[], cwd: string, log: string, extra: { env?: Record<string, string>; timeoutMs?: number } = {}): Promise<RunNativeResult> =>
    runNative(command, args, { cwd, logFile: context.harnessLog(log), env: extra.env, timeoutMs: extra.timeoutMs, redact });

  try {
    // ---------------------------------------------------------------- SQL target ---
    await prepareSqlTarget(sqlTarget, { logFile: context.harnessLog('sql-target.log'), cwd: workspacePath });

    // ---------------------------------------------------------------- 1. templates ---
    step(`Ensuring Kentico.Xperience.Templates ${templateVersion}`);
    const listed = await native('dotnet', ['new', 'uninstall'], workspacePath, 'templates.log');
    if (installedTemplateVersion(`${listed.stdout}\n${listed.stderr}`) !== templateVersion) {
      // The '<package>::<version>' form is deprecated; '@' is the current syntax.
      const install = await native('dotnet', ['new', 'install', `Kentico.Xperience.Templates@${templateVersion}`], workspacePath, 'templates-install.log');
      assertExitCode(install, `dotnet new install Kentico.Xperience.Templates@${templateVersion}`);
    } else {
      context.progress(`Templates ${templateVersion} already installed.`);
    }

    // ----------------------------------------------------------------- 2. scaffold ---
    step(`Scaffolding ${projectFolderName}`);
    const connectionString = appConnectionString(sqlTarget, databaseName);
    // What appsettings.json (committed) carries: a SQL password stays in appsettings.Development.json only.
    const committedConnectionString = sqlSecrets(sqlTarget).reduce((current, value) => current.split(value).join('***'), connectionString);
    // Pre-escaping keeps the emitted appsettings.json valid JSON.
    const jsonEscaped = (value: string) => quoteJson(value).slice(1, -1);
    // --allow-scripts defaults to Prompt, which hangs unattended; 'No' blocks the template's own post action and makes
    // dotnet new exit 104 with the files already written, so the exit code is checked against the files.
    const scaffold = await native('dotnet', [
      'new', 'kentico-xperience-mvc', '-n', projectFolderName, '-o', projectPath, '--framework', 'net10.0',
      '--hash-string-salt', secret.HashStringSalt,
      '--connection-string', jsonEscaped(committedConnectionString),
      '--allow-scripts', 'No',
    ], workspacePath, 'scaffold.log');
    const csprojPath = path.join(projectPath, `${projectFolderName}.csproj`);
    if (!existsSync(csprojPath)) throw new Error(`dotnet new kentico-xperience-mvc exited ${scaffold.exitCode} and produced no project in ${projectPath}.`);
    if (scaffold.exitCode !== 0 && scaffold.exitCode !== 104) throw new Error(`dotnet new kentico-xperience-mvc exited ${scaffold.exitCode}.`);
    if (repairAppSettingsJson(path.join(projectPath, 'appsettings.json'))) {
      context.progress('Repaired the invalid JSON escape the project template wrote into appsettings.json.');
    }

    // ---------------------------------------------------- 3. solution and packages ---
    step('Writing the solution and central package versions');
    await copyTemplateFile(path.join(agentResources, 'project', 'solution.slnx.template'), path.join(workspacePath, solutionFileName), { PROJECT_NAME: projectName });
    // The template drops Directory.Packages.props inside the project folder, where it would shadow a root one for every
    // project added later (tests, an admin library).
    rmSync(path.join(projectPath, 'Directory.Packages.props'), { force: true });
    await copyTemplateFile(path.join(agentResources, 'project', 'Directory.Packages.props.template'), path.join(workspacePath, 'Directory.Packages.props'), { XPERIENCE_VERSION: xperienceVersion, SECURITY_PINS: securityPinsFor(xperienceVersion) });
    addManagementApiReference(csprojPath);
    addAssetPublishItem(csprojPath);

    // ------------------------------------------------------- 4. tools and database ---
    step(`Provisioning database ${databaseName} on ${redactedSqlServer(options.sqlServer)}`);
    assertExitCode(await native('dotnet', ['tool', 'restore'], projectPath, 'tool-restore.log'), `dotnet tool restore in ${projectPath}`);
    const dbmanager = await native('dotnet', ['kentico-xperience-dbmanager', '--', ...dbManagerArguments({
      serverArguments: dbManagerServerArguments(sqlTarget),
      databaseName,
      adminPassword: secret.AdminPassword,
      hashStringSalt: secret.HashStringSalt,
      licenseFile,
    })], projectPath, 'dbmanager.log', { timeoutMs: 30 * 60_000 });
    assertExitCode(dbmanager, `dotnet kentico-xperience-dbmanager -s ${redactedSqlServer(options.sqlServer)} -d ${databaseName}`);
    if (!licenseImported(dbmanager.stdout)) {
      throw new Error(
        `dotnet kentico-xperience-dbmanager created ${databaseName} but did not import the licence (no "${LICENSE_IMPORTED_LINE}" line in its output), ` +
          `so the site would refuse every request. See ${dbmanager.logPath}.`,
      );
    }

    // ---------------------------------------------------------------- 5-6. ports ---
    step('Reserving ports');
    const primaryPort = await newTcpPortReservation();
    const secondaryPort = await newTcpPortReservation();
    const primaryOrigin = `${scheme}://localhost:${primaryPort}`;
    const secondaryOrigin = `${scheme}://localhost:${secondaryPort}`;
    const bindingUrls = `${primaryOrigin};${secondaryOrigin}`;
    const healthUrl = siteHealthUrl(primaryOrigin);
    context.progress(`  primary   ${primaryOrigin}`);
    context.progress(`  secondary ${secondaryOrigin} (reserved for the second channel)`);

    // From here on the workspace owns a database, so the record it is dropped by must exist before anything else fails.
    const workspaceInfo: Record<string, unknown> = {
      schemaVersion: 1,
      stage: '01-foundation',
      projectName,
      prefix,
      brand,
      createdAt: roundTripTimestamp(),
      timestamp,
      workspacePath,
      projectPath: projectFolderName,
      solutionPath: solutionFileName,
      sqlServer: redactedSqlServer(options.sqlServer),
      databaseName,
      adminUserName: secret.AdminUserName,
      licenseFile,
      xperienceVersion,
      templateVersion,
      primaryLanguage: options.primaryLanguage,
      scheme,
      ports: { primary: primaryPort, secondary: secondaryPort },
      origins: { primary: primaryOrigin, secondary: secondaryOrigin },
      bindingUrls,
      healthUrl,
      harnessRoot,
      runPath: options.runDir || null,
      npmInstalled: false,
      bootCheck: null,
      websiteChannel: null,
      gitTags: [],
      downgrades: [],
    };
    await saveWorkspaceInfo(workspacePath, workspaceInfo);
    const storedSecret: Record<string, unknown> = { ...secret };
    if (sqlSecrets(sqlTarget).length > 0) storedSecret.SqlConnectionString = options.sqlServer;
    await saveWorkspaceSecret(workspacePath, storedSecret);

    // ------------------------------------------------- 5. Program.cs and config ---
    step('Writing Program.cs, app settings and launch settings');
    await copyTemplateFile(path.join(agentResources, 'project', 'Program.cs.template'), path.join(projectPath, 'Program.cs'), {
      USE_SSL: options.useHttps ? 'true' : 'false',
      PROJECT_NAME: projectName,
    });
    await copyTemplateFile(path.join(agentResources, 'project', 'SiteAccess.cs.template'), path.join(projectPath, 'Hosting', 'SiteAccess.cs'), { PROJECT_NAME: projectName });

    const appSettingsPath = path.join(projectPath, 'appsettings.json');
    const appSettings = parseJson(readFileSync(appSettingsPath, 'utf8').replace(/^﻿/, ''), { preserveNumbers: true }) as Record<string, unknown>;
    delete appSettings.CMSHashStringSalt;
    const connectionStrings = appSettings.ConnectionStrings;
    if (!isPlainObject(connectionStrings)) throw new Error(`${appSettingsPath} has no ConnectionStrings section.`);
    connectionStrings.CMSConnectionString = committedConnectionString;
    await writeFile(appSettingsPath, toPsJson(appSettings) + os.EOL, 'utf8');

    await copyTemplateFile(path.join(agentResources, 'project', 'appsettings.Development.json.template'), path.join(projectPath, 'appsettings.Development.json'), {
      HASH_STRING_SALT: secret.HashStringSalt,
      CONNECTION_STRING: jsonEscaped(connectionString),
      MANAGEMENT_API_SECRET: secret.ManagementApiSecret,
    });
    copyFileSync(path.join(agentResources, 'project', 'appsettings.Development.json.example'), path.join(projectPath, 'appsettings.Development.json.example'));
    await copyTemplateFile(path.join(agentResources, 'project', 'launchSettings.json.template'), path.join(projectPath, 'Properties', 'launchSettings.json'), {
      PROJECT_NAME: projectName,
      BINDING_URLS: bindingUrls,
    });
    mkdirSync(path.join(projectPath, 'App_Data', 'UploadedAssets'), { recursive: true });
    mkdirSync(path.join(projectPath, 'Assets', 'css'), { recursive: true });

    // ------------------------------------------------------- 7. agent resources ---
    step('Writing agent resources');
    const pitfallsPart = path.join(agentResources, 'CLAUDE.pitfalls.md.part');
    const pitfallsSource = existsSync(pitfallsPart) ? pitfallsPart : path.join(agentResources, 'CLAUDE.pitfalls.fallback.md');
    // The pitfalls part carries placeholders of its own and is substituted INTO the CLAUDE.md template, so it is
    // rendered first; one pass over a value map cannot fill a placeholder it just inserted.
    const pitfalls = dotnetTrim(await expandPromptTemplateFile(pitfallsSource, { values: { PREFIX: prefix, PROJECT_NAME: projectName, PROJECT_SLUG: slug, BRAND: brand } }));
    await copyTemplateFile(path.join(agentResources, 'CLAUDE.md.template'), path.join(workspacePath, 'CLAUDE.md'), {
      PROJECT_NAME: projectName,
      PROJECT_SLUG: slug,
      PREFIX: prefix,
      BRAND: brand,
      XPERIENCE_VERSION: xperienceVersion,
      PRIMARY_ORIGIN: primaryOrigin,
      BINDING_URLS: bindingUrls,
      HEALTH_URL: healthUrl,
      CHANNEL_SUMMARY: `one website channel on ${primaryOrigin} (${options.primaryLanguage}); ${secondaryOrigin} is reserved for a second channel.`,
      PITFALLS: pitfalls,
    });

    const mcpTemplate = readFileSync(path.join(agentResources, 'mcp.json.template'), 'utf8').replace(/^﻿/, '');
    const mcpObject = parseJson(mcpTemplate.split('{{MANAGEMENT_API_URL}}').join(`${primaryOrigin}/kentico-api/management`), { preserveNumbers: true }) as Record<string, unknown>;
    const mcpServers = mcpObject.mcpServers as Record<string, unknown>;
    // F-01: the http Docs MCP is OAuth-gated and fails silently. Only add it when the machine has no working Kentico
    // Docs connector, and never pass --strict-mcp-config to a builder, which would hide the connector that does work.
    const machineMcp = await listMcpServers(harnessRoot, context.harnessLog('mcp-list-machine.log'));
    const connectedDocs = [...machineMcp.entries()].filter(([name, state]) => /kentico.*docs|docs.*kentico/i.test(name) && state === 'connected').map(([name]) => name);
    if (connectedDocs.length === 0) {
      mcpServers['kentico-docs-mcp'] = { type: 'http', url: 'https://docs.kentico.com/mcp' };
      addDowngrade(context, 'Kentico Docs MCP', 'no connected Kentico Docs connector on this machine',
        'An http entry was written into .mcp.json; it is OAuth-gated and must be authorized in the client before it answers.');
    } else {
      context.progress(`  Docs MCP available from the client: ${connectedDocs.join(', ')}`);
    }
    await writeJsonFile(path.join(workspacePath, '.mcp.json'), mcpObject);
    // A .mcp.json server is "Pending approval" until somebody trusts the workspace interactively, and a workspace
    // nobody has opened never gets trusted. Headless sessions receive the same servers through --mcp-config.
    await writeJsonFile(path.join(workspacePath, '.harness', 'mcp-servers.json'), mcpObject);

    const settings = parseJson(readFileSync(path.join(agentResources, 'settings.json.template'), 'utf8').replace(/^﻿/, ''), { preserveNumbers: true }) as Record<string, unknown>;
    settings.enabledMcpjsonServers = Object.keys(mcpServers);
    await writeJsonFile(path.join(workspacePath, '.claude', 'settings.json'), settings);

    const skillPath = path.join(workspacePath, '.claude', 'skills', 'design-conventions', 'SKILL.md');
    mkdirSync(path.dirname(skillPath), { recursive: true });
    const designConventions = findDesignConventions(options.designConventionsDir);
    if (designConventions) {
      copyFileSync(designConventions, skillPath);
    } else {
      await copyTemplateFile(path.join(agentResources, 'skills', 'design-conventions', 'SKILL.md.template'), skillPath, { BRAND: brand, PROJECT_NAME: projectName });
      addDowngrade(context, 'design-conventions skill', 'ingest produced none',
        'A fallback skill was written that points at build_resources/html_design; its token lines are substitutions, not extracted values.');
    }

    // ---------------------------------------------------- 10. tools and scripts ---
    step('Writing site tools and workspace scripts');
    mkdirSync(path.join(workspacePath, 'tools', 'modules'), { recursive: true });
    for (const moduleName of ['utils.psm1', 'site.psm1']) {
      copyFileSync(path.join(agentResources, 'project', 'tools', 'modules', moduleName), path.join(workspacePath, 'tools', 'modules', moduleName));
    }
    for (const toolName of ['Start-Site.ps1', 'Stop-Site.ps1', 'Restart-Site.ps1', 'Get-SiteStatus.ps1', 'Invoke-ManagementApi.ps1']) {
      await copyTemplateFile(path.join(agentResources, 'project', 'tools', toolName), path.join(workspacePath, 'tools', toolName), { PROJECT_NAME: projectName });
    }
    for (const scriptName of ['regen-models.ps1', 'verify.ps1']) {
      await copyTemplateFile(path.join(agentResources, 'project', 'scripts', scriptName), path.join(workspacePath, 'scripts', scriptName), { PROJECT_NAME: projectName, PREFIX: prefix });
    }

    // -------------------------------------------------------- 9. front-end tools ---
    step('Writing the front-end toolchain');
    await copyTemplateFile(path.join(agentResources, 'project', 'package.json'), path.join(workspacePath, 'package.json'), { PROJECT_NAME: projectName, PROJECT_SLUG: slug });
    await copyTemplateFile(path.join(agentResources, 'project', 'playwright.config.ts'), path.join(workspacePath, 'playwright.config.ts'), { HEALTH_URL: healthUrl, BINDING_URLS: bindingUrls });
    mkdirSync(path.join(workspacePath, 'tests', 'e2e'), { recursive: true });
    copyFileSync(path.join(agentResources, 'project', 'run-axe-cli.mjs'), path.join(workspacePath, 'tests', 'e2e', 'run-axe-cli.mjs'));

    let npmInstalled = false;
    if (!options.skipNpmInstall) {
      const npm = await native('npm', ['install'], workspacePath, 'npm-install.log', { timeoutMs: 20 * 60_000 });
      if (npm.exitCode !== 0) {
        addDowngrade(context, 'npm toolchain', `npm install exited ${npm.exitCode}`, 'The e2e and a11y gates will report as not runnable until npm install succeeds.');
      } else {
        npmInstalled = true;
        if (!options.skipPlaywrightBrowser) {
          const browser = await native('npx', ['playwright', 'install', 'chromium'], workspacePath, 'playwright-install.log', { timeoutMs: 20 * 60_000 });
          if (browser.exitCode !== 0) {
            addDowngrade(context, 'Playwright browser', `playwright install chromium exited ${browser.exitCode}`, 'The e2e and a11y gates cannot drive a browser until it is installed.');
          }
        }
      }
    }

    // ---------------------------------------------------------- build_resources ---
    if (options.buildResourcesPath) {
      const buildResources = path.resolve(options.buildResourcesPath);
      step(`Mounting stage inputs at ${path.join(workspacePath, 'build_resources')}`);
      await linkBuildResources({ workspacePath, buildResourcesPath: buildResources });
      const assets = path.join(buildResources, 'html_design', 'assets');
      // The Management API uploads assets by server-local path, so they have to be inside the app.
      if (existsSync(assets) && statSync(assets).isDirectory()) copyFolderInto(assets, path.join(projectPath, 'App_Data', 'UploadedAssets'));
    }

    // ----------------------------------------------------------- 11. git + build ---
    step('Initializing the workspace repository');
    copyFileSync(path.join(agentResources, 'project', 'gitignore.template'), path.join(workspacePath, '.gitignore'));
    copyFileSync(path.join(agentResources, 'project', 'gitattributes.template'), path.join(workspacePath, '.gitattributes'));
    assertExitCode(await native('git', ['init', '--initial-branch=main'], workspacePath, 'git-init.log'), `git init in ${workspacePath}`);
    await native('git', ['config', 'core.longpaths', 'true'], workspacePath, 'git-config.log');
    await native('git', ['config', 'user.name', 'XbyK foundation build'], workspacePath, 'git-config.log');
    await native('git', ['config', 'user.email', 'foundation-build@localhost'], workspacePath, 'git-config.log');

    step(`Building ${solutionFileName}`);
    const build = await native('dotnet', ['build', solutionFileName], workspacePath, 'build.log', { timeoutMs: 30 * 60_000 });
    if (build.exitCode !== 0) throw new Error(`dotnet build ${solutionFileName} failed (exit ${build.exitCode}). See ${build.logPath}.`);

    step(`Booting the site (${bindingUrls})`);
    // Kestrel cannot bind a port this process still holds a listener on.
    await clearTcpPortReservation();
    const siteStatus = await startSite(workspacePath, { timeoutSeconds: 300 });
    workspaceInfo.bootCheck = { url: siteStatus.healthUrl, passed: siteStatus.healthy, at: roundTripTimestamp() };

    // --------------------------------------------------- 8. management API probe ---
    step('Probing the Management API');
    const websiteChannel = await setUpWebsiteChannel(context, {
      apiBase: `${primaryOrigin}/kentico-api/management`,
      secret: secret.ManagementApiSecret,
      prefix,
      brand,
      primaryLanguage: options.primaryLanguage,
      primaryPort,
    });

    // --------------------------------------------------------------- mcp gate ---
    step('Checking MCP servers from the workspace');
    const workspaceMcp = await listMcpServers(workspacePath, context.harnessLog('mcp-list.log'), { MANAGEMENT_API_SECRET: secret.ManagementApiSecret });
    for (const name of ['xperience-management-mcp']) {
      const state = workspaceMcp.get(name) ?? 'absent';
      context.progress(`  ${name} in claude mcp list: ${state}`);
      if (state === 'absent') {
        addDowngrade(context, `MCP server ${name}`, 'claude mcp list does not see it at all', 'Check .mcp.json; the stage mcp gate blocks on a server that offers no tools.');
      }
    }
    // What actually matters is whether the server hands a session tools; a listing state does not say.
    const probe = await testMcpStdioServer('npx', ['@kentico/management-api-mcp@latest'], {
      cwd: workspacePath,
      timeoutSeconds: 180,
      env: { MANAGEMENT_API_URL: `${primaryOrigin}/kentico-api/management`, MANAGEMENT_API_SECRET: secret.ManagementApiSecret },
    });
    if (probe.toolNames.length > 0) {
      context.progress(`  Management MCP handshake: ${probe.toolNames.length} tool(s).`);
    } else {
      addDowngrade(context, 'Management MCP tools', `the MCP handshake returned no tools (${probe.error ?? ''})`,
        'A builder session would do content work by hand; this is the benchmark failure mode and the stage mcp gate blocks on it.');
    }

    // ---------------------------------------------------------------- 11. commit ---
    step('Committing the foundation scaffold');
    workspaceInfo.npmInstalled = npmInstalled;
    workspaceInfo.websiteChannel = websiteChannel;
    workspaceInfo.downgrades = context.downgrades.map((entry) => ({ ...entry }));
    workspaceInfo.gitTags = ['stage-01-green'];
    await saveWorkspaceInfo(workspacePath, workspaceInfo);

    assertExitCode(await native('git', ['add', '-A'], workspacePath, 'git-add.log'), `git add -A in ${workspacePath}`);
    const leaks = await scanStagedDiff(workspacePath, {
      adminPassword: secret.AdminPassword,
      hashStringSalt: secret.HashStringSalt,
      managementApiSecret: secret.ManagementApiSecret,
      ...Object.fromEntries(sqlSecrets(sqlTarget).map((value) => ['sqlPassword', value])),
    }, licenseFile);
    if (leaks.length > 0) throw new Error(`Refusing to commit: the staged diff carries generated secrets (${leaks.length} occurrence(s): ${leaks.join('; ')}).`);
    assertExitCode(await native('git', ['commit', '-q', '-m', 'chore: foundation scaffold (stage 01)'], workspacePath, 'git-commit.log'), `git commit in ${workspacePath}`);
    assertExitCode(await native('git', ['tag', '-f', 'stage-01-green'], workspacePath, 'git-tag.log'), `git tag stage-01-green in ${workspacePath}`);

    if (context.journal) {
      writeJournalEvent(options.runDir, 'checkpoint', {
        stageId: '01-foundation',
        data: { outcome: 'green', workspacePath, tag: 'stage-01-green', downgrades: context.downgrades.length },
      });
    }

    context.progress(`\nWorkspace ready: ${workspacePath}`);
    context.progress(`  database   ${databaseName} on ${redactedSqlServer(options.sqlServer)}`);
    context.progress(`  origins    ${bindingUrls}`);
    context.progress(`  health     ${healthUrl}`);
    context.progress(`  downgrades ${context.downgrades.length}`);
    return { workspacePath, downgrades: context.downgrades, journaled: context.journal, databaseName };
  } catch (error) {
    // The run's finally stopped the site in the POC; a failed step 01 must not leave it holding its ports either.
    await clearTcpPortReservation();
    if (hasSiteRecord(workspacePath)) await stopSite(workspacePath).catch(() => {});
    throw error;
  }
}

/** The design-conventions SKILL.md: the folder's own SKILL.md, or its agent-resources/design-conventions/SKILL.md. */
function findDesignConventions(folder: string | undefined): string | null {
  if (!folder) return null;
  for (const candidate of [folder, path.join(folder, 'SKILL.md'), path.join(folder, 'agent-resources', 'design-conventions', 'SKILL.md')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** `claude mcp list` in a folder; no CLI on PATH reads as an empty listing. */
async function listMcpServers(cwd: string, logFile: string, env?: Record<string, string>): Promise<McpServerStates> {
  if (!findExecutable('claude')) return new McpServerStates();
  const run = await runNative('claude', ['mcp', 'list'], { cwd, logFile, env, timeoutMs: 5 * 60_000 });
  return parseMcpListOutput(`${run.stdout}\n${run.stderr}`);
}

interface ChannelOptions {
  apiBase: string;
  secret: string;
  prefix: string;
  brand: string;
  primaryLanguage: string;
  primaryPort: number;
}

/**
 * Step 01's Management API work: is the OpenAPI document reachable, is the secret accepted, create the website channel
 * with the run's primary language, widen its root scope (F-12). Returns the workspace record's websiteChannel.
 */
async function setUpWebsiteChannel(context: StepContext, options: ChannelOptions): Promise<Record<string, unknown>> {
  const { apiBase } = options;
  const headers = { Authorization: `Bearer ${options.secret}`, Accept: 'application/json' };
  const capability: Record<string, unknown> = { openApiReachable: false, secretAccepted: false, channelPaths: [], created: false, channelId: null };

  try {
    const openApi = await restRequest(`${apiBase}/v1/openapi.json`, { timeoutMs: 30_000 });
    const paths = getPropertyValue(openApi, 'paths');
    if (!isPlainObject(paths)) throw new Error("The property 'paths' cannot be found on this object. Verify that the property exists.");
    capability.openApiReachable = true;
    const channelShaped = Object.entries(paths).filter(([name]) => /channel/i.test(name));
    capability.channelPaths = channelShaped.map(([name, operations]) => `${name}: ${(isPlainObject(operations) ? Object.keys(operations) : []).sort(compareText).join(',')}`);
    await writeJsonFile(path.join(context.workspacePath, '.harness', 'management-openapi-channels.json'), capability.channelPaths);
    context.progress(`  OpenAPI: ${Object.keys(paths).length} paths, ${channelShaped.length} channel-shaped.`);
  } catch (error) {
    addDowngrade(context, 'Management API OpenAPI document', `not reachable at ${apiBase}/v1/openapi.json (${error instanceof Error ? error.message : String(error)})`,
      'The Management MCP will have no tools; stage 02 must do content work through the admin UI or the REST wrapper.');
  }

  if (capability.openApiReachable) {
    try {
      await restRequest(`${apiBase}/v1/content-types`, { headers, timeoutMs: 30_000 });
      capability.secretAccepted = true;
      context.progress('  Management API accepted the workspace secret.');
    } catch (error) {
      addDowngrade(context, 'Management API authentication', `the API rejected the workspace secret (HTTP ${error instanceof HttpStatusError ? error.status : ''})`,
        'The Management MCP will authenticate against nothing; check ManagementApi:Secret in appsettings.Development.json.');
    }
  }

  // The OpenAPI paths are relative to a server base that already carries /v1.
  const createPath = psArray(capability.channelPaths).map(text).find((entry) => /^\/(v1\/)?channels:.*\bpost\b/i.test(entry));
  if (capability.secretAccepted && createPath) {
    const codeName = `${options.prefix}Web`;
    capability.codeName = codeName;
    try {
      const languages = psArray(getPropertyValue(await restRequest(`${apiBase}/v1/languages`, { headers, timeoutMs: 30_000 }), 'items'));
      let language: unknown = languages.find((item) => psEquals(getPropertyValue(item, 'cultureFormat'), options.primaryLanguage));
      if (!language) language = await newPrimaryLanguage(context, options, languages, headers);
      if (!language) language = languages.find((item) => psTruthy(getPropertyValue(item, 'isDefault')));
      if (!language) throw new Error('the instance reports no languages, so no primary language can be assigned');
      const cultureFormat = text(getPropertyValue(language, 'cultureFormat'));
      await setLanguageFlag(context, apiBase, headers, language);
      if (!psEquals(cultureFormat, options.primaryLanguage)) {
        addDowngrade(context, `primary language ${options.primaryLanguage}`, `the instance only has ${cultureFormat}`,
          `The channel was created with ${cultureFormat}; stage 02 must add ${options.primaryLanguage} and repoint the channel.`);
      }
      // $type must be the FIRST property: the API deserializes a polymorphic channel request and rejects a payload
      // whose discriminator comes later ("must specify a type discriminator").
      const body = {
        $type: 'Website',
        name: codeName,
        displayName: `${options.brand} web`,
        channelSize: 'Standard',
        primaryLanguageId: getPropertyValue(language, 'id'),
        domain: `localhost:${options.primaryPort}`,
      };
      const created = await restRequest(`${apiBase}/v1/channels`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: toPsJson(body),
        timeoutMs: 60_000,
      });
      capability.created = true;
      capability.channelId = getPropertyValue(created, 'id');
      capability.primaryLanguageId = getPropertyValue(language, 'id');
      capability.primaryLanguage = cultureFormat;
      context.progress(`  Website channel ${codeName} created (id ${text(capability.channelId)}).`);
    } catch (error) {
      addDowngrade(context, 'website channel creation in step 01', `POST /v1/channels failed: ${restErrorText(error)}`,
        'Stage 02 must create the website channel and widen its root scope itself (F-12).');
    }
  } else if (capability.openApiReachable && !capability.secretAccepted) {
    // The POC reported a rejected secret as a missing operation (Kentico/xbyk-foundation-poc#10 item 6).
    addDowngrade(context, 'website channel creation in step 01', 'the Management API rejected the workspace secret, so no channel could be created',
      'Stage 02 must create the website channel and widen its root scope itself (F-12).');
  } else if (capability.openApiReachable) {
    addDowngrade(context, 'website channel creation in step 01', 'the Management API exposes no channel create operation',
      'Stage 02 must create the website channel and widen its root scope itself (F-12).');
  }

  if (capability.created) {
    // F-12: a new website channel's root scope is created with includeChildren false and an empty allowed-content-type
    // list, and every page creation under it fails silently until it is widened.
    try {
      const scope = await restRequest(`${apiBase}/v1/channels/${text(capability.channelId)}/scopes`, { headers, timeoutMs: 30_000 });
      const scopeId = getPropertyValue(scope, 'id');
      if (psTruthy(scopeId)) {
        // RFC 7396 merge patch: the API answers 415 to plain application/json here.
        await restRequest(`${apiBase}/v1/channels/${text(capability.channelId)}/scopes/${text(scopeId)}`, {
          method: 'PATCH',
          headers: { ...headers, 'Content-Type': 'application/merge-patch+json' },
          body: toPsJson({ includeChildren: true, allowedContentTypes: null }),
          timeoutMs: 30_000,
        });
        capability.rootScopeWidened = true;
        capability.rootScopeId = scopeId;
        context.progress('  Root scope widened (includeChildren, no content-type restriction).');
      }
    } catch (error) {
      addDowngrade(context, 'widened channel root scope', `PATCH of the root scope failed: ${restErrorText(error)}`,
        'Stage 02 must widen the root scope before it creates any page (F-12).');
    }
  }
  return capability;
}

/**
 * Gives a content language its flag icon when it has none: without one the admin's language
 * dropdowns show two letters where a flag belongs. Best effort: a failure is a downgrade the builder prompts repair.
 */
async function setLanguageFlag(context: StepContext, apiBase: string, headers: Record<string, string>, language: unknown): Promise<void> {
  const culture = text(getPropertyValue(language, 'cultureFormat'));
  const flag = flagIconFor(culture);
  if (!flag || psTruthy(getPropertyValue(language, 'flagIconName'))) return;
  const id = text(getPropertyValue(language, 'id'));
  try {
    await restRequest(`${apiBase}/v1/languages/${id}`, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/merge-patch+json' },
      body: toPsJson({ flagIconName: flag }),
      timeoutMs: 30_000,
    });
    const after = await restRequest(`${apiBase}/v1/languages/${id}`, { headers, timeoutMs: 30_000 });
    if (!psEquals(text(getPropertyValue(after, 'flagIconName')), flag)) throw new Error('the language still reports no flag');
    context.progress(`  Content language ${culture} flag set to ${flag}.`);
  } catch (error) {
    addDowngrade(context, `flag icon for ${culture}`, `PATCH /v1/languages/${id} failed: ${restErrorText(error)}`,
      `Stage 02 must set the language's flag to ${flag}.`);
  }
}

/**
 * New-PrimaryLanguage: creates the run's primary content language as the instance default when the instance lacks it
 * (the ci-xml gate requires primary and default to coincide). Returns the language record, or null after a downgrade.
 */
async function newPrimaryLanguage(context: StepContext, options: ChannelOptions, existing: unknown[], headers: Record<string, string>): Promise<unknown> {
  const culture = options.primaryLanguage;
  const { apiBase } = options;
  try {
    const info = cultureInfo(culture);
    let codeName = info.twoLetter;
    if (existing.some((item) => psEquals(getPropertyValue(item, 'name'), codeName))) codeName = culture.toLowerCase().replace(/[^a-z0-9]/g, '');
    const body: Record<string, unknown> = { name: codeName, displayName: info.englishName, cultureFormat: culture, isDefault: true };
    const post = () => restRequest(`${apiBase}/v1/languages`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: toPsJson(body), timeoutMs: 60_000 });
    let created: unknown;
    try {
      created = await post();
    } catch {
      body.isDefault = false;
      created = await post();
      await restRequest(`${apiBase}/v1/languages/${text(getPropertyValue(created, 'id'))}`, {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/merge-patch+json' },
        body: '{"isDefault":true}',
        timeoutMs: 60_000,
      });
    }
    const language = await restRequest(`${apiBase}/v1/languages/${text(getPropertyValue(created, 'id'))}`, { headers, timeoutMs: 30_000 });
    const isDefault = psTruthy(getPropertyValue(language, 'isDefault'));
    context.progress(`  Content language ${culture} created as '${codeName}' (id ${text(getPropertyValue(language, 'id'))}, default: ${isDefault ? 'True' : 'False'}).`);
    if (!isDefault) {
      addDowngrade(context, `default language ${culture}`, 'the API kept the previous default language',
        `Stage 02 must make ${culture} the default language or the ci-xml gate reports the primary/default mismatch.`);
    }
    return language;
  } catch (error) {
    addDowngrade(context, `primary language ${culture}`, `POST /v1/languages failed: ${restErrorText(error)}`,
      `The channel was created with the instance default; stage 02 must add ${culture} and repoint the channel.`);
    return null;
  }
}
