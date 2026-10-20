#!/usr/bin/env node
// G0 — static hygiene. The cheapest gate and the first one: it reads files and never starts anything.
//
// Every check here is a defect that has actually happened, in the DevEx experiment or the benchmark,
// and every one of them fails silently at run time if it gets through. See docs/PITFALLS.md.
//
//   node verify/gates/static.mjs --spec <stage-spec.resolved.json> --workspace <path> --out <gate.json>

import path from 'node:path';

import { main, isMain, finding, requirementFor, severityFor } from './lib/gate.mjs';
import { walkFiles, readTextOrNull, relative, hasExtension, webProjectDir, shorten } from './lib/fs.mjs';

const GATE = 'static';

const SECRET_KEY = /secret|password|licen[cs]e|salt|apikey|api_key|token|connectionstring/i;
const PLACEHOLDER = /^(\$\{[^}]+\}|<[^>]+>|\s*|\*+|changeme|todo|replace-me)$/i;

async function sourceFiles(workspace) {
  return walkFiles(workspace, {
    filter: (file) => hasExtension(file, '.cs', '.cshtml', '.razor', '.json', '.ps1', '.mjs', '.js', '.ts', '.csproj', '.props', '.html'),
  });
}

const checks = [
  {
    id: 'appsettings-secrets',
    requirement: 'No secret, password or license literal in a committed appsettings file',
    async run({ workspace, spec }) {
      const files = await walkFiles(workspace, {
        filter: (file) => /appsettings.*\.json$/i.test(path.basename(file)) && !/\.example$/i.test(file),
      });
      const hits = [];
      for (const file of files) {
        if (/appsettings\.Development\.json$/i.test(file)) continue; // gitignored by step 01
        const text = await readTextOrNull(file);
        if (text === null) continue;
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch {
          continue;
        }
        for (const [keyPath, value] of flatten(parsed)) {
          if (typeof value !== 'string' || value.length < 12) continue;
          if (!SECRET_KEY.test(keyPath)) continue;
          if (PLACEHOLDER.test(value)) continue;
          if (/Data Source=|Initial Catalog=/i.test(value) && !/password\s*=/i.test(value)) continue;
          hits.push(`${relative(workspace, file)}: ${keyPath} = ${value.slice(0, 8)}… (${value.length} chars)`);
        }
      }
      return hits.length === 0
        ? []
        : [
            finding({
              requirement: requirementFor(spec, GATE, 'appsettings-secrets', 'No secret, password or license literal in a committed appsettings file'),
              severity: severityFor(spec, GATE, 'appsettings-secrets'),
              evidence: shorten(hits),
              reproduce: `node verify/gates/static.mjs --only appsettings-secrets --spec <spec> --workspace ${workspace}`,
            }),
          ];
    },
  },
  {
    id: 'dotnet-run-urls',
    requirement: 'The site is never started with `dotnet run --urls` (Kentico parses the command line itself)',
    async run({ workspace, spec }) {
      // A mention wrapped in backticks is documentation telling the reader not to do it, not an invocation.
      const hits = await grep(workspace, /(?<!`)dotnet\s+run\b[^`\n\r]*--urls\b/i, await sourceFiles(workspace));
      return hits.length === 0
        ? []
        : [
            finding({
              requirement: requirementFor(spec, GATE, 'dotnet-run-urls', 'The site is never started with `dotnet run --urls`'),
              severity: severityFor(spec, GATE, 'dotnet-run-urls'),
              evidence: `Kentico parses the application's own command line for --kxp-* switches and rejects unknown options with "Option 'urls' is unknown". Use ASPNETCORE_URLS.\n${shorten(hits)}`,
            }),
          ];
    },
  },
  {
    id: 'use-ssl',
    requirement: 'UrlResolveOptions.UseSSL is false exactly when the channel origins are plain HTTP',
    async run({ workspace, spec }) {
      const web = await webProjectDir(workspace, spec.prefix ?? '');
      const program = (await readTextOrNull(path.join(web, 'Program.cs'))) ?? '';
      const origins = (spec.channels ?? []).map((channel) => channel.origin ?? '').filter(Boolean);
      if (origins.length === 0) return [];
      const httpOnly = origins.every((origin) => origin.startsWith('http://'));
      const declaresFalse = /UseSSL\s*=\s*false/i.test(program);
      if (httpOnly && !declaresFalse) {
        return [
          finding({
            requirement: requirementFor(spec, GATE, 'use-ssl', 'UrlResolveOptions.UseSSL is false on an HTTP-only site'),
            severity: severityFor(spec, GATE, 'use-ssl'),
            evidence: `Channel origins are HTTP (${origins.join(', ')}) but Program.cs does not configure UrlResolveOptions with UseSSL = false. Every Page Builder write then fails with "HTTP 500: Page builder discovery request failed".`,
          }),
        ];
      }
      if (!httpOnly && declaresFalse) {
        return [
          finding({
            requirement: requirementFor(spec, GATE, 'use-ssl', 'UrlResolveOptions.UseSSL matches the channel origins'),
            severity: 'minor',
            evidence: `Channel origins include HTTPS (${origins.join(', ')}) while Program.cs sets UseSSL = false.`,
          }),
        ];
      }
      return [];
    },
  },
  {
    id: 'lucene-registration',
    requirement: 'The Lucene package reference and the AddKenticoLucene call exist together',
    async run({ workspace, spec }) {
      const files = await sourceFiles(workspace);
      // Only a PackageReference pulls the package in. A central PackageVersion pin (Directory.Packages.props)
      // or a comment naming the package does not register the module and must not trip this check.
      const referenced = await grep(workspace, /<PackageReference\b[^>]*\bInclude\s*=\s*"Kentico\.Xperience\.Lucene"/i, files.filter((f) => hasExtension(f, '.csproj', '.props')));
      const called = await grep(workspace, /AddKenticoLucene\s*\(/, files.filter((f) => hasExtension(f, '.cs')));
      if (referenced.length > 0 && called.length === 0) {
        return [
          finding({
            requirement: requirementFor(spec, GATE, 'lucene-registration', 'The Lucene package reference and the AddKenticoLucene call exist together'),
            severity: severityFor(spec, GATE, 'lucene-registration'),
            evidence: `The Lucene package is referenced but AddKenticoLucene( is never called. The package registers a module whose installer is resolved at start-up, so the application does not boot: "No service for type ... LuceneModuleInstaller".\n${shorten(referenced)}`,
          }),
        ];
      }
      if (called.length > 0 && referenced.length === 0) {
        return [
          finding({
            requirement: requirementFor(spec, GATE, 'lucene-registration', 'The Lucene package reference and the AddKenticoLucene call exist together'),
            severity: severityFor(spec, GATE, 'lucene-registration'),
            evidence: `AddKenticoLucene( is called but no project references Kentico.Xperience.Lucene.\n${shorten(called)}`,
          }),
        ];
      }
      return [];
    },
  },
  {
    id: 'analyzer-version',
    requirement: 'SetAnalyzerLuceneVersion is set when more than one analyzer is registered',
    async run({ workspace, spec }) {
      const files = (await sourceFiles(workspace)).filter((f) => hasExtension(f, '.cs'));
      const analyzers = await grep(workspace, /RegisterAnalyzer\s*</, files);
      if (analyzers.length < 2) return [];
      const version = await grep(workspace, /SetAnalyzerLuceneVersion\s*\(/, files);
      if (version.length > 0) return [];
      return [
        finding({
          requirement: requirementFor(spec, GATE, 'analyzer-version', 'SetAnalyzerLuceneVersion is set when more than one analyzer is registered'),
          severity: severityFor(spec, GATE, 'analyzer-version'),
          evidence: `${analyzers.length} analyzers are registered and SetAnalyzerLuceneVersion is never called. The library leaves the version at default(LuceneVersion) = LUCENE_30, and several language analyzers do not tokenize under it.\n${shorten(analyzers)}`,
        }),
      ];
    },
  },
  {
    id: 'index-getindex',
    requirement: 'Index provisioning does not call GetIndex(, which caches a negative for ten minutes',
    async run({ workspace, spec }) {
      const files = (await sourceFiles(workspace)).filter((f) => hasExtension(f, '.cs'));
      const provisioning = [];
      for (const file of files) {
        const text = await readTextOrNull(file);
        if (text === null) continue;
        const looksLikeProvisioning = /provision/i.test(path.basename(file)) || /\.AddIndex\s*\(/.test(text);
        if (!looksLikeProvisioning) continue;
        if (/\bGetIndex\s*\(/.test(text)) provisioning.push(relative(workspace, file));
      }
      return provisioning.length === 0
        ? []
        : [
            finding({
              requirement: requirementFor(spec, GATE, 'index-getindex', 'Index provisioning does not call GetIndex('),
              severity: severityFor(spec, GATE, 'index-getindex'),
              evidence: `GetIndex returns default *before* setting its cache dependency, so "does it exist? no -> create it" poisons the cache for ten minutes and the next rebuild fails with "index is not registered". Test existence with GetExistingIndexNames() and query with GetRequiredIndex.\n${shorten(provisioning)}`,
            }),
          ];
    },
  },
  {
    id: 'cdn-script',
    requirement: 'Front-end libraries are vendored, never loaded from a CDN',
    async run({ workspace, spec }) {
      const files = (await walkFiles(workspace, { filter: (f) => hasExtension(f, '.cshtml', '.razor', '.html') })).filter(
        (file) => !relative(workspace, file).startsWith('build_resources/'),
      );
      const hits = await grep(workspace, /<script[^>]*\ssrc\s*=\s*["']https?:\/\//i, files);
      return hits.length === 0
        ? []
        : [
            finding({
              requirement: requirementFor(spec, GATE, 'cdn-script', 'Front-end libraries are vendored, never loaded from a CDN'),
              severity: severityFor(spec, GATE, 'cdn-script'),
              evidence: `A vendored copy under wwwroot/lib/<library>/ with a README recording version, source and licence is the rule.\n${shorten(hits)}`,
            }),
          ];
    },
  },
  {
    id: 'stray-copies',
    requirement: 'No editor-made duplicate files are committed',
    async run({ workspace, spec }) {
      const files = await walkFiles(workspace, {});
      const hits = files
        .map((file) => relative(workspace, file))
        .filter((rel) => !rel.startsWith('build_resources/'))
        .filter((rel) => / copy(\.[^./]+)?$/i.test(path.basename(rel)) || /-copy\.[^./]+$/i.test(path.basename(rel)));
      return hits.length === 0
        ? []
        : [
            finding({
              requirement: requirementFor(spec, GATE, 'stray-copies', 'No editor-made duplicate files are committed'),
              severity: 'minor',
              evidence: shorten(hits),
            }),
          ];
    },
  },
  {
    id: 'codegen-switches',
    requirement: 'Every codegen invocation passes --type and --skip-confirmation',
    async run({ workspace, spec }) {
      const files = await walkFiles(workspace, { filter: (f) => hasExtension(f, '.ps1', '.mjs', '.js', '.md', '.json') });
      const hits = [];
      for (const file of files) {
        const rel = relative(workspace, file);
        if (rel.startsWith('build_resources/') || rel.startsWith('.harness/')) continue;
        const text = await readTextOrNull(file);
        if (text === null) continue;
        for (const line of text.split(/\r?\n/)) {
          if (!/--kxp-codegen/.test(line)) continue;
          // Only invocations count: a `dotnet … --kxp-codegen …` command line, or a quoted argument
          // ('--kxp-codegen' in an argument list). Prose that merely names the switch - in a comment,
          // a parenthesised list or backticks - is documentation, not a codegen run.
          const isInvocation = /\bdotnet\b[^`]*--kxp-codegen/.test(line) || /['"]--kxp-codegen['"]/.test(line);
          if (!isInvocation) continue;
          const missing = [];
          if (!/--type\b/.test(line)) missing.push('--type');
          if (!/--skip-confirmation\b/.test(line)) missing.push('--skip-confirmation');
          if (missing.length > 0) hits.push(`${rel}: missing ${missing.join(' and ')} — ${line.trim().slice(0, 120)}`);
        }
      }
      return hits.length === 0
        ? []
        : [
            finding({
              requirement: requirementFor(spec, GATE, 'codegen-switches', 'Every codegen invocation passes --type and --skip-confirmation'),
              severity: 'minor',
              evidence: `Without --type the generator prints its help and exits 1; without --skip-confirmation it calls Console.ReadKey and throws on redirected stdin. It also prints its errors and still exits 0, so the exit code is not the signal.\n${shorten(hits)}`,
            }),
          ];
    },
  },
  {
    id: 'assembly-discoverable',
    requirement: 'A class library that registers localization resources carries [assembly: AssemblyDiscoverable]',
    async run({ workspace, spec }) {
      const files = (await walkFiles(workspace, { filter: (f) => hasExtension(f, '.cs') })).filter(
        (file) => !relative(workspace, file).startsWith('build_resources/'),
      );
      const registering = new Set();
      for (const file of files) {
        const text = await readTextOrNull(file);
        if (text && /RegisterLocalizationResource/.test(text)) registering.add(projectRootOf(workspace, file));
      }
      if (registering.size === 0) return [];
      const marked = new Set();
      for (const file of files) {
        const text = await readTextOrNull(file);
        if (text && /\[\s*assembly\s*:\s*AssemblyDiscoverable\s*\]/.test(text)) marked.add(projectRootOf(workspace, file));
      }
      const missing = [...registering].filter((project) => !marked.has(project) && !/\.Web$/i.test(project));
      return missing.length === 0
        ? []
        : [
            finding({
              requirement: requirementFor(spec, GATE, 'assembly-discoverable', 'A class library that registers localization resources carries [assembly: AssemblyDiscoverable]'),
              severity: severityFor(spec, GATE, 'assembly-discoverable'),
              evidence: `Xperience only processes registration attributes in assemblies marked that way; the web project gets it from AddKentico and a class library does not. Without it everything builds, every .resx is valid, and not one is ever read — with no warning.\nProjects: ${missing.join(', ')}`,
            }),
          ];
    },
  },
];

function projectRootOf(workspace, file) {
  const rel = relative(workspace, file);
  return rel.split('/')[0];
}

async function grep(workspace, pattern, files) {
  const hits = [];
  for (const file of files) {
    const rel = relative(workspace, file);
    if (rel.startsWith('build_resources/')) continue;
    const text = await readTextOrNull(file);
    if (text === null) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (pattern.test(lines[i])) hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 140)}`);
    }
  }
  return hits;
}

function* flatten(value, prefix = '') {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, entry] of Object.entries(value)) {
      yield* flatten(entry, prefix ? `${prefix}:${key}` : key);
    }
    return;
  }
  yield [prefix, value];
}

export { checks, GATE };

if (isMain(import.meta.url)) {
  await main({ gate: GATE, checks });
}
