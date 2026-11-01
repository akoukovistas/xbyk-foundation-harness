# Parity with the POC baseline

The Node harness is a port of `Kentico/xbyk-foundation-poc` at `2e335ae`. Parity proves it behaves the same, cheapest
evidence first:

| Tier | What | Claude quota |
|---|---|---|
| T1 | Golden transcripts: the same scenario run by both harnesses with the Claude stub, normalised and compared | none |
| T2 | All stage-02 gates replayed on restored green POC workspaces through both harnesses | none |
| R0-R2 | CLI flag probe, judges on a restored workspace, one real stage 02 per harness | small to two builds |

## T1 golden transcripts

`parity/goldens/<scenario>.json` is a normalised record of the POC running one scenario from `scenarios.json`. A
record keeps what defines behaviour and drops what differs between runs:

- **journal**: every event in order, with timestamps, process ids and durations dropped. Work-package events that run
  concurrently are sorted within their block.
- **claudeCalls**: the argument vector of every Claude invocation, from the stub's log, with sessions named by work
  package (`<session:02.1#1>`) instead of random ids.
- **texts**: rendered prompts, `requirements.md`, judge prompts, fix briefs and the resolved stage spec.
- **gates**: per stage and gate, `passed`, `minor` and each finding's requirement and severity.
- **judges**, **result** (`build-result.json`), **git** (workspace tags and commit subjects) and the **exit code**.

Paths become `<run>`, `<workspace>`, `<harness>`; ISO times `<time>`; `yyyyMMdd-HHmmss` stamps `<stamp>`; ports
`<port>`; commit hashes `<sha>`.

### Record a golden from the POC

Needs Windows, pwsh, LocalDB and a licence file. Step 01 runs for real, so a scenario takes about three minutes; it
uses the stub, never a real Claude session.

```
git clone C:\repos\xbyk-foundation-poc C:\repos\poc-baseline && git -C C:\repos\poc-baseline checkout 2e335ae
$env:XBYK_LICENSE_FILE = '<path to license.txt>'
node tools/parity/record-poc.ts success
node tools/parity/compare.ts parity/goldens/success.json <another record>
node tools/parity/record-node.ts success          # the Node harness, compared with the golden
```

The normaliser is trusted only while two POC runs of the same scenario compare equal (the self-test). Differences the
port makes on purpose are listed in `KNOWN-POC-DIFFERENCES.md`; the ones that change a record (D-02, D-14, D-24) are removed
from it before comparing by `tools/parity/known-differences.ts`, in the T1 test and in `record-node.ts` alike.

`baseline/stages*.psd1.json` are the POC stage manifests as JSON, the reference for the pack converter. `stages.psd1.json`
holds the POC's stage 07 (forms) and `forms` gate as of e30db6e; the dry-run manifest never had either.
