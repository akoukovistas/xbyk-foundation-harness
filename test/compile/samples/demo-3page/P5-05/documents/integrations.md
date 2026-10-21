# Integrations - Northwind Bikes

## Search

- One Lucene index for `NorthwindWeb` in `en-US`, declared in code and provisioned on first run with a definition
  hash. Every published page item is indexed except `/search` itself.
- `/search` is a page item with paging, snippets, a zero-result state and an error state.
- Seed terms the smoke gate queries: `northwind`, `bicycles`, `workshop`. Each one occurs in the source copy.

## Maps

The brief carries no location records, so no map is built and no map library is added.
