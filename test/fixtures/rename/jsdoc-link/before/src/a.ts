export function parse(s: string): number {
  return Number(s);
}
/** Like {@link parse}, but never NaN. */
export function parseSafe(s: string): number {
  return parse(s) || 0;
}
