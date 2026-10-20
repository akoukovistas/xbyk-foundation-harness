import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  adminConnectionString,
  appConnectionString,
  dbManagerServerArguments,
  hasLocalDb,
  parseConnectionString,
  prepareSqlTarget,
  quoteSqlName,
  quoteSqlString,
  redactedSqlServer,
  resolveSqlTarget,
  runSql,
  sqlSecrets,
  sqlTargetForWorkspace,
} from '../../src/platform/sql/index.ts';

test('a LocalDB name is the POC target, with the POC connection strings byte for byte', () => {
  const target = resolveSqlTarget('(localdb)\\MSSQLLocalDB');
  assert.deepEqual(target, { kind: 'localdb', server: '(localdb)\\MSSQLLocalDB', instance: 'MSSQLLocalDB' });
  assert.equal(appConnectionString(target, 'Xbyk.Demo.20261020-120000'),
    'Data Source=(localdb)\\MSSQLLocalDB;Initial Catalog=Xbyk.Demo.20261020-120000;Integrated Security=True;Persist Security Info=False;Connect Timeout=60;Encrypt=False;Current Language=English;');
  assert.equal(adminConnectionString(target), 'Data Source=(localdb)\\MSSQLLocalDB;Initial Catalog=master;Integrated Security=True;Encrypt=False;Connect Timeout=60;');
  assert.deepEqual(dbManagerServerArguments(target), ['-s', '(localdb)\\MSSQLLocalDB']);
  assert.deepEqual(sqlSecrets(target), []);
});

test('a bare server name means integrated security', () => {
  const target = resolveSqlTarget('localhost\\SQLEXPRESS');
  assert.equal(target.kind, 'server');
  assert.equal(appConnectionString(target, 'Db'), 'Data Source=localhost\\SQLEXPRESS;Initial Catalog=Db;Integrated Security=True;Persist Security Info=False;Connect Timeout=60;Encrypt=False;Current Language=English;');
  assert.deepEqual(dbManagerServerArguments(target), ['-s', 'localhost\\SQLEXPRESS']);
});

test('a connection string with SQL authentication keeps its settings and its password is a secret', () => {
  const sqlServer = 'Server=tcp:db.local,1433;User ID=sa;Password="-p;w""d";TrustServerCertificate=True';
  const target = resolveSqlTarget(sqlServer);
  assert.equal(target.kind, 'server');
  assert.deepEqual(sqlSecrets(target), ['-p;w"d']);
  assert.equal(appConnectionString(target, 'Db'),
    'Server=tcp:db.local,1433;Initial Catalog=Db;User ID=sa;Password="-p;w""d";TrustServerCertificate=True;Persist Security Info=False;Connect Timeout=60;Encrypt=False;Current Language=English;');
  assert.deepEqual(dbManagerServerArguments(target), ['-s', 'tcp:db.local,1433', '-u', 'sa', '--password=-p;w"d']);
  assert.equal(redactedSqlServer(sqlServer), 'Server=tcp:db.local,1433;User ID=sa;Password=***;TrustServerCertificate=True;');
  assert.equal(redactedSqlServer('(localdb)\\MSSQLLocalDB'), '(localdb)\\MSSQLLocalDB');
  // The record names the redacted form; the full one comes from the secrets.
  assert.deepEqual(sqlSecrets(sqlTargetForWorkspace({ sqlServer: redactedSqlServer(sqlServer) }, { SqlConnectionString: sqlServer })), ['-p;w"d']);
});

test('a connection string naming LocalDB without a user is the LocalDB target', () => {
  assert.equal(resolveSqlTarget('Data Source=(localdb)\\Other;Integrated Security=True').kind, 'localdb');
});

test('parseConnectionString reads quoted values and refuses a part without =', () => {
  assert.deepEqual(parseConnectionString(" A = 1 ; B='x;y' ;C=\"q\"\"q\";"), [['A', '1'], ['B', 'x;y'], ['C', 'q"q']]);
  assert.throws(() => parseConnectionString('Server=x;oops'), /without '='/);
  assert.throws(() => resolveSqlTarget('User ID=sa'), /names no Data Source/);
  assert.throws(() => resolveSqlTarget('  '), /No SQL Server/);
});

test('the container target is a stub that fails loudly everywhere (M8)', async () => {
  for (const spec of ['container', 'Container:kfb-sql']) {
    const target = resolveSqlTarget(spec);
    assert.equal(target.kind, 'container');
    assert.throws(() => appConnectionString(target, 'Db'), /container SQL target is not implemented yet \(roadmap M8/);
    assert.throws(() => dbManagerServerArguments(target), /not implemented yet/);
    await assert.rejects(prepareSqlTarget(target, { logFile: path.join(tmpdir(), 'kfb-unused.log') }), /not implemented yet/);
    await assert.rejects(runSql(target, 'SELECT 1'), /not implemented yet/);
  }
});

test('SQL quoting', () => {
  assert.equal(quoteSqlName('Xbyk.Demo]x'), '[Xbyk.Demo]]x]');
  assert.equal(quoteSqlString("C:\\it's.bak"), "N'C:\\it''s.bak'");
});

test('LocalDB answers a query through the dotnet client', { skip: !hasLocalDb() || !process.env.KFB_SQL_TESTS ? 'set KFB_SQL_TESTS=1 on a machine with LocalDB' : false, timeout: 300_000 }, async () => {
  const target = resolveSqlTarget('(localdb)\\MSSQLLocalDB');
  await prepareSqlTarget(target, { logFile: path.join(tmpdir(), 'kfb-localdb-test.log') });
  const result = await runSql(target, "SELECT 1 AS one, N'x' AS text, CAST(NULL AS int) AS nothing");
  assert.deepEqual(result.rows, [{ one: 1, text: 'x', nothing: null }]);
  await assert.rejects(runSql(target, 'SELECT * FROM kfb_no_such_table'), /Invalid object name 'kfb_no_such_table'/);
});
