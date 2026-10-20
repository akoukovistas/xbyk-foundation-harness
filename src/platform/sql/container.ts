// The SQL Server container target, for macOS, where there is no LocalDB.
//
// TODO(M8, docs/ROADMAP.md "PowerShell-free workspace tools; real macOS run"): start (or reuse) a
// mcr.microsoft.com/mssql/server container with a generated sa password kept in .harness/secrets.json, wait for it to
// accept connections, and hand back a `server` target with SQL authentication. Backups then live inside the container
// (`docker cp` them out). Until then choosing it fails loudly: a build must never think it has a database it has not.

/** `container` or `container:<name>`. */
export function isContainerSpec(value: string): boolean {
  return /^container(:.*)?$/i.test(value.trim());
}

export function containerNotImplemented(): Error {
  return new Error(
    'The container SQL target is not implemented yet (roadmap M8, the macOS run). Use LocalDB on Windows, or pass a ' +
      'SQL Server connection string (Server=...;User ID=...;Password=...) for a server you run yourself.',
  );
}
