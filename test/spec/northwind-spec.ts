// The stage spec the POC's scripts/tests/workspace.Tests.ps1 builds in its BeforeAll, shared by the ported tests.
export function northwindSpec(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    stageId: '02-brochure_site',
    stageNumber: '02',
    enabled: true,
    prefix: 'Northwind',
    brand: 'Northwind Bikes',
    sourceUrl: 'https://northwind-bikes.example',
    primaryLanguage: 'en-US',
    languages: [{ culture: 'en-US', displayName: 'English', isPrimary: true, source: 'primary' }],
    channels: [{ codeName: 'NorthwindWeb', displayName: 'Northwind Bikes web', portRole: 'primary', primaryLanguage: 'en-US', languages: ['en-US'] }],
    routes: [{ routeKey: 'home', archetype: 'home', channel: 'NorthwindWeb', pageType: 'Northwind.Page', inSitemap: true, container: false, variants: { 'en-US': { path: '/', title: 'Home' } } }],
    contentModelDocs: ['content-model.md'],
    designFiles: [{ archetype: 'home', file: 'design/home.html' }],
    contentSource: { dir: 'content_source', pageCount: 3 },
    acceptance: [
      { id: 'A-02-01', text: 'The solution builds', gate: 'build', severity: 'blocker' },
      { id: 'A-02-05', text: 'Copy comes from content items', gate: 'judge', severity: 'blocker' },
      { id: 'A-02-06', text: 'It reads as the brand', gate: 'runtime-judge', severity: 'minor' },
    ],
    expected: { pageItemsPerChannel: { NorthwindWeb: 3 } },
  };
}
