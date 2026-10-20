# Known differences from the POC baseline

The Node harness should behave exactly like the POC at `2e335ae` (see `docs/ROADMAP.md`, parity tiers), with the
exceptions listed here. Each one is a POC defect, found while recording the baseline, that the port fixes on purpose.
The parity comparison must tolerate exactly these and nothing else.

| Id | POC behaviour | Node behaviour | Found |
|---|---|---|---|
| D-01 | `New-WorkspaceSecret` (`scripts/modules/workspace.psm1`) can generate an admin password that starts with `-`. Step 01 passes it to `kentico-xperience-dbmanager -a <password> ... --license-file <path>`, which parses it as an option. Two outcomes seen: dbmanager fails ("Option 'v' is unknown"), or - worse - it succeeds but silently skips the licence import, and the site then fails every request with "You don't have a valid license. License status: NotAvailable" (step 01 times out on the health probe). Seen in 2 of the first 4 baseline dry runs. | The first character is never `-`, and arguments are passed as `--admin-password=<value>`; unit tests cover both. | 2026-10-20, baseline dry runs; internal POC issue #2 |
| D-02 | `Format-PageShard` enumerates a hashtable's .NET properties, so every compose-pages prompt lists each page seven times as `Count`, `IsFixedSize`, ... with no path, design or source. | **Reproduced while parity is being proven** (`formatPageShard(..., { pocHashtableVariants: true })`, the default), so prompts stay byte-identical to the goldens. Flip the default to the correct page list once real-run parity (R2) is done, and re-record the affected goldens. | 2026-10-20, port review; internal POC issue #7 |
| D-03 | `Add-RevisionRoute` writes `"menuPath": [null]`, turns `"inSitemap": "false"` into `true`, and creates a missing `expected` section with nondeterministic key order. | `menuPath` omitted when absent, string booleans parsed, insertion order. | 2026-10-20, port review; #7 |
| D-04 | An empty template file (`Expand-PromptTemplate`) or an empty licence file (`Find-SecretLeak`) throws. | Both treated as empty text. | 2026-10-20, port review; #7 |
| D-05 | Journal lines end in CRLF on Windows; `at` has 7 fractional digits; resume matching mixes case-sensitive and -insensitive id comparisons; a held named mutex can lose an event (#5). | LF line ends; `at` keeps .NET's `o` shape but only millisecond precision; ids compared case-sensitively; single writer, no mutex. The parity normaliser drops `at` and normalises line ends. | 2026-10-20, port review; #5 |
| D-06 | Native tools go through `cmd.exe /c` with argv quoting only (injection through `& | < > ^ %`), and pipe output is read without a bound (#6). | `.cmd` shims quoted for cmd with double caret escaping; output to files. | 2026-10-20, port review; #6 |
