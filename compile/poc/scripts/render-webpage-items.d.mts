// Types for the parts of the POC's render-webpage-items.mjs (carried over verbatim) that src/compile/fragments.ts
// calls. Not a POC file: written for this repository so the TypeScript side can import the renderers.
export interface SkeletonVariant {
  path: string;
  title?: string;
  slug?: string;
  designFile?: string;
  sourceUrl?: string;
  contentSource?: string;
}

export interface SkeletonRoute {
  routeKey: string;
  archetype: string;
  channel: string;
  pageType: string;
  template: string;
  parentRouteKey: string | null;
  navOrder: number | null;
  inSitemap: boolean;
  container: boolean;
  variants: Record<string, SkeletonVariant>;
  family?: string;
  pageId?: string;
  synthesised?: string;
  menuPath?: string[];
}

export function renderTree(routes: SkeletonRoute[], options: { brand: string; channelCode: string; primary: string; domain: string | undefined; languages: string[]; detected?: Array<{ culture: string; pathPrefix?: string }> }): string;
export function renderTable(routes: SkeletonRoute[], options: { languages: string[]; primary: string }): string;
