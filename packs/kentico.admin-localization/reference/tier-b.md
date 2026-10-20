# Tier B — translating Xperience's own administration strings

Reference for stage 06, work packages `translate-*` and `merge`. The harness copies this file to
`<workspace>/.harness/reference/06-admin_localization/tier-b.md`. Tier B runs only when a target
administration language was chosen; Tier A runs regardless.

Provenance: the DevEx benchmark's `07-forms_[manual]/docs/admin-localization.md` and its
`AMC.Admin/Localization/**`, plus `tools/localization/**`. The numbers below are that project's, at
Xperience 31.8.0 — treat them as the order of magnitude to expect, not as a target.

## Export the English baseline first

```
dotnet run --project <Prefix>.Web --no-launch-profile --no-build -- \
  --kxp-export-localization-resources --export-path "../.scratch/localization-export" \
  --system-only --skip-confirmation
```

`--system-only` gives Xperience's own strings and nothing else; `--skip-confirmation` is required for an
unattended run. The benchmark's export was **about 6,600 strings**, roughly 1,240 client, 4,820 server
and 530 builder (the counts in the benchmark's own notes do not quite sum — take the order of magnitude,
and read the real split off your own export). That export is the whole corpus and the key set every
translated file must match exactly.

Commit the export under `<Prefix>.Admin/Localization/Baseline/`. It is the diff base for the next
Xperience upgrade, and it is **regenerated, never hand-edited** — a reworded English string keeps its old
translation otherwise, and the UI then states something that is no longer true.

## The glossary comes before the batches

The translation is produced by several sessions that cannot see one another's output, and nothing in that
arrangement stops one rendering *Publish* one way and the next another; the result reads as two products
bolted together. `tools/localization/GLOSSARY.md` — binding terminology, tone, mechanical rules — is
written in the Tier A package, **before** any batch exists, and a session that needs a term the glossary
lacks adds it there first.

The benchmark's 35 parallel batches came out 97.6% consistent over 3,330 distinct short strings *with* a
glossary. Two review passes then took it to 99.5%.

## One session per target per language

Three localization targets, three files, three sessions:

| Target | File | What it is |
|---|---|---|
| `Client` | `SystemClient.<culture>.resx` | strings bundled and shipped to the browser when the admin UI loads |
| `Server` | `SystemServer.<culture>.resx` | strings resolved per request as part of API responses |
| `Builder` | `SystemBuilder.<culture>.resx` | strings read by the Page Builder, Form Builder and Email Builder |

They are disjoint files, which is why the sessions run concurrently. A string registered under the wrong
target is not an error — it is never found, and the UI shows English.

Every file is culture-suffixed; none is neutral. The system resources get the **target culture only** and
no English sibling: Xperience's English is built into the product, and a copy taken at today's version
would shadow it and go stale at the next upgrade while looking authoritative.

Mechanical rules each session follows: key set identical to the baseline's for that target; `{0}`-style
placeholders copied exactly, same set, never renamed or reordered into something the format string
cannot produce; a key that cannot be translated is emitted with the English text and reported, never
omitted.

## The defect a per-string review cannot see

Once *Event log* becomes *Protokol událostí*, thirty-four other strings still tell the reader to look "v
Event logu" — sending them to an application that, as far as the navigation is concerned, does not exist.
The same fault had spread across more than thirty translated names in the benchmark: form components,
data types, permissions. Every one of those 123 strings was individually a good translation and the
corpus was still wrong.

So the merge package runs two passes: group each culture's translations by the English they came from and
correct the genuine divergences; then go after references — **a translated name and every string that
refers to it must agree**, with the name declined for its position in the sentence. Some divergence is
correct and the glossary lists it: English collapses distinctions other languages keep, and agreement can
turn one English string into several correct translations. Flattening those makes the report cleaner and
the translation worse. Consistency is therefore **reported, not enforced**.

## Proving it at runtime

A `.resx` that parses is not a `.resx` Xperience reads: the missing `AssemblyDiscoverable` attribute
passes every static check. Two proofs, in increasing strength.

**The export round-trip.** Re-export **without** `--system-only` and confirm Xperience hands back the
project's own resources — `en-US/custom/` containing the project's server and builder files means the
assembly was discovered and the resource files were loaded through Xperience's own code path.

**The anonymous string bundle.** The admin client fetches its strings from an endpoint that needs no
sign-in:

```
GET /admin/api/localization/getDefaultCultureName
GET /admin/api/localization/getPublicLocalizationResources?culture=<target>
GET /admin/api/localization/getPublicLocalizationResources?culture=en-US
```

The first confirms `AdminLocalizationOptions` was read at all. The other two return the sign-in and
error-page strings (88 of them in the benchmark) as JSON; diffing them showed 87 translated and one — the
product name — correctly identical. The `culture` parameter is required; omitting it returns a 500 rather
than a default. `getLocalizationResources` and `getUserCultureState` are the authenticated equivalents
and answer 401 anonymously, which is why the public bundle is the one to reach for.

**Two traps when doing this.**

1. **Run on a spare port.** A stale site left listening on a channel port answers with the *old binary*
   and reports the old culture, which reads exactly like the change not working. Check what is listening
   before believing a negative result.
2. **The export utility reports only `en-US`.** Its language list is fixed before
   `Configure<AdminLocalizationOptions>` runs, so a missing culture folder in the export says nothing
   about whether that culture resolves.

## Then look at it

Sign in, set the target culture on the profile page, and walk the surfaces that read from different
targets: the content item list and its dialogs (client), a validation message and an application name
(server), the Page Builder widget picker and a widget's property dialog (builder), and a content type's
field editor (the project's own server resources). A key rendered raw is a missing resource string; an
English string among translated ones is usually the wrong `LocalizationTarget`.

Translation *quality* is a judge concern and a low-severity one. Coverage, placeholder parity, target
placement and the runtime proof are gates.
