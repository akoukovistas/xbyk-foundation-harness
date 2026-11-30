# Detached runs and how to watch them

A foundation build runs for hours. It must outlive the assistant's command timeout and the session itself, so the skills start it with `--detach` and read its progress with `kfb status`, which summarises the files the run writes.

## Start detached

Pass the same options you would pass in the foreground, plus `--detach --json`:

```text
kfb build --brief "{brief}" [options] --detach --json
kfb resume "{workspace}" [options] --detach --json
```

The command checks the options and the brief first. A refusal starts nothing: exit 1 (the brief is not ready, stale, or not compiled) or 2 (a usage error, or the child could not start), with the reason in `error`. On success (exit 0) it returns at once with:

```json
{ "schemaVersion": 1, "kind": "kfb-detach", "command": "build", "runId": "20261022-083005-acme",
  "runDir": "...", "logPath": "...", "recordPath": "...", "pid": 12345, "launcherPid": 12340,
  "launcher": "scheduled-task", "taskName": "kfb-...", "exitCode": 0, "error": null }
```

Record `runId`, `runDir`, `logPath`, and `pid` in your report. The run's console output goes to `logPath` (under `{runDir}/detached/`); `recordPath` gets the exit code and end time when the command finishes.

How it survives: on Windows the command runs as a one-shot scheduled task as the signed-in user, outside the assistant's process tree (a process started from a tool call with `Start-Process` dies with the session); the task removes itself once the command has started. Elsewhere it runs in a new session (`setsid`). The detached command gets the user's login environment plus the caller's `KFB_*`, `XBYK_*` (the licence path), `CLAUDE_STUB_*`, `PATH`, and `CI` variables; anything else it needs must be set for the user, not only in the assistant's session.

Do not start builds with `Start-Process`, `nohup`, or the assistant's own background-task feature: they do not survive the session ending on Windows, and they lose the run id.

## Watch it

```text
kfb status "{runDir}" --json
```

It also accepts a workspace (it follows `workspace-info.json`'s `runPath`) or `--latest`. Read these fields:

| Field | What it tells you |
|---|---|
| `state` | `running`, `interrupted`, `pass`, `fail`, or `error` |
| `current` | The stage and work packages in flight, and the activity (`building`, `gates`, `judging`, `fixing`, `waiting-rate-limit`, ...) |
| `stages[]` | Per stage: `outcome` (`green`, `failed`, `blocked`, `skipped`, `running`), `fixAttempts`, gate results of the first and the latest pass, judge verdicts, work packages, cost |
| `rateLimitWaits[]` | A usage limit the run is waiting out; `resumesAt` says when it continues on its own |
| `spentUsdNotional` | Session costs so far, a list-price estimate (not billed on a subscription) |
| `heartbeat`, `process`, `lastEvent` | Whether the orchestrator is alive and what it did last |
| `failureReason`, `detached.logPath` | Why it stopped, and where to read more |

Never load a whole transcript or journal into the conversation; `kfb status` reads them for you.

## Poll or follow

Check every few minutes, not continuously. If your assistant can schedule or loop a prompt, run `kfb status "{runDir}" --json` at an interval of 5 to 15 minutes; otherwise tell the user how to ask for the status later (`foundation-status`).

To react to events as they happen (for example from a monitor that wakes the assistant), run `kfb status "{runDir}" --follow`: it prints a `kfb-status` object, then each journal event as one JSON line (`stage-start`, `wp-start`, `wp-end`, `gate`, `judge`, `fix`, `wp-retry`, `stage-end`, `run-end`, ...), then a final `kfb-status` object, and exits 0 when the run passed, 1 when it failed, errored, or was interrupted.

The run is:

- **finished** when `state` is `pass`, `fail`, or `error`. Hand over to `foundation-results` (`buildResult` and `report` name the files).
- **running** when `state` is `running`. `heartbeat.stale: true` with a live process usually means the machine slept; it continues on wake.
- **interrupted** when `state` is `interrupted`: no heartbeat for 5 minutes (`--stale-minutes` changes it) and no live process. It was killed or the machine restarted.

## After an interruption

A stopped run is continued, never restarted from scratch: `kfb resume "{workspace}" --detach --json`. It keeps the run's recorded scope and dry-run setting and appends to the same run folder (`segments` counts the starts). The workspace is `workspacePath` in `kfb status`; when it is null, provisioning did not finish and a fresh `kfb build` is correct. A failed provisioning can leave a half-made folder under the workspace root (`<slug>-<timestamp>`) and its database; tell the owner, and leave them for the owner to delete.

## Compile

`kfb compile` has no `--detach` yet. A precompiled brief compiles in seconds; run it in the foreground. A decomposed brief runs reasoning sessions for tens of minutes: run it in the foreground with a long command timeout when the assistant allows it; otherwise ask the user to run `kfb compile --brief "{brief}" --json` in their own terminal and to tell you when it finished. Either way, check `compiled/COMPILED.json` (or `kfb compile --brief "{brief}" --preview --json`) before building.
