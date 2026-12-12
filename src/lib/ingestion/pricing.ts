/**
 * What a model call costs.
 *
 * Kept here rather than in the database so that a price change is an edit to
 * one file, and so a cost can be computed before the row is written.
 *
 * Rates are US dollars per million tokens, from Google's published Gemini
 * API rate card. Verify against https://ai.google.dev/gemini-api/docs/pricing
 * before trusting a large bill: these were read on 7 December 2026.
 */

export type Rate = { input: number; output: number };

export const RATES: Record<string, Rate> = {
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
  "gemini-3.1-flash": { input: 0.5, output: 3.0 },
};

/** Dollars for one call. Unknown models cost zero rather than crashing a scan. */
export function costOf(model: string, promptTokens: number, outputTokens: number): number {
  const rate = RATES[model];
  if (!rate) return 0;
  return (promptTokens / 1_000_000) * rate.input + (outputTokens / 1_000_000) * rate.output;
}
