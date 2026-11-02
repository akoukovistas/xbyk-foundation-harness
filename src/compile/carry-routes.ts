// A stage assembled from the previous one keeps that stage's route naming.
//
// assemble-stage.mjs (pinned, compile/poc/) builds every stage's routes from spec/fragments/routes.json, the route
// list as it was before P4 named page types and titles. Stage 02 takes P4's names from its own response, but a stage
// 03-06 delta restates no routes, so it fell back to the pre-P4 names: in koukovistas `20261020-085555` stages 03-06
// asked for page types such as Koukovistas.DetailPage that stage 02 never created (Kentico/xbyk-foundation-poc#15).
// After such a stage is assembled, each route takes its page type, template and per-language titles from the previous
// stage's spec, unless this stage's own response proposes them.
import type { StageSpec, StageSpecVariant } from '../spec/validate.ts';

type Route = StageSpec['routes'][number];
type Variant = StageSpecVariant & { mode?: string };

/** What a stage response proposes for one route: the fields the assembler lets it set. */
export interface RouteProposal {
  routeKey: string;
  pageType?: string;
  template?: string;
  variants?: Record<string, { title?: string }>;
}

/** Returns the stage spec with the previous stage's route naming carried forward, and what changed. */
export function carryRouteNaming(spec: StageSpec, previous: StageSpec, proposals: readonly RouteProposal[]): { spec: StageSpec; changed: string[] } {
  const changed: string[] = [];
  const routes = (spec.routes ?? []).map((route): Route => {
    const before = (previous.routes ?? []).find((candidate) => candidate.channel === route.channel && candidate.routeKey === route.routeKey);
    if (!before) return route;
    const proposal = proposals.find((entry) => entry.routeKey === route.routeKey);
    const next = { ...route } as Route & { template?: string };
    const beforeTemplate = (before as { template?: string }).template;
    if (proposal?.pageType === undefined && before.pageType && before.pageType !== route.pageType) {
      changed.push(`${route.routeKey}: pageType ${route.pageType} -> ${before.pageType}`);
      next.pageType = before.pageType;
    }
    if (proposal?.template === undefined && beforeTemplate && beforeTemplate !== next.template) {
      changed.push(`${route.routeKey}: template ${String(next.template)} -> ${beforeTemplate}`);
      next.template = beforeTemplate;
    }
    const variants: Record<string, Variant> = {};
    const beforeVariants: Record<string, Variant> = before.variants ?? {};
    const primary = spec.primaryLanguage;
    for (const [culture, variant] of Object.entries((route.variants ?? {}) as Record<string, Variant>)) {
      const proposedTitle = proposal?.variants?.[culture]?.title;
      // A language new in this stage has no earlier variant; its title was copied from the primary's, so it follows
      // the primary's earlier title.
      const earlier = beforeVariants[culture]?.title ?? (variant.mode === 'translate' ? beforeVariants[primary]?.title : undefined);
      if (proposedTitle === undefined && earlier !== undefined && earlier !== variant.title) {
        changed.push(`${route.routeKey} ${culture}: title "${String(variant.title)}" -> "${earlier}"`);
        variants[culture] = { ...variant, title: earlier };
      } else {
        variants[culture] = variant;
      }
    }
    next.variants = variants;
    return next;
  });
  return { spec: { ...spec, routes }, changed };
}
