function load() {
  return { ...defaults, debug: true };
}
const defaults = { debug: false, retries: 3 };
export const config = load();
