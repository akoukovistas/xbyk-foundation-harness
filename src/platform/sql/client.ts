// Runs T-SQL against a workspace's SQL target and prepares the target for use. Replaces the POC's
// Invoke-SqlNonQuery / Invoke-SqlQuery (scripts/modules/utils.psm1), which used the System.Data.SqlClient that pwsh
// ships, then Invoke-Sqlcmd, then sqlcmd.
//
// Node has no SQL Server driver without a dependency, and sqlcmd is not on every machine (this one has SqlLocalDB and
// no sqlcmd). dotnet is: provisioning cannot run without it. So queries go through kfb-sql.cs, a .NET 10 file-based
// app beside this module (`dotnet run --file`): the first call restores and builds it (about 2 s with a warm NuGet
// cache, Microsoft.Data.SqlClient 7.0.0 being what Kentico itself restores), later calls start in about 0.5 s. The same
// client serves every target, LocalDB on Windows and SQL authentication anywhere, so macOS needs no second path.
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runNative } from '../../core/proc.ts';
import { findExecutable } from '../exe.ts';
import { containerNotImplemented } from './container.ts';
import { adminConnectionString, sqlSecrets, type SqlTarget } from './target.ts';

export const SQL_CLIENT_APP = path.join(path.dirname(fileURLToPath(import.meta.url)), 'kfb-sql.cs');

export interface SqlResult {
  recordsAffected: number;
  rows: Record<string, unknown>[];
}

export class SqlError extends Error {}

export interface RunSqlOptions {
  /** Catalog to connect to; master is right for create, drop and backup. */
  database?: string;
  timeoutSeconds?: number;
  /** Where the client's own output goes; default a file in a temporary folder that is removed afterwards. */
  logFile?: string;
}

/** Runs one T-SQL batch and returns the rows it produced. Throws SqlError with the server's message on failure. */
export async function runSql(target: SqlTarget, query: string, options: RunSqlOptions = {}): Promise<SqlResult> {
  if (target.kind === 'container') throw containerNotImplemented();
  const scratch = await mkdtemp(path.join(tmpdir(), 'kfb-sql-'));
  try {
    const queryFile = path.join(scratch, 'query.sql');
    const outFile = path.join(scratch, 'result.json');
    await writeFile(queryFile, query, 'utf8');
    const run = await runNative('dotnet', ['run', '--file', SQL_CLIENT_APP], {
      cwd: path.dirname(SQL_CLIENT_APP),
      logFile: options.logFile ?? path.join(scratch, 'sql.log'),
      env: {
        KFB_SQL_CONNECTION: adminConnectionString(target, options.database ?? 'master'),
        KFB_SQL_QUERY_FILE: queryFile,
        KFB_SQL_OUT_FILE: outFile,
        KFB_SQL_TIMEOUT: String(options.timeoutSeconds ?? 300),
        DOTNET_CLI_TELEMETRY_OPTOUT: '1',
        DOTNET_NOLOGO: '1',
      },
      redact: sqlSecrets(target),
      timeoutMs: ((options.timeoutSeconds ?? 300) + 120) * 1000,
    });
    if (run.exitCode !== 0 || !existsSync(outFile)) {
      const detail = run.stderr.trim() || run.stdout.trim().split(/\r?\n/).slice(-5).join('\n');
      throw new SqlError(`SQL on ${target.server} failed (exit ${run.exitCode}): ${detail}`);
    }
    return JSON.parse(await readFile(outFile, 'utf8')) as SqlResult;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** `[name]`, safe for any database name. */
export function quoteSqlName(name: string): string {
  return `[${name.replace(/]/g, ']]')}]`;
}

/** `N'text'`. */
export function quoteSqlString(text: string): string {
  return `N'${text.replace(/'/g, "''")}'`;
}

/** Whether `sqllocaldb` is installed (Windows only). */
export function hasLocalDb(env: Record<string, string | undefined> = process.env): boolean {
  return process.platform === 'win32' && findExecutable('sqllocaldb', env) !== null;
}

/**
 * Makes the target ready to accept connections. LocalDB: `sqllocaldb start <instance>` (creating the automatic
 * MSSQLLocalDB instance if it was never started). A server target is the owner's to run. The container target throws.
 */
export async function prepareSqlTarget(target: SqlTarget, options: { logFile: string; cwd?: string }): Promise<void> {
  if (target.kind === 'container') throw containerNotImplemented();
  if (target.kind !== 'localdb') return;
  if (!hasLocalDb()) {
    throw new Error(`${target.server} needs SQL Server Express LocalDB, and sqllocaldb is not on PATH${process.platform === 'win32' ? '' : ' (LocalDB is Windows only)'}.`);
  }
  const run = await runNative('sqllocaldb', ['start', target.instance], { cwd: options.cwd ?? tmpdir(), logFile: options.logFile, timeoutMs: 120_000 });
  if (run.exitCode !== 0) throw new Error(`sqllocaldb start ${target.instance} failed (exit ${run.exitCode}). See ${run.logPath}.`);
}

export async function databaseExists(target: SqlTarget, databaseName: string): Promise<boolean> {
  const result = await runSql(target, `SELECT DB_ID(${quoteSqlString(databaseName)}) AS id;`);
  return result.rows.length > 0 && result.rows[0].id !== null;
}

/** Drops a database if it exists, closing its connections first (Remove-FoundationWorkspace.ps1). */
export async function dropDatabase(target: SqlTarget, databaseName: string): Promise<void> {
  await runSql(target, [
    `IF DB_ID(${quoteSqlString(databaseName)}) IS NOT NULL`,
    'BEGIN',
    `    ALTER DATABASE ${quoteSqlName(databaseName)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE;`,
    `    DROP DATABASE ${quoteSqlName(databaseName)};`,
    'END',
  ].join('\n'));
}

/** A copy-only full backup to a file the SQL Server process can write (Save-StageCheckpoint.ps1). */
export async function backupDatabase(target: SqlTarget, databaseName: string, backupPath: string, label: string): Promise<void> {
  await runSql(target, [
    `BACKUP DATABASE ${quoteSqlName(databaseName)}`,
    `TO DISK = ${quoteSqlString(backupPath)}`,
    `WITH INIT, COPY_ONLY, NAME = ${quoteSqlString(label)};`,
  ].join('\n'));
}
