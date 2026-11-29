// Types for the foundation brief (schemas/brief/v1/*.schema.json). The schemas are the contract; these mirror them
// for the code that reads and writes a brief. Keep both in step.

export type ProvMethod = 'deterministic' | 'agentic' | 'human';
export type Confidence = 'high' | 'medium' | 'low';

/** `_prov`: where one entry came from and how far it can be trusted. */
export interface Prov {
  source: string;
  ref?: string;
  method: ProvMethod;
  confidence: Confidence;
  verified?: boolean;
  placeholder?: boolean;
  note?: string;
}

export type SectionStatus = 'missing' | 'present' | 'precompiled';

export interface SectionEntry {
  status: SectionStatus;
  sha256?: string;
  _prov?: Prov;
}

export type ReadinessVerdict = 'ready' | 'ready-with-warnings' | 'not-ready';

export interface BriefManifest {
  schemaVersion: 1;
  kind: 'foundation-brief';
  project: {
    brand: string;
    prefix: string;
    slug: string;
    sourceUrl?: string;
    primaryLanguage?: string;
  };
  sources: { id: string; kind: string; mode?: string }[];
  sections: Record<string, SectionEntry>;
  /** Open list of feature packs; each one's data is features/<id>/pack.json. */
  features: { id: string; version?: string }[];
  precompiled?: { source: string; stages: { stageId: string; sha256: string; enabled?: boolean }[] };
  readiness?: { verdict: ReadinessVerdict; briefHash: string; checkedAt?: string };
}

export interface SourceRecord {
  id: string;
  kind: string;
  ref: string;
  mode?: string;
  adapter: string;
  adapterVersion: string;
  importedAt: string;
  copied?: boolean;
  files?: Record<string, string>;
  /** Files the adapter refused to read or copy (secrets). */
  skipped?: number;
  /** Brief files this import wrote outside sources/<id>/ (references, assets, documents); a re-import retracts them. */
  written?: string[];
  /** Work the deterministic adapter could not do (adapters/common.ts FollowUp); readiness reports each. */
  followUps?: { step: 'model' | 'notes' | 'references' | 'review'; reason: string; refs?: string[]; done?: boolean }[];
}

export interface SourcesFile {
  schemaVersion: 1;
  sources: SourceRecord[];
}

export type LanguagesDecision = 'confirmed' | 'declined' | 'none-detected' | 'unconfirmed';
export type SecondChannelDecision = 'detected' | 'brief' | 'regional' | 'none' | 'unconfirmed';
export type ConfirmationTopic = 'languages' | 'secondChannel' | 'placeholders';

export interface Confirmation {
  topic: ConfirmationTopic;
  value: string;
  note?: string;
  by: 'kfb confirm';
  at: string;
  briefHashAtConfirm: string;
}

export interface Scope {
  schemaVersion: 1;
  decidedAt?: string;
  languages: { decision: LanguagesDecision; requested: string[]; detected?: string[]; unrequested?: string[]; decidedBy?: string };
  secondChannel: { decision: SecondChannelDecision; url?: string; brief?: string; candidates?: string[]; decidedBy?: string };
  placeholderPolicy: 'block' | 'accept';
  channels?: { codeName: string; displayName?: string; portRole?: string; primaryLanguage?: string; languages?: string[] }[];
  stages?: { stageId: string; enabled: boolean; disabledReason?: string }[];
  /**
   * What stage 08 brings over from an ingested site: every live page (all-live, the default for an ingest whose sitemap
   * is its own) or only the pages the brief designs (designed-only: the owner gave a sitemap, or said so).
   */
  migration?: { decision: 'all-live' | 'designed-only'; decidedBy?: string };
  confirmations: Confirmation[];
}

export interface RouteVariant {
  path: string;
  title: string;
  slug?: string;
  sourceUrl?: string;
  /** Relative to content/pages/. */
  content?: string;
  /** Relative to design/reference/. */
  design?: string;
  mode?: 'port' | 'translate';
}

