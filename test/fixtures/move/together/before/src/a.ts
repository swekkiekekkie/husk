function normalize(s: string) {
  return s.trim().toLowerCase();
}
export function slug(s: string) {
  return normalize(s).replace(/ /g, "-");
}
export const keep = 1;
