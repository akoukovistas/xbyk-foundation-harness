// Where a workspace's database lives. The POC knew one kind, a Windows SQL Server instance reached with integrated
// security (default `(localdb)\MSSQLLocalDB`), and passed its name around as `-SqlServer`. The port keeps that string
// as the workspace record's `sqlServer` and reads three shapes from it:
//
//   (localdb)\<instance>        LocalDB, Windows only, integrated security; started with `sqllocaldb start`.
//   <server> or key=value;...   any reachable SQL Server: a bare server name means integrated security, a connection
//                               string may carry SQL authentication (its password is a secret: see redactedSqlServer).
//   container[:<name>]          a SQL Server container for macOS. Not implemented yet (roadmap M8); choosing it throws.
import { containerNotImplemented, isContainerSpec } from './container.ts';

export type SqlTarget =
  | { kind: 'localdb'; server: string; instance: string }
  | { kind: 'server'; server: string; settings: ConnectionSettings }
  | { kind: 'container'; server: string; name: string | null };

/** An ADO.NET connection string as ordered key/value pairs; keys keep their spelling, lookups ignore case. */
export type ConnectionSettings = [key: string, value: string][];

const LOCALDB = /^\(localdb\)\\(?<instance>.+)$/i;

/** Reads a `sqlServer` value (see the header). Throws on an empty value. */
export function resolveSqlTarget(sqlServer: string): SqlTarget {
  const value = sqlServer.trim();
  if (!value) throw new Error('No SQL Server was given.');
  const localdb = LOCALDB.exec(value);
  if (localdb) return { kind: 'localdb', server: value, instance: localdb.groups!.instance };
  if (isContainerSpec(value)) return { kind: 'container', server: value, name: value.includes(':') ? value.slice(value.indexOf(':') + 1) : null };
  if (value.includes('=')) {
    const settings = parseConnectionString(value);
    const dataSource = getSetting(settings, DATA_SOURCE_KEYS);
    if (!dataSource) throw new Error('The SQL connection string names no Data Source (or Server).');
    const nested = LOCALDB.exec(dataSource);
    if (nested && !getSetting(settings, USER_KEYS)) return { kind: 'localdb', server: dataSource, instance: nested.groups!.instance };
    return { kind: 'server', server: value, settings };
  }
  return { kind: 'server', server: value, settings: [['Data Source', value], ['Integrated Security', 'True']] };
}

const DATA_SOURCE_KEYS = ['data source', 'server', 'address', 'addr', 'network address'];
const CATALOG_KEYS = ['initial catalog', 'database'];
const USER_KEYS = ['user id', 'uid', 'user', 'username'];
const PASSWORD_KEYS = ['password', 'pwd'];

/** Splits `a=b;c="d;e"` into pairs. Values may be quoted with ' or " (a doubled quote escapes itself). */
export function parseConnectionString(text: string): ConnectionSettings {
  const settings: ConnectionSettings = [];
  let index = 0;
  while (index < text.length) {
    while (index < text.length && (text[index] === ';' || /\s/.test(text[index]))) index++;
    if (index >= text.length) break;
    const equals = text.indexOf('=', index);
    if (equals < 0) throw new Error(`The SQL connection string has a part without '=': ${text.slice(index).split(';')[0]}`);
    const key = text.slice(index, equals).trim();
    index = equals + 1;
    while (index < text.length && text[index] === ' ') index++;
    let value = '';
    const quote = text[index];
    if (quote === '"' || quote === "'") {
      index++;
      while (index < text.length) {
        if (text[index] === quote) {
          if (text[index + 1] === quote) {
            value += quote;
            index += 2;
            continue;
          }
          index++;
          break;
        }
        value += text[index++];
      }
      while (index < text.length && text[index] !== ';') index++;
    } else {
      const end = text.indexOf(';', index);
      value = (end < 0 ? text.slice(index) : text.slice(index, end)).trim();
      index = end < 0 ? text.length : end;
    }
    settings.push([key, value]);
  }
  return settings;
}

function getSetting(settings: ConnectionSettings, keys: readonly string[]): string | undefined {
  return settings.find(([key]) => keys.includes(key.toLowerCase()))?.[1];
}

