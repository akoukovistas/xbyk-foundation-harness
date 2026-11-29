// Text normalisation and similarity, for the near-duplicate scan that catches faked reuse.
//
// The rule the check enforces (demo-build guardrail G-1, and the stage-04 reuse plan): reuse means referencing
// the same content item. Two items of the same type whose normalised text is nearly the same, under two
// different code names, is a copy — and a copy is what the reuse ratio was supposed to prevent.

/** Strip markup, collapse whitespace, drop punctuation, lower-case. */
export function normalise(text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-zA-Z#0-9]+;/g, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Character trigrams of a normalised string. */
export function trigrams(text) {
  const padded = ` ${text} `;
  const grams = new Set();
  for (let i = 0; i + 3 <= padded.length; i += 1) grams.add(padded.slice(i, i + 3));
  return grams;
}

/**
 * Sorensen-Dice similarity over character trigrams, in [0, 1].
 *
 * Trigrams rather than tokens because the copy this looks for is usually the original with a word or
 * two changed, and a token set moves too far for a threshold to be meaningful. Dice rather than
 * Jaccard because Dice is the coefficient the 0.85 threshold was calibrated against: two texts that
 * differ by a phrase in a paragraph score around 0.9, and two texts that merely share a subject score
 * well under 0.7.
 *
 * What it deliberately does not catch: a *translated* copy. Two language variants of the same item
 * share almost no trigrams, and they are not what this check is for — the reuse ratio is.
 */
export function similarity(a, b) {
  const left = trigrams(normalise(a));
  const right = trigrams(normalise(b));
  if (left.size === 0 && right.size === 0) return 1;
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const gram of left) {
    if (right.has(gram)) shared += 1;
  }
  return (2 * shared) / (left.size + right.size);
}

/** Concatenated field text of one item, in a stable order, for comparison. */
export function itemText(fields) {
  return Object.keys(fields ?? {})
    .sort()
    .map((key) => fields[key])
    .filter((value) => typeof value === 'string' && value.trim().length > 0)
    .join(' ');
}

/**
 * Pairs of items whose normalised text is at least `threshold` similar. Only items with enough text to
 * be meaningful are compared: two empty items are trivially identical and say nothing.
 */
export function nearDuplicates(items, threshold = 0.85, minimumLength = 80) {
  const candidates = items
    .map((item) => ({ ...item, normalised: normalise(item.text) }))
    .filter((item) => item.normalised.length >= minimumLength);
  const pairs = [];
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      if (candidates[i].key === candidates[j].key) continue;
      const score = similarity(candidates[i].normalised, candidates[j].normalised);
      if (score >= threshold) {
        pairs.push({ a: candidates[i], b: candidates[j], score });
      }
    }
  }
  return pairs.sort((x, y) => y.score - x.score);
}
