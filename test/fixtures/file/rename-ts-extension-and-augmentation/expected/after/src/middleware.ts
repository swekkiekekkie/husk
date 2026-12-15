import type { StoreApi } from './store.ts'

declare module './store' {
  interface StoreApi<T> {
    tag?: string
  }
}
export const tagged = (s: StoreApi<number>) => s.tag ?? 'none'
