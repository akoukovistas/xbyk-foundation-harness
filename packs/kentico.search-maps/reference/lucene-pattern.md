# Lucene search — the pattern, and the five landmines

Reference for stage 05, work package `search`. The harness copies this file to
`<workspace>/.harness/reference/05-integrations/lucene-pattern.md`.

Provenance: the DevEx benchmark's reference implementation
(`06-admin_site_localization/AMC.Web/Infrastructure/Startup/LuceneStartupExtensions.cs`,
`AMC.Web/Search/**`), the DevEx experiment's `src/Starbound.Web/Features/Search/*.cs`, and the friction
log entries F-18, F-22, F-29 and FN-02. Excerpts are quoted as evidence; the `AMC` prefix in them is the
benchmark's, and yours is the project prefix.

## Topology: one index per channel x language

The analyzer is chosen **per index and never per field**, so a site with more than one language needs
more than one index. One index per channel x language also makes "a Czech query never returns an English
hit" a property of the topology rather than of a filter someone has to remember to apply.

Each definition carries exactly one channel name, exactly one language name, the analyzer name for that
language, and the strategy name. Declare it as a record and keep the list in one catalogue:

```csharp
public sealed record SearchIndexDefinition
{
    public required string IndexName { get; init; }
    public required string ChannelName { get; init; }
    public required string LanguageName { get; init; }
    public required string AnalyzerName { get; init; }
}
```

## Registration: the package and the call, in one change

```csharp
services.AddKenticoLucene(lucene =>
{
    lucene.SetAnalyzerLuceneVersion(LuceneVersion.LUCENE_48);
    lucene.IncludeDefaultStrategy = false;
    lucene.IncludeDefaultAnalyzer = false;
    lucene.RegisterStrategy<ContentIndexingStrategy>(STRATEGY_CONTENT);
    lucene.RegisterAnalyzer<EnglishAnalyzer>(ANALYZER_ENGLISH);
    // one registered analyzer per language the site serves
}, configuration);
```

— benchmark `LuceneStartupExtensions.cs:52-68`, condensed.

## The five landmines

**1. The package without the call is unbootable (F-18).** Adding the Lucene package reference makes the
package's own module installer a resolved dependency at start-up; without `AddKenticoLucene(...)` the
application fails with `No service for type ... LuceneModuleInstaller` and never reaches a request. Add
the reference and the call in the same change. The `static` gate asserts the biconditional.

**2. The analyzer version defaults to 3.0.** The library never initialises its analyzer version, so it
sits at `default(LuceneVersion)` — `LUCENE_30`. Both the analyzers and the index writer then run with
Lucene 3.0 semantics, and several language analyzers (Japanese among them) do not tokenize at all.
`SetAnalyzerLuceneVersion(LuceneVersion.LUCENE_48)` is mandatory the moment a second analyzer exists.
The benchmark's own comment says it plainly:

> The library never initializes its analyzer version, so it sits at default(LuceneVersion), which is
> LUCENE_30. Both the analyzers and the index writer would then run with Lucene 3.0 semantics, and the
> Japanese analyzer needs 4.8 to tokenize at all.

**3. Strategy and analyzer names are data, not code.** They are persisted on the index rows. Renaming one
side detaches every index that referenced it *without an error*: the index falls back to the library's
default strategy or the standard analyzer and quietly stops holding what this site searches. Declare
every name as a `const` and reference the constants from both the registration and the definitions, and
assert them in a unit test.

**4. `GetIndex(name)` caches a miss for ten minutes (F-22.1).** `DefaultLuceneIndexManager.GetIndex`
returns `default` *before* setting its cache dependency, so the natural "does it exist? no → create it"
sequence poisons the cache: the index is created and the manager keeps answering "no". The next rebuild
then fails with `Attempted to log task for Lucene index 'X,' but it is not registered` — after cheerfully
logging that items were queued. Test existence with the configuration storage service's
`GetExistingIndexNames()`, and use `GetRequiredIndex` at query time (it throws rather than caching a
negative). The `static` gate rejects `GetIndex(` in a provisioning file. **The benchmark's own
provisioner uses `GetIndex` and is wrong on this point** — take the shape from it, not that line.

**5. An out-of-step definition takes down all search (F-29, FN-02).** Which content types and taxonomies
an index covers lives in database rows (`KenticoLucene_LuceneIndexItem` and its children), not in code,
and no Management API action reaches any of it. A strategy repointed at a new schema while the rows still
list emptied or deleted types rebuilds without error and then returns nothing, with a bare
`IndexOutOfRangeException`. So: declare the definition in code, hash it, and have the provisioner
**recreate** an index whose stored hash differs — never edit it. Adding a language to the site does not
add it to an index either; the provisioner is what closes that gap.

Two smaller ones from the same entry: the indexed-page-item model's constructor takes `(…, order,
parentID = null)` while the docs, the sample and the package's own module all pass them the other way
round — both are `int`, so it compiles and swaps the values; use **named arguments**. And the default
`Url` field is the platform's tilde form (`~/about`), so anything composing it produces
`https://host~/about` — resolve the URL in the strategy (F-14/F-22.3).

## The provisioner

A hosted service that runs after the platform's own initialisation (a module initialiser races it),
resolving a scoped provisioner. Idempotent, create-only, logging what it created:

```csharp
foreach (var definition in SearchIndexCatalog.Definitions)
{
    if (existingIndexNames.Contains(definition.IndexName)
        && storedHash[definition.IndexName] == definition.Hash()) continue;
    if (existingIndexNames.Contains(definition.IndexName)) DeleteIndex(definition.IndexName);
    AddIndex(new LuceneIndexModel { /* one channel, one language, one analyzer */ });
}
```

The indexing collaborators are **scoped**, not singletons: they depend on `IContentRetriever`, which the
platform registers scoped, and the strategy creates a scope per indexed item precisely so they can be.

## The document

One document per published page item. Exclude `/search` itself, structural container nodes, unpublished
variants and any page marked no-index. Fields: route key, resolved canonical URL, channel, language, page
type, title, teaser summary, teaser image, body text, taxonomy term identifiers, date. Content-type
facets come from the hit's own type — no facet vocabulary is authored. Snippets, counts, ordering and
paging are computed: an editor cannot pin a hit, and there is no search-settings content type.

## Reindexing gaps the package does not cover

The package subscribes to publish, unpublish, delete and the security-settings update. It does not see a
**page moved in the tree** or a **slug edited in place** (both rewrite the address of the whole branch),
nor a **taxonomy term renamed or deleted** (which leaves a facet filtering on a term nothing carries).
Subscribe to those four events and queue a reindex of the affected subtree.

## Proving it

A rebuild that logs no error proves nothing. Finish with a real query that returns a real hit **and** a
nonsense term as a negative control, per channel and per language — "everything matches" is a failure
mode too. The `search` gate does exactly this, and the `smoke` gate additionally asserts that no result
href contains a `~`.