function formatValue(value: string): string {
  return /[;'"]|^\s|\s$/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function formatSettings(settings: ConnectionSettings): string {
  return settings.map(([key, value]) => `${key}=${formatValue(value)};`).join('');
}

/** The server part the app, dbmanager and the record name: the instance for LocalDB, the Data Source otherwise. */
export function sqlDataSource(target: SqlTarget): string {
  if (target.kind === 'container') throw containerNotImplemented();
  return target.kind === 'localdb' ? target.server : getSetting(target.settings, DATA_SOURCE_KEYS)!;
}

function usesSqlAuthentication(target: SqlTarget): target is Extract<SqlTarget, { kind: 'server' }> {
  return target.kind === 'server' && getSetting(target.settings, USER_KEYS) !== undefined;
}

/**
 * The application's CMSConnectionString. For an integrated-security server it is exactly the POC's string, which
 * appsettings.json and appsettings.Development.json carry; a connection string keeps its own settings, with the
 * catalog replaced and the POC's defaults added where it says nothing.
 */
export function appConnectionString(target: SqlTarget, databaseName: string): string {
  if (target.kind === 'container') throw containerNotImplemented();
  if (!usesSqlAuthentication(target)) {
    return `Data Source=${sqlDataSource(target)};Initial Catalog=${databaseName};Integrated Security=True;Persist Security Info=False;Connect Timeout=60;Encrypt=False;Current Language=English;`;
  }
  return formatSettings(withDefaults(target.settings, databaseName, [
    ['Persist Security Info', 'False'],
    ['Connect Timeout', '60'],
    ['Encrypt', 'False'],
    ['Current Language', 'English'],
  ]));
}

/** The harness's own connection (drop, backup), as the POC's Invoke-SqlNonQuery built it. */
export function adminConnectionString(target: SqlTarget, databaseName = 'master'): string {
  if (target.kind === 'container') throw containerNotImplemented();
  if (!usesSqlAuthentication(target)) {
    return `Data Source=${sqlDataSource(target)};Initial Catalog=${databaseName};Integrated Security=True;Encrypt=False;Connect Timeout=60;`;
  }
  return formatSettings(withDefaults(target.settings, databaseName, [['Encrypt', 'False'], ['Connect Timeout', '60']]));
}

function withDefaults(settings: ConnectionSettings, databaseName: string, defaults: ConnectionSettings): ConnectionSettings {
  const result: ConnectionSettings = [];
  for (const [key, value] of settings) {
    if (CATALOG_KEYS.includes(key.toLowerCase())) continue;
    result.push([key, value]);
    if (DATA_SOURCE_KEYS.includes(key.toLowerCase())) result.push(['Initial Catalog', databaseName]);
  }
  for (const [key, value] of defaults) {
    if (!result.some(([existing]) => existing.toLowerCase() === key.toLowerCase())) result.push([key, value]);
  }
  return result;
}

/**
 * dbmanager's server options. Windows authentication is dbmanager's default; SQL authentication adds -u and the
 * password in its `--password=<value>` form, so a value starting with '-' is not read as an option (D-01).
 */
export function dbManagerServerArguments(target: SqlTarget): string[] {
  if (target.kind === 'container') throw containerNotImplemented();
  const args = ['-s', sqlDataSource(target)];
  if (usesSqlAuthentication(target)) {
    args.push('-u', getSetting(target.settings, USER_KEYS)!);
    const password = getSetting(target.settings, PASSWORD_KEYS);
    if (password) args.push(`--password=${password}`);
  }
  return args;
}

/** The SQL password, if the target carries one, so callers can redact it from logs. */
export function sqlSecrets(target: SqlTarget): string[] {
  if (target.kind !== 'server') return [];
  const password = getSetting(target.settings, PASSWORD_KEYS);
  return password ? [password] : [];
}

/**
 * The `sqlServer` value safe to write into workspace-info.json: unchanged unless it carries a password, which is
 * replaced by `***` (the full value then belongs in .harness/secrets.json as SqlConnectionString).
 */
export function redactedSqlServer(sqlServer: string): string {
  const target = resolveSqlTarget(sqlServer);
  if (target.kind !== 'server' || sqlSecrets(target).length === 0) return sqlServer;
  return formatSettings(target.settings.map(([key, value]) => [key, PASSWORD_KEYS.includes(key.toLowerCase()) ? '***' : value]));
}

/** The target a workspace was provisioned against: secrets.json's SqlConnectionString wins over the record's name. */
export function sqlTargetForWorkspace(info: Record<string, unknown>, secret: Record<string, unknown> | null = null): SqlTarget {
  const full = secret && typeof secret.SqlConnectionString === 'string' ? secret.SqlConnectionString : null;
  const recorded = typeof info.sqlServer === 'string' ? info.sqlServer : '';
  return resolveSqlTarget(full ?? recorded);
}
