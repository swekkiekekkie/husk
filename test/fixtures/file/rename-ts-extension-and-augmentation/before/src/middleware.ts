import type { StoreApi } from './vanilla.ts'

declare module './vanilla' {
  interface StoreApi<T> {
    tag?: string
  }
}
export const tagged = (s: StoreApi<number>) => s.tag ?? 'none'
