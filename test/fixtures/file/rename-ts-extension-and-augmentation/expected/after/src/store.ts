export interface StoreApi<T> {
  get: () => T;
}
export function createStore<T>(v: T): StoreApi<T> {
  return { get: () => v };
}
