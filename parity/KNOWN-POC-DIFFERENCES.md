# Known differences from the POC baseline

The Node harness should behave exactly like the POC at `2e335ae` (see `docs/ROADMAP.md`, parity tiers), with the
exceptions listed here. Each one is a POC defect, found while recording the baseline, that the port fixes on purpose.
The parity comparison must tolerate exactly these and nothing else.

| Id | POC behaviour | Node behaviour | Found |
|---|---|---|---|
| D-01 | `New-WorkspaceSecret` (`scripts/modules/workspace.psm1`) can generate an admin password that starts with `-`. Step 01 passes it to `kentico-xperience-dbmanager -a <password> ... --license-file <path>`, which parses it as an option. Two outcomes seen: dbmanager fails ("Option 'v' is unknown"), or - worse - it succeeds but silently skips the licence import, and the site then fails every request with "You don't have a valid license. License status: NotAvailable" (step 01 times out on the health probe). Seen in 2 of the first 4 baseline dry runs. | The first character is never `-`, and arguments are passed as `--admin-password=<value>`; unit tests cover both. | 2026-10-20, baseline dry runs; POC issue Kentico/xbyk-foundation-poc#2 |
