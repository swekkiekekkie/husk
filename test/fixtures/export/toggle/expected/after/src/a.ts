export function hidden() {
  return 1;
}
function unused() {
  return 2;
}
export const used = hidden();
