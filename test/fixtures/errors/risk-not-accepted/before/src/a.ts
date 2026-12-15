const log: string[] = [];
function track(s: string) {
  log.push(s);
  return s;
}
export const first = track("first");
export const second = track("second");
export { log };
