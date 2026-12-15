import type { Store } from "./store";
export class MemStore implements Store {
  data = new Map<string, string>();
  get(id: string) {
    return this.data.get(id);
  }
}
export const literal: Store = {
  get(id: string) {
    return id;
  },
};
export class OddStore implements Store {
  get(k: string) {
    return k;
  }
}
