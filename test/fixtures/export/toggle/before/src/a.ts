function hidden() {
  return 1;
}
export function unused() {
  return 2;
}
export const used = hidden();
