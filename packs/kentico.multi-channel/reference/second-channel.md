# Second channel — what it is, how it is chosen, what must stay identical

Reference for stage 04. The harness copies this file to
`<workspace>/.harness/reference/04-multi_channel/second-channel.md`; the prompts point at that path.

Provenance: the DevEx benchmark's `04-multi_channel` stage (AMC web + AMC Japan over one Content hub),
its `content_model/localization-and-channels.md`, and the DevEx friction log F-12 and F-27. Brand names
below are quoted as evidence, not as anything to reproduce.

## A channel is not a language

The distinction decides the whole stage.

- A **language** is a second variant of the *same* page item. `/about` in Czech is one page item with
  two rows. The switcher moves between them. They share a tree and an origin.
- A **channel** is its *own* page items, its own tree, its own origin, composed its own way. The Japanese
  site in the benchmark has thirty-one page items of its own that happen to share their route keys with
  the web channel's thirty-one.

Modelling a channel as a third language column claims that `/about` has three translations. It has two,
plus a counterpart on another origin. The e2e tables encode this: `Route<WebLanguageCode>` demands
exactly the languages that channel serves, so a language added to one channel cannot silently widen the
other.

## How the second channel is chosen — the fallback chain

1. **Detected.** Ingest flagged a real second property of the customer: an hreflang pointing at a
   different origin, a region or country selector, navigation links to a `careers.`, `investors.` or
   `<country>.` subdomain, or a visibly distinct sub-brand. The spec then carries
   `secondChannel.kind = "detected"` and its own crawled design.
2. **Brief.** A human supplied one (`-SecondChannelBrief`). `kind = "brief"`.
3. **Regional.** Neither of the above: a regional market channel, `kind = "regional"`, code name
   `<Prefix><Region>`, on the reserved second port. It reuses the corporate and evergreen content —
   about, people, products or services, news — and adds a market home, a market contact or locations
   page, a market offer page and its own navigation.

Why regional rather than a campaign micro-site: it exercises channel-scoped trees over one Content hub,
it has a natural reuse split, it invents no campaign the customer never ran, and it is a story a partner
can continue.

## The structural invariant

Before and after this stage, these sets are **identical**:

- content types and reusable field schemas,
- taxonomies and their terms,
- page templates, sections and widgets,
- the required-ness of every field.

Everything that differs between the two channels is one of three things: Page Builder composition,
channel configuration, or a channel-scoped content item (one that holds a page selector, and therefore
belongs to exactly one channel). In the benchmark that covers the whole difference between the two
sites — different home composition, different navigation items, a different set of hero banners and
cards — with no new type on either side.

If a market page appears to need a new content type, it does not. Compose it from what exists and record
the decision.

## Reuse, and how it is measured

The spec carries a reuse plan: per route, `source: "shared" | "new"` and, for shared routes, the
canonical items the page must reference.

The `ci-xml` gate computes `sharedRatio` from the CI repository, with no help from the builder:

- for every page item of channel 2, collect the content items it references — from the page wrapper's
  reference fields and from the `ContentItemCommonDataVisualBuilderWidgets` JSON stored on the page;
- do the same for channel 1;
- `sharedRatio` = (channel-2 pages referencing at least one item channel 1 also references) / (channel-2
  pages).

Below `minSharedRatio` is a blocker. The fix is always to reference more of what exists — never to
duplicate.

**Faked reuse is detected separately.** Two content items of the same type whose normalised text is more
than 85% similar and whose code names differ are reported as a finding. Copying an item and editing its
name is the exact behaviour this check exists for.

## Two platform traps this stage walks into

- **F-12 — the channel root scope allows nothing.** A newly created channel's root scope has an empty
  allowed-content-type list, so nothing can be created at its root. There is no error: the page-creation
  call simply has no type available. Widen the scope immediately after creating the channel and before
  seeding anything.
- **F-27 — a new page goes to the front.** `POST /web-pages` inserts the page first among its siblings,
  and the order is neither settable in the create call nor readable back from it. Follow every create
  with a move that names the position the tree says. The `ci-xml` gate asserts sibling order from
  `WebPageItemOrder`, so a menu in the wrong order fails the stage.

## Origin isolation

Xperience routes a request to a channel by matching the request's host **including its port**. Two
channels therefore need two origins, and the application has to listen on both. A request to any other
origin resolves no channel and 404s every route — so when a whole channel 404s, the first suspect is a
missing binding, not the content.

The corollary the gate asserts: every route of one channel returns 404 on the other channel's origin.
A path that answers on both means the channels are not isolated.
