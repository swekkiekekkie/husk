import type { Store } from "./store";
export class MemStore implements Store {
  data = new Map<string, string>();
  get(key: string) {
    return this.data.get(key);
  }
}
export const literal: Store = {
  get(key: string) {
    return key;
  },
};
export class OddStore implements Store {
  get(k: string) {
    return k;
  }
}