export interface BriefRoute {
  routeKey: string;
  pageKey: string;
  archetype: string;
  channel?: string;
  pageType?: string;
  template?: string;
  parentRouteKey: string | null;
  navOrder?: number | null;
  inSitemap: boolean;
  container: boolean;
  variants: Record<string, RouteVariant>;
  _prov: Prov;
}

export interface RoutesFile {
  schemaVersion: 1;
  routes: BriefRoute[];
}

export interface NavigationItem {
  label?: string;
  routeKey?: string;
  href?: string;
  children?: NavigationItem[];
}

export interface NavigationFile {
  schemaVersion: 1;
  menus: { id: string; channel?: string; items: NavigationItem[]; _prov?: Prov }[];
}

/** The archetypes the stage specs and the POC prompts know (stage-spec v1's enum); compile gives them family semantics. */
export const CORE_ARCHETYPES = ['home', 'inner', 'listing', 'detail', 'person', 'article', 'event', 'location', 'search', 'container'] as const;
/** Core archetypes compile models as a family of many pages sharing one page type. */
export const FAMILY_ARCHETYPES = ['listing', 'detail', 'person', 'article', 'event', 'container'] as const;

export type ArchetypeStatus = 'captured' | 'captured-unverified' | 'generated' | 'missing';

export interface Archetype {
  id: string;
  status: ArchetypeStatus;
  reference?: string;
  locale?: string;
  routeKeys?: string[];
  fidelityScore?: number | null;
  _prov: Prov;
}

export interface ArchetypesFile {
  schemaVersion: 1;
  archetypes: Archetype[];
}

/** design/tokens.json: the POC DESIGN-TOKENS.json plus `_prov`; only the parts readiness reads are typed. */
export interface TokensFile {
  kind: 'design-tokens';
  palette?: Record<string, unknown>[];
  fontFamilies?: Record<string, unknown>[];
  fontFaces?: Record<string, unknown>[];
  layout?: { container?: { px?: number } };
  _prov: Prov;
  [key: string]: unknown;
}

export interface AssetManifest {
  assets: { id?: string; file: string; kind?: string; bytes?: number; rights?: string; _prov: Prov; [key: string]: unknown }[];
  dropped?: unknown[];
  _prov: Prov;
  [key: string]: unknown;
}

export interface ContentFrontMatter {
  pageKey: string;
  culture: string;
  routeKey?: string;
  title?: string;
  sourceUrl?: string;
  _prov: Prov;
  [key: string]: unknown;
}

export interface FeatureSection {
  schemaVersion: 1;
  id: string;
  version?: string;
  data: Record<string, unknown>;
  _prov?: Prov;
}

export interface ConflictsFile {
  schemaVersion: 1;
  conflicts: {
    id: string;
    topic: string;
    where?: string;
    options?: string[];
    resolved: boolean;
    resolution?: string;
    /** kfb resolve: who settled it, when, the 1-based option kept, and their note. */
    resolvedBy?: string;
    resolvedAt?: string;
    kept?: number;
    note?: string;
  }[];
}

export type FindingGroup = 'decide' | 'fix' | 'fyi';
export type FindingSeverity = 'blocker' | 'warning' | 'info';

export interface ReadinessFinding {
  check: string;
  group: FindingGroup;
  severity: FindingSeverity;
  message: string;
  where?: string;
  answer?: string;
}

export interface ReadinessCheck {
  id: string;
  name: string;
  status: 'passed' | 'warnings' | 'failed' | 'skipped';
  note?: string;
}

export interface ReadinessReport {
  schemaVersion: 1;
  kind: 'readiness';
  verdict: ReadinessVerdict;
  briefHash: string;
  checkedAt: string;
  mode: 'brief' | 'precompiled';
  counts: { blockers: number; warnings: number; info: number };
  checks: ReadinessCheck[];
  findings: ReadinessFinding[];
}
