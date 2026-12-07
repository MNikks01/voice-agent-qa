/**
 * Normalizes a transcript for comparison: Unicode NFC (so a pre-composed and a decomposed vowel sign match),
 * lower case, and punctuation and symbols (including the danda । and double danda ॥) dropped. Combining marks
 * (matras, viramas, nuktas) are kept: they are part of Indic words, and dropping them would merge different words.
 */
export function normalize(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export const words = (text: string): string[] => {
  const n = normalize(text);
  return n ? n.split(" ") : [];
};

/** Word-level edit distance (substitutions + deletions + insertions) between a reference and a hypothesis. */
export function wordErrors(reference: string, hypothesis: string): { errors: number; refWords: number } {
  const r = words(reference);
  const h = words(hypothesis);
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (r[i - 1] === h[j - 1] ? 0 : 1));
    prev = cur;
  }
  return { errors: prev[h.length]!, refWords: r.length };
}

/** Word error rate; null for an empty reference. Can exceed 1 when the hypothesis adds many words. */
export function wer(reference: string, hypothesis: string): number | null {
  const { errors, refWords } = wordErrors(reference, hypothesis);
  return refWords ? errors / refWords : null;
}

/** Whole-phrase match on normalized text, so "हाँ" does not match inside a longer word and punctuation does not matter. */
export function containsPhrase(text: string, phrase: string): boolean {
  const p = normalize(phrase);
  return p.length > 0 && ` ${normalize(text)} `.includes(` ${p} `);
}

/** Nearest-rank percentile; null for no samples. */
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}
