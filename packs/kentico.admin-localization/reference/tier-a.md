# Tier A — making the project's own administration strings translatable

Reference for stage 06, work package `tier-a`. The harness copies this file to
`<workspace>/.harness/reference/06-admin_localization/tier-a.md`.

Provenance: the DevEx benchmark's `07-forms_[manual]/AMC.Admin/**` and its
`docs/admin-localization.md`. The `AMC` / `amc` prefix in the excerpts is the benchmark's; yours is the
project prefix. Tier A runs whether or not a second administration language was chosen — it is what makes
the product translatable at all.

## The class library, and the three lines the whole feature depends on

Translations live in a `<Prefix>.Admin` class library, not in the web project: the resource files are
large and generated, a translation has value outside this repository, and Xperience discovers
`RegisterLocalizationResource` by scanning referenced assemblies.

```
<Prefix>.Admin/
  AssemblyAttributes.cs      using CMS; [assembly: AssemblyDiscoverable]
  Localization/
    Baseline/                the committed English export — the diff base for the next upgrade
    Resources/               the registration classes and the .resx files they anchor
```

```csharp
using CMS;

[assembly: AssemblyDiscoverable]
```

Xperience only processes registration attributes in assemblies marked this way. The web project gets the
attribute implicitly from `AddKentico`; **a class library does not.** Without it the build succeeds, the
satellite assemblies are produced and copied, every `.resx` is valid — and Xperience never reads one,
with no warning anywhere. The benchmark's own doc calls the symptom distinctive: the export utility
prints "Exporting custom resources..." and then creates no custom files.

This is the first thing to check when a translation appears to do nothing at all.

## Registration: the class is the identity, not the file name

Each `.resx` is anchored by an empty sealed class in **its own `.cs` file** — .NET's localization
conventions do not allow two resource classes in one file. Xperience builds a `ResourceManager` over the
type's full name, so `<Prefix>.Admin.Localization.Resources.ServerResources` resolves
`Localization/Resources/ServerResources.<culture>.resx` through the ordinary satellite-assembly
convention. Move the file without moving the namespace and every string silently falls back to English.

```csharp
[assembly: RegisterLocalizationResource(typeof(PrefixBuilder), LocalizationTarget.Builder, "en-US")]
[assembly: RegisterLocalizationResource(typeof(PrefixBuilder), LocalizationTarget.Builder, "cs-CZ")]
```

`LocalizationTarget` is not decoration:

- `Client` — bundled and shipped to the browser when the administration UI loads (the React client);
- `Server` — resolved per request as part of API responses;
- `Builder` — read by the Page Builder, Form Builder and Email Builder surfaces.

A string registered under the wrong target is not an error. It is simply never found, and the UI shows
English.

**Every file is culture-suffixed and none is neutral.** A neutral `.resx` compiles into the main assembly
and answers for any culture with no satellite of its own — which is exactly how a missing translation
stops looking like one. A `ResourceManager` built over the registration type resolves a culture-specific
satellite perfectly well with no neutral set behind it, and the registration test asserts that with
parent fallback disabled.

The project's **own** resources (`<Prefix>Builder`, `<Prefix>Server`) carry an `…en-US.resx` because
Xperience has no built-in English for a string this project invented. Xperience's **own** system
resources, if Tier B translates them, get the target culture only: an English copy taken at today's
version would shadow the product's built-in strings and go stale at the next upgrade while looking
authoritative.

## Every display string becomes a `{$…$}` expression

Admin UI fields resolve localization expressions of the form `{$ resource.key $}`, in the registration
attributes and form annotations of Page Builder components and in content model field metadata alike.

```csharp
[assembly: RegisterWidget(
    identifier: ComponentIdentifiers.ALERT_WIDGET,
    name: "{$amc.pagebuilder.widget.alert.name$}",
    Description = "{$amc.pagebuilder.widget.alert.description$}",
    ...)]
```

Key shape (`<leaf>` is the identifier or code name with its prefix dropped and the first letter
lowercased — `<Prefix>.Widgets.HeroBanner` is `heroBanner`; a property declared on a shared base class
uses `shared`):

| Shape | Applies to |
|---|---|
| `<prefix>.pagebuilder.widget.<leaf>.name` / `.description` | widget registration |
| `<prefix>.pagebuilder.widget.<leaf>.<property>.label` / `.explanation` | widget property annotations |
| `<prefix>.pagebuilder.widget.<leaf>.<property>.option.<value>` | a dropdown or radio option's label |
| `<prefix>.pagebuilder.section.<leaf>.…`, `…template.<leaf>.…` | sections and page templates |
| `<prefix>.contenttype.<leaf>.name` / `.description` | content types |
| `<prefix>.contenttype.<leaf>.<field>.caption` / `.explanation` / `.option.<value>` | fields |
| `<prefix>.schema.<leaf>.…` | reusable field schemas and their fields |

**Only the label half of an option list is an expression.** Options are stored as `value;label` pairs and
the `value` is a code that Page Builder configuration and stored content already point at. Translating it
silently unsets every widget and item that uses it.

**Content model strings live in the database, not in the assembly.** A content type's or field's display
metadata is changed through the administration UI or the Management API and then stored to the CI
repository — the key goes into the stored metadata, and the resource string behind it goes into the
`.resx`.

**Taxonomy display names are not resource strings.** They carry a real per-language display name through
the taxonomy's own metadata; that is content localization and belongs to stage 03.

## `AdminLocalizationOptions`, and the two ways to get it wrong

```csharp
builder.Services.Configure<AdminLocalizationOptions>(options =>
{
    options.DefaultCultureCode = "en-US";
    options.SupportedCultures = [ /* en-US and every target culture */ ];
});
```

- **It must come after `AddKentico`.** The options bind against localization services the Kentico
  registration puts in the container; configured first, `SupportedCultures` is never read.
- **`en-US` needs its own entry**, even though the project ships no English system `.resx`. A culture
  absent from `SupportedCultures` is a culture the profile selector will not offer, so leaving English
  out strands every user in the other language.

`DefaultCultureCode` is what an anonymous request gets — most visibly the administration sign-in page.

## The gate

`tools/localization/verify.mjs` fails if any `.resx` does not parse or holds a duplicate key; if a
translated key is absent from the English baseline; if the `{0}` placeholders in a translated string do
not match the English exactly; if the project's two resources disagree on their key set between cultures;
if a `{$…$}` expression has no resource string behind it; or if a resource string is declared that
nothing references.

That last pair is an **exact** match, which only works if expressions are collected the way each actually
occurs: Page Builder expressions are literals in C# attributes, so a text scan over the components folder
finds them; content-model expressions are not literals anywhere — they are stored in the content model's
display metadata, so the verifier materialises the model's definitions and checks the keys that are
really stored rather than a guess at them.

Alongside it, an xunit test discovers the assembly's own `RegisterLocalizationResource` attributes and
asserts each resolves a non-empty resource set for the culture it names, with `tryParents: false` so a
silent fall-through to another culture cannot pass.
