// The migration gate (stage 08, packs/kentico.migration): runs the workspace's migrator over every record, twice, and
// checks what it left. The builder writes tools/migrate/run.mjs; this gate is what runs it for the whole site, so a
// fix pass that changes the mapping is re-applied to every page, not only the ones the builder tried.
//
// Checks, each tied to its acceptance item by the item's `check`:
//   migrated()  every record not designed and not a redirect is `migrated` in .harness/migration/ledger.json
//   rerun()     a second --all run creates and updates nothing
//   redirects() each source redirect path answers a redirect to its target
//   tree()      each migrated page sits under its spec parent in the database
//   links()     no route links to a source host for a page this build serves; no link to this site answers 404
//   assets()    no route loads an image or file from a source host
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { getPropertyValue, isPlainObject, psArray, psString } from '../../core/json.ts';
import { roundTripTimestamp } from '../../core/journal.ts';
import { runNative } from '../../core/proc.ts';
import { getTailText } from '../../core/text.ts';
import type { GateFinding, RunBuiltinGate } from '../../pipeline/contracts.ts';
import { runSql, sqlTargetForWorkspace } from '../../platform/sql/index.ts';
import { httpRequest } from '../../workspace/http.ts';
import { readWorkspaceSecret } from '../../workspace/secrets.ts';
import { startSite } from '../../workspace/site.ts';
import { finishGate, gateEnvironment, newGateFinding, newGateResult, readGateSpec, readGateWorkspaceInfo } from './common.ts';

export const MIGRATOR = path.join('tools', 'migrate', 'run.mjs');
export const LEDGER = path.join('.harness', 'migration', 'ledger.json');
const COMMAND = `node ${MIGRATOR.replace(/\\/g, '/')} --all`;

export interface RunSummary {
  created: number;
  updated: number;
  unchanged: number;
  failed: number;
}

/** The last stdout line that parses as the migrator's JSON summary, or null. */
export function runSummaryOf(stdout: string): RunSummary | null {
  for (const line of stdout.split(/\r?\n/).reverse()) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const value = JSON.parse(trimmed) as Record<string, unknown>;
      if (['created', 'updated', 'unchanged', 'failed'].every((key) => typeof value[key] === 'number')) return value as unknown as RunSummary;
    } catch {
      // not the summary
    }
  }
  return null;
}

const pathKey = (urlPath: string) => decodeURI(urlPath).toLowerCase().replace(/\/+$/, '') || '/';

