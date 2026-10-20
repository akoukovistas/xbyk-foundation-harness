Each of these has cost somebody an hour. They are all silent: the build succeeds, the page returns
200, and the thing you asked for simply does not happen.

- **`dotnet run --urls` is rejected (F-02).** Kentico parses the application's own command line for
  `--kxp-*` switches and refuses unknown options. Set `ASPNETCORE_URLS` instead, or use
  `tools/Start-Site.ps1`.
- **Page Builder writes return 500 over HTTP (F-21).** The management API fetches the live page to
  discover editable areas and picks its scheme from `UrlResolveOptions.UseSSL`, which defaults to
  true. On an HTTP-only site that means an https:// request, a failed TLS handshake, and a 500 that
  mentions neither. `Program.cs` already sets `UseSSL = false` in Development - leave it alone while
  the origins are HTTP.
- **A new channel's root scope accepts nothing (F-12).** A freshly created website channel has an
  empty `allowedContentTypes` root scope, so every attempt to create a page under it fails - or
  quietly creates nothing. Widen the scope before seeding any page.
- **Page templates must exist before the pages that use them (F-15).** Creating a page whose template
  is not registered yet leaves the page without a template and no error says so.
- **A page type's reference fields cannot be set through the page API (F-11).** Model the content as
  a canonical reusable item plus a thin page wrapper; the wrapper's reference to the item is what the
  page carries.
- **A new page lands first in its menu (F-27).** Web page items default to order 0. Set the order
  explicitly after creating a page, or the navigation silently reverses.
- **Six lists per new page type (F-26/F-30).** A page type is only fully wired when it appears in all
  of: the content type definition, the generated model, the page-template registration, the routing
  registration, the Page Builder allow-list (when one is set), and the channel's root scope. Missing
  any one of them produces no error. The `RegistrationCompletenessTests` xunit suite is what catches it.
- **Text that renders invisibly still returns 200 (F-17/F-25).** A heading with a transparent colour,
  a `background-clip: text` without a painted background, a light-on-light token - all serve 200 with
  the right markup. The render spec asserts computed styles for exactly this reason.
- **Referencing `Kentico.Xperience.Lucene` without calling `AddKenticoLucene()` makes the app
  unbootable (F-18).** Its CMS module is discovered automatically and resolves its own installer from
  the container during `InitKentico()`, before any application code runs. Add the package reference
  and the registration in the same change.
- **Search index definitions are database state, not code (FN-02).** Declare the definition in code
  and provision it on first run with a `definitionHash`; recreate an index when the hash changes,
  never edit it. Renaming a strategy or analyzer detaches it silently, because the names are
  persisted on the index row.
- **A running site holds the build output open.** `dotnet build` fails with MSB3021/MSB3027 while the
  site runs, and a site started before your change serves the old binary.
  `tools/Restart-Site.ps1` is the only sanctioned path.
- **Content that is not in `App_Data/CIRepository` does not exist.** CI serialization is disabled
  while the app writes, so after content changes you must stop the app, run `--kxp-ci-store` and
  commit the result. The next stage restores from exactly those files.
- **A subagent inherits neither MCP servers nor plugin skills (F-09/F-16).** Give it content, not a
  pointer to a tool it cannot reach.
