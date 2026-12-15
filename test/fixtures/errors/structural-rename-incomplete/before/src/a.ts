export interface Stored {
  state: number;
}
function make<T>(f: () => T): T {
  return f();
}
export const direct: Stored = { state: 1 };
export const inferred: Stored = make(() => ({ state: 2 }));