/** Every href and src in a page, as written. */
export function referencesOf(html: string): { attribute: 'href' | 'src'; value: string }[] {
  const references: { attribute: 'href' | 'src'; value: string }[] = [];
  for (const match of html.matchAll(/\s(href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    references.push({ attribute: match[1].toLowerCase() as 'href' | 'src', value: (match[2] ?? match[3] ?? '').replace(/&amp;/g, '&').trim() });
  }
  return references;
}

export interface LinkProblem {
  kind: 'source-link' | 'source-asset' | 'broken';
  page: string;
  target: string;
}

/**
 * The link and asset problems of one rendered route: a reference to a source host whose path this build serves (or
 * any file there), and internal paths to check for a 404 (returned for the caller to request once per site).
 */
export function linkProblemsOf(html: string, pageUrl: string, origin: string, sourceHosts: ReadonlySet<string>, routePaths: ReadonlySet<string>): { problems: LinkProblem[]; internal: string[] } {
  const problems: LinkProblem[] = [];
  const internal: string[] = [];
  const own = new URL(origin).host.toLowerCase();
  for (const { attribute, value } of referencesOf(html)) {
    if (!value || /^(#|mailto:|tel:|javascript:|data:)/i.test(value)) continue;
    let url: URL;
    try {
      url = new URL(value, pageUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol)) continue;
    const host = url.host.toLowerCase();
    if (host !== own && sourceHosts.has(host)) {
      if (attribute === 'src') problems.push({ kind: 'source-asset', page: pageUrl, target: url.href });
      else if (routePaths.has(pathKey(url.pathname))) problems.push({ kind: 'source-link', page: pageUrl, target: url.href });
      continue;
    }
    if (host === own && attribute === 'href') internal.push(url.pathname);
  }
  return { problems, internal };
}

async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

const shorten = (lines: string[], max = 20) => (lines.length > max ? [...lines.slice(0, max), `... and ${lines.length - max} more`] : lines).join('\n');

export const run: RunBuiltinGate = async (context) => {
  const { workspacePath, stageId, logPath } = context;
  const startedAt = roundTripTimestamp();
  const spec = await readGateSpec(context.specPath);
  const findings: GateFinding[] = [];
  const log: string[] = [];
  const migration = getPropertyValue(spec, 'migration');
  if (!isPlainObject(migration)) {
    await writeFile(logPath, 'The spec has no migration block.\n', 'utf8');
    return finishGate(context, newGateResult({ gate: 'migration', stageId, startedAt, command: '(not run)', logPath, findings }));
  }
  const acceptance = psArray(getPropertyValue(spec, 'acceptance', [])).filter((item) => psString(getPropertyValue(item, 'gate')) === 'migration');
  const requirementOf = (check: string, fallback: string) => {
    const match = acceptance.find((item) => psString(getPropertyValue(item, 'check')).startsWith(check));
    return match ? psString(getPropertyValue(match, 'id')) : fallback;
  };
  const finish = async () => {
    await writeFile(logPath, `${log.join('\n')}\n`, 'utf8');
    return finishGate(context, newGateResult({ gate: 'migration', stageId, startedAt, command: COMMAND, logPath, findings }));
  };

  const migratedRequirement = requirementOf('migrated(', 'Every source page outside the slice is migrated');
  if (!existsSync(path.join(workspacePath, MIGRATOR))) {
    findings.push(newGateFinding(migratedRequirement, 'blocker', `${MIGRATOR} does not exist, so nothing migrates the source pages.`, `test -f ${MIGRATOR}`));
    return finish();
  }

  try {
    await startSite(workspacePath, { env: await gateEnvironment(context), timeoutSeconds: 600 });
  } catch (error) {
    findings.push(newGateFinding(migratedRequirement, 'blocker', `The site did not start, so the migration could not run: ${error instanceof Error ? error.message : String(error)}`, 'pwsh -File tools/Restart-Site.ps1'));
    return finish();
  }

  // ---- run it, then run it again: the second pass must find everything in place
  const runOnce = async (label: string) => {
    const result = await runNative(process.execPath, [MIGRATOR, '--all'], { cwd: workspacePath, logFile: `${logPath}.${label}.log`, timeoutMs: 6 * 60 * 60_000 });
    const summary = runSummaryOf(result.stdout);
    log.push(`${label}: exit ${result.exitCode}; ${summary ? JSON.stringify(summary) : 'no summary line'}`);
    return { result, summary };
  };
  const first = await runOnce('run');
  if (!first.summary) {
    findings.push(newGateFinding(migratedRequirement, 'blocker', `${COMMAND} printed no summary line (exit ${first.result.exitCode}):\n${await getTailText(`${logPath}.run.log`, 30)}`, COMMAND));
  }

  // ---- the ledger: every record to migrate is migrated
  const indexFile = path.join(workspacePath, 'build_resources', psString(getPropertyValue(migration, 'index', 'migration/MIGRATION.json')));
  const index = JSON.parse(await readFile(indexFile, 'utf8')) as { records: { id: string; urlPath: string; designed: boolean; redirectTo?: string }[] };
  const designedPaths = new Set(psArray(getPropertyValue(spec, 'routes', [])).filter((route) => !getPropertyValue(route, 'container')).flatMap((route) => Object.values((getPropertyValue(route, 'variants') ?? {}) as Record<string, { path?: string }>).map((v) => pathKey(v.path ?? ''))));
  const toMigrate = index.records.filter((record) => !record.redirectTo && !(record.designed && designedPaths.has(pathKey(record.urlPath))));
  const ledgerFile = path.join(workspacePath, LEDGER);
  const ledger = existsSync(ledgerFile) ? (JSON.parse(await readFile(ledgerFile, 'utf8')) as { records?: Record<string, { status?: string; error?: string }> }) : {};
  const entries = ledger.records ?? {};
  const failed = toMigrate.filter((record) => entries[record.id]?.status !== 'migrated');
  log.push(`ledger: ${toMigrate.length - failed.length} of ${toMigrate.length} migrated`);
  if (failed.length > 0) {
    const byError = new Map<string, string[]>();
    for (const record of failed) {
      const error = (entries[record.id]?.error ?? (entries[record.id] ? `status ${entries[record.id].status}` : 'not in the ledger')).split(/\r?\n/)[0].slice(0, 300);
      byError.set(error, [...(byError.get(error) ?? []), `${record.id} ${record.urlPath}`]);
    }
    const lines = [...byError].sort((a, b) => b[1].length - a[1].length).map(([error, ids]) => `${ids.length} x ${error} (e.g. ${ids.slice(0, 3).join(', ')})`);
    findings.push(newGateFinding(migratedRequirement, 'blocker', `${failed.length} of ${toMigrate.length} records are not migrated:\n${shorten(lines)}`, `node ${MIGRATOR.replace(/\\/g, '/')} --only ${failed.slice(0, 3).map((r) => r.id).join(',')}`));
  } else if (first.summary && first.summary.failed === 0) {
    const second = await runOnce('rerun');
    if (!second.summary || second.summary.created > 0 || second.summary.updated > 0) {
      findings.push(newGateFinding(requirementOf('rerun(', 'Running the migration again changes nothing'), 'blocker',
        second.summary ? `A second ${COMMAND} created ${second.summary.created} and updated ${second.summary.updated}; it must find everything in place.` : `A second ${COMMAND} printed no summary line.`, COMMAND));
    }
  }

  // ---- what the site serves
  const channels = psArray(getPropertyValue(spec, 'channels', []));
  const primary = channels.find((c) => psString(getPropertyValue(c, 'portRole')) === 'primary') ?? channels[0];
  const origin = psString(getPropertyValue(primary, 'origin')).replace(/\/+$/, '');
  const routes = psArray(getPropertyValue(spec, 'routes', []));
  const pagePaths = routes.filter((route) => !getPropertyValue(route, 'container')).flatMap((route) => Object.values((getPropertyValue(route, 'variants') ?? {}) as Record<string, { path?: string }>).map((v) => v.path ?? '')).filter(Boolean);
  const routePaths = new Set(routes.flatMap((route) => Object.values((getPropertyValue(route, 'variants') ?? {}) as Record<string, { path?: string }>).map((v) => pathKey(v.path ?? '/'))));

  const redirectRequirement = requirementOf('redirects(', 'Each source redirect page answers a redirect to its target');
  const redirectProblems: string[] = [];
  for (const redirect of psArray(getPropertyValue(migration, 'redirects', []))) {
    const from = psString(getPropertyValue(redirect, 'from'));
    const to = psString(getPropertyValue(redirect, 'to'));
    try {
      const response = await httpRequest(`${origin}${from}`, { timeoutMs: 60_000, maxRedirects: 0 });
      const location = String(response.headers.location ?? '');
      const target = location ? new URL(location, `${origin}${from}`) : null;
      const expected = new URL(to, `${origin}/`);
      const same = target !== null && (target.host === expected.host || target.host === new URL(origin).host) && pathKey(target.pathname) === pathKey(expected.pathname);
      if (response.status < 300 || response.status >= 400 || !same) redirectProblems.push(`${from}: HTTP ${response.status}${location ? ` to ${location}` : ''}; expected a redirect to ${to}`);
    } catch (error) {
      redirectProblems.push(`${from}: ${(error as Error).message}`);
    }
  }
  if (redirectProblems.length > 0) findings.push(newGateFinding(redirectRequirement, 'blocker', shorten(redirectProblems), `curl -I ${origin}${psString(getPropertyValue(psArray(getPropertyValue(migration, 'redirects', []))[0], 'from'))}`));

  const sourceHosts = new Set(psArray(getPropertyValue(migration, 'sourceHosts', [])).map((host) => psString(host).toLowerCase()));
  const problems: LinkProblem[] = [];
  const internal = new Map<string, string>();
  await mapLimit(pagePaths, 6, async (routePath) => {
    const url = `${origin}${routePath}`;
    try {
      const response = await httpRequest(url, { timeoutMs: 120_000, maxRedirects: 5 });
      if (response.status !== 200) return;
      const result = linkProblemsOf(response.body, url, origin, sourceHosts, routePaths);
      problems.push(...result.problems);
      for (const target of result.internal) if (!internal.has(pathKey(target)) && !routePaths.has(pathKey(target))) internal.set(pathKey(target), url);
    } catch {
      // smoke reports a route that does not answer
    }
  });
  const broken: LinkProblem[] = [];
  await mapLimit([...internal], 6, async ([target, page]) => {
    try {
      const response = await httpRequest(`${origin}${target}`, { timeoutMs: 60_000, maxRedirects: 5 });
      if (response.status === 404) broken.push({ kind: 'broken', page, target });
    } catch {
      // unreachable is not a 404
    }
  });
  log.push(`links: ${pagePaths.length} pages read, ${internal.size} other internal paths checked`);
  const linkLines = [...problems.filter((p) => p.kind === 'source-link'), ...broken].map((p) => `${p.page}: ${p.kind === 'broken' ? `${p.target} answers 404` : `links to ${p.target}, which this build serves`}`);
  if (linkLines.length > 0) findings.push(newGateFinding(requirementOf('links(', 'No page links to the source site for a page this build serves'), 'blocker', `${linkLines.length} link problem(s):\n${shorten([...new Set(linkLines)])}`, `curl ${linkLines[0].split(':')[0]}:${linkLines[0].split(':')[1]}`));
  const assetLines = [...new Set(problems.filter((p) => p.kind === 'source-asset').map((p) => `${p.page}: loads ${p.target}`))];
  if (assetLines.length > 0) findings.push(newGateFinding(requirementOf('assets(', 'No migrated page loads an asset from the source hosts'), 'blocker', `${assetLines.length} source asset reference(s):\n${shorten(assetLines)}`, ''));

  // ---- the tree: each page under its spec parent
  try {
    const info = await readGateWorkspaceInfo(workspacePath);
    const target = sqlTargetForWorkspace(info, await readWorkspaceSecret(workspacePath).catch(() => null));
    const rows = (await runSql(target, `SELECT c.WebPageUrlPath AS Child, pu.WebPageUrlPath AS Parent
FROM CMS_WebPageUrlPath c JOIN CMS_WebPageItem p ON p.WebPageItemID = c.WebPageUrlPathWebPageItemID
LEFT JOIN CMS_WebPageUrlPath pu ON pu.WebPageUrlPathWebPageItemID = p.WebPageItemParentID AND pu.WebPageUrlPathContentLanguageID = c.WebPageUrlPathContentLanguageID AND pu.WebPageUrlPathIsLatest = 1
WHERE c.WebPageUrlPathIsLatest = 1`, { database: psString(info.databaseName), logFile: `${logPath}.sql.log` })).rows;
    const parentOf = new Map(rows.map((row) => [pathKey(`/${psString(row.Child)}`), row.Parent === null || row.Parent === undefined ? null : pathKey(`/${psString(row.Parent)}`)]));
    const byKey = new Map(routes.map((route) => [psString(getPropertyValue(route, 'routeKey')), route]));
    const misplaced: string[] = [];
    for (const record of toMigrate) {
      const route = routes.find((r) => Object.values((getPropertyValue(r, 'variants') ?? {}) as Record<string, { path?: string }>).some((v) => pathKey(v.path ?? '') === pathKey(record.urlPath)));
      if (!route) continue;
      const parentKey = getPropertyValue(route, 'parentRouteKey');
      const parentRoute = parentKey ? byKey.get(psString(parentKey)) : undefined;
      const expected = parentRoute ? pathKey(Object.values((getPropertyValue(parentRoute, 'variants') ?? {}) as Record<string, { path?: string }>)[0]?.path ?? '/') : null;
      const actual = parentOf.get(pathKey(record.urlPath));
      if (actual === undefined) continue; // not created: the ledger finding covers it
      if (actual !== expected) misplaced.push(`${record.urlPath}: under ${actual ?? 'the channel root'}, expected ${expected ?? 'the channel root'}`);
    }
    if (misplaced.length > 0) findings.push(newGateFinding(requirementOf('tree(', 'Every migrated page sits under its parent'), 'blocker', `${misplaced.length} page(s) in the wrong place:\n${shorten(misplaced)}`, 'SELECT WebPageUrlPath FROM CMS_WebPageUrlPath'));
  } catch (error) {
    log.push(`tree: not checked (${(error as Error).message.split('\n')[0]})`);
  }
  return finish();
};
