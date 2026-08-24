/** Normalize model strings from imports (Excel escapes, quotes, extra spaces). */
export function normalizeModelForMatching(model: string): string {
  return model
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/\\+/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}
