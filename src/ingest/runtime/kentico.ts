// What a Kentico Xperience 13 live site needs to run from a working copy against a restored database: its connection
// string (an environment variable, never a file), stand-ins for configuration files the source keeps out of version
// control, and the database settings a scrubbed backup leaves blank. KX13 recognises its site by the request's host
// matching the site's presentation URL, so that URL is pointed at the local port.
//
// Every database change records the value it replaced; `kfb ingest stop` puts them back.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { appConnectionString, quoteSqlString, runSql, type SqlTarget } from '../../platform/sql/index.ts';

export interface DatabaseRevert {
  table: string;
  keyColumn: string;
  key: string;
  column: string;
  /** null when the row's value was NULL. */
  previous: string | null;
  /** Extra condition that identifies the row (e.g. SiteID IS NULL). */
  where?: string;
}

export interface RuntimeChange {
  kind: 'feed-removed' | 'project-dropped' | 'package-removed' | 'config-stand-in' | 'database-setting' | 'repair' | 'frontend-build';
  target: string;
  detail: string;
}

/** Configuration files the web project loads as required (`AddJsonFile("x.json", false)` / `optional: false`). */
export async function requiredJsonFiles(projectDir: string): Promise<string[]> {
  const names = new Set<string>();
  for (const file of ['Program.cs', 'Startup.cs']) {
    const full = path.join(projectDir, file);
    if (!existsSync(full)) continue;
    const text = await readFile(full, 'utf8');
    for (const m of text.matchAll(/AddJsonFile\(\s*"([^"{}]+\.json)"\s*,\s*(?:optional\s*:\s*)?false\b/g)) names.add(m[1]);
  }
  return [...names];
}

/** Writes `{}` for every required configuration file the working copy lacks. */
export async function standInConfigFiles(projectDir: string, relativeProjectDir: string): Promise<RuntimeChange[]> {
  const changes: RuntimeChange[] = [];
  for (const name of await requiredJsonFiles(projectDir)) {
    const file = path.join(projectDir, name);
    if (existsSync(file)) continue;
    await writeFile(file, '{}\n', 'utf8');
    changes.push({ kind: 'config-stand-in', target: `${relativeProjectDir}/${name}`, detail: 'required at startup and kept out of the source\'s version control; an empty stand-in (values come from the environment)' });
  }
  return changes;
}

/** The connection string name the site reads (ConnectionStrings:<name>), from its configuration; CMSConnectionString by default. */
export async function connectionStringName(projectDir: string): Promise<string> {
  for (const file of ['appsettings.json', 'connectionstring.json', 'connectionstring.CI.json']) {
    const full = path.join(projectDir, file);
    if (!existsSync(full)) continue;
    try {
      const names = Object.keys((JSON.parse((await readFile(full, 'utf8')).replace(/^﻿/, '')) as { ConnectionStrings?: Record<string, unknown> }).ConnectionStrings ?? {});
      if (names.length > 0) return names[0];
    } catch {
      // not JSON the site can read either
    }
  }
  return 'CMSConnectionString';
}

export interface KenticoDatabaseOptions {
  target: SqlTarget;
  database: string;
  /** The site's code name; the first site when there is one. */
  site?: string;
  url: string;
  query?: (sql: string) => Promise<Record<string, unknown>[]>;
}

/**
 * The database settings a KX13 live site needs to answer locally: a JWT token key when the backup carries none
 * (13.0.x reads it from the settings table, and a scrubbed backup empties it), and the presentation URL of the site.
 */
export async function prepareKenticoDatabase(options: KenticoDatabaseOptions): Promise<{ changes: RuntimeChange[]; reverts: DatabaseRevert[] }> {
  const query = options.query ?? (async (sql: string) => (await runSql(options.target, sql, { database: options.database })).rows);
  const changes: RuntimeChange[] = [];
  const reverts: DatabaseRevert[] = [];
  const jwt = await query(`SELECT KeyValue FROM CMS_SettingsKey WHERE KeyName = 'CMSJwtTokenEncryptionKey' AND SiteID IS NULL`);
  if (jwt.length > 0 && !String(jwt[0].KeyValue ?? '').trim()) {
    const previous = jwt[0].KeyValue === null || jwt[0].KeyValue === undefined ? null : String(jwt[0].KeyValue);
    await query(`UPDATE CMS_SettingsKey SET KeyValue = ${quoteSqlString(randomBytes(32).toString('hex'))} WHERE KeyName = 'CMSJwtTokenEncryptionKey' AND SiteID IS NULL`);
    reverts.push({ table: 'CMS_SettingsKey', keyColumn: 'KeyName', key: 'CMSJwtTokenEncryptionKey', column: 'KeyValue', previous, where: 'SiteID IS NULL' });
    changes.push({ kind: 'database-setting', target: 'CMSJwtTokenEncryptionKey', detail: 'empty in the backup; a random local key (preview links need one)' });
  }
  const sites = await query(`SELECT SiteName, SitePresentationURL FROM CMS_Site ORDER BY SiteID`);
  const site = sites.find((s) => String(s.SiteName) === options.site) ?? sites[0];
  if (site && String(site.SitePresentationURL ?? '') !== options.url) {
    await query(`UPDATE CMS_Site SET SitePresentationURL = ${quoteSqlString(options.url)} WHERE SiteName = ${quoteSqlString(String(site.SiteName))}`);
    reverts.push({ table: 'CMS_Site', keyColumn: 'SiteName', key: String(site.SiteName), column: 'SitePresentationURL', previous: site.SitePresentationURL === null ? null : String(site.SitePresentationURL) });
    changes.push({ kind: 'database-setting', target: `CMS_Site ${String(site.SiteName)}`, detail: `presentation URL ${String(site.SitePresentationURL)} -> ${options.url} (the site answers to the host its presentation URL names)` });
  }
  return { changes, reverts };
}

/** Puts back what prepareKenticoDatabase changed, last change first. */
export async function revertDatabase(target: SqlTarget, database: string, reverts: readonly DatabaseRevert[], query?: (sql: string) => Promise<unknown>): Promise<void> {
  const run = query ?? ((sql: string) => runSql(target, sql, { database }));
  for (const revert of [...reverts].reverse()) {
    const value = revert.previous === null ? 'NULL' : quoteSqlString(revert.previous);
    await run(`UPDATE ${revert.table} SET ${revert.column} = ${value} WHERE ${revert.keyColumn} = ${quoteSqlString(revert.key)}${revert.where ? ` AND ${revert.where}` : ''}`);
  }
}

/** The environment the live site starts with: Development, the local URL and the connection string. */
export function kenticoSiteEnv(target: SqlTarget, database: string, connectionName: string, url: string): Record<string, string> {
  return {
    ASPNETCORE_ENVIRONMENT: 'Development',
    ASPNETCORE_URLS: url,
    [`ConnectionStrings__${connectionName}`]: appConnectionString(target, database),
  };
}
