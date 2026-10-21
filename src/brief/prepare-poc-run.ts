// Moved: the prepare adapters live in src/brief/adapters/ (index.ts dispatches by source kind). This module stays so
// existing imports keep working.
export { parseSource, prepareBrief, SOURCE_KINDS, type PrepareMode, type PrepareOptions, type PrepareResult } from './adapters/index.ts';
