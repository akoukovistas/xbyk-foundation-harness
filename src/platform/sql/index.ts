// The SQL adapter: one way to name, prepare and query a workspace's database on every platform. See target.ts for the
// target kinds, client.ts for how queries run (and why through dotnet), container.ts for the macOS stub.
export {
  adminConnectionString,
  appConnectionString,
  dbManagerServerArguments,
  parseConnectionString,
  redactedSqlServer,
  resolveSqlTarget,
  sqlDataSource,
  sqlSecrets,
  sqlTargetForWorkspace,
  type ConnectionSettings,
  type SqlTarget,
} from './target.ts';
export {
  backupDatabase,
  databaseExists,
  dropDatabase,
  hasLocalDb,
  prepareSqlTarget,
  quoteSqlName,
  quoteSqlString,
  runSql,
  SQL_CLIENT_APP,
  SqlError,
  type RunSqlOptions,
  type SqlResult,
} from './client.ts';
export { containerNotImplemented, isContainerSpec } from './container.ts';
