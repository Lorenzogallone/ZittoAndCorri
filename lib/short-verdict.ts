// The coach's comment on a run reduced to something that fits two lines of a
// card: its first sentence, cut at a clause when that is still too long.
// Used when the analysis has no headline of its own (older analyses).
// Pure functions.

/** Longest text that stays within two lines of the home card. */
export const HEADLINE_MAX = 96;

/** Start of a new sentence: a full stop, then a space and a capital letter. */
const SENTENCE_END = /(?<=[.!?…])\s+(?=[A-ZÀ-Ý«"“])/;
/** Where a sentence can be cut without leaving it hanging. */
const CLAUSE_END = /[:;,] | [–—-] /g;

export function shortVerdict(text: string | null | undefined, max = HEADLINE_MAX): string | null {
  const clean = text?.replace(/\s+/g, " ").trim();
  if (!clean) return null;
  const sentence = clean.split(SENTENCE_END)[0];
  if (sentence.length <= max) return sentence;
  let cut = -1;
  for (const match of sentence.matchAll(CLAUSE_END)) {
    if (match.index > max) break;
    cut = match.index;
  }
  // No clause to stop at (or only a few words before it): cut at a word, with an ellipsis.
  if (cut < max / 3) return `${sentence.slice(0, sentence.lastIndexOf(" ", max - 1)).replace(/[,;:]$/, "")}…`;
  return `${sentence.slice(0, cut)}.`;
}
