# POC output for the demo-3page compile comparison

Written by the POC itself (`Kentico/xbyk-foundation-poc` @ `2e335ae`), not by this repository, on 2026-10-21:

1. `makeDemoBrief` (test/compile/helpers.ts): `fixtures/demo-3page` as a POC-run-shaped folder, `kfb prepare --mode
   decompose`, placeholder copy accepted.
2. `writeShim` (src/compile/shim.ts) wrote that brief's run-folder shim into a scratch `runs/demo-shim`.
3. A scratch copy of the POC's `ingest/` and `scripts/modules/`, with `test/samples/P4-spec-writer` and `P5-03..06`
   replaced by `test/compile/samples/demo-3page`, ran on it (no `-AllowPaidSession`, so the samples are the answers):
   `pwsh ingest/Invoke-Ingest.ps1 -Url https://northwind-bikes.example/ -RunId demo-shim -OutRoot <scratch> -Brand 'Northwind Bikes' -Prefix Northwind -NonInteractive -NoGeocode -Phase spec`,
   then `-Phase assemble`, then `-Phase check`.
4. `<stage>.stage-spec.json` here are its `stages/<stage>/stage-spec.json`; `02-webpage-items.md` its stage 02
   `build_resources/content_model/webpage-items.md`.

`-Phase check` passed 02, 05 and 06 and failed the disabled 03 and 04 on the ten-acceptance-check minimum (kfb compile
blocks a disabled stage on its schema only). test/compile/compile.test.ts lists every deliberate difference between
these files and kfb compile's output.
