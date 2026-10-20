# Golden fixture: the devex benchmark's `02-brochure_site`

The one worked example of `ingest/BUILD-RESOURCES-CONTRACT.md` that exists. `check-build-resources.mjs`
must exit 0 here, and a schema change that breaks this directory is a change to the contract.

| Path | Provenance |
| --- | --- |
| `content_model/*.md` | Verbatim from `Kentico/devex-benchmark-project@0dbc746` `02-brochure_site/build_resources/content_model/` (6 docs, 460 lines) |
| `prompt.md`, `requirements.md` | Verbatim from the same folder. Ingest does NOT write these - the harness renders them from `stage-spec.json` - they are here so the symmetry lint has a real prompt to check against |
| `html_design/design/{home,about,model-aurora,person-anna-kovac}.html` | Verbatim; four archetype representatives out of the benchmark's fifteen pages |
| `html_design/design/css/amc.css`, `js/amc.js` | Verbatim |
| `html_design/assets/**` | **1 KB stand-ins.** File names, dimensions and alt text are the benchmark's real values; the bytes are generated. The originals are 88 MB and their content is irrelevant to a contract test |
| `html_design/ASSET-MANIFEST.json`, `DESIGN-PAGE-MAP.json` | Written for this fixture in the shape ingest generates |
| `stage-spec.json` | Hand-written from `content_model/webpage-items.md` (17 page items) and `content_model/presentation-and-governance.md` lines 66-78 (the acceptance checks), mapped onto the schema's gate ids |

The AMC brand strings in this directory are deliberate: this IS the exemplar. `check-spec-literals.mjs`
fails on AMC contamination only when the spec's own brand is something else, so this fixture passes and
a generated spec that quietly copied the exemplar does not.
