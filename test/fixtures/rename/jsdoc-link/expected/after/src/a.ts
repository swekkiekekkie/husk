export function parseNumber(s: string): number {
  return Number(s);
}
/** Like {@link parseNumber}, but never NaN. */
export function parseSafe(s: string): number {
  return parseNumber(s) || 0;
}
