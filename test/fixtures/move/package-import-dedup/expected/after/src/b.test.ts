import { vi, expect } from "vitest";
export const spy = vi.fn();

export function makeSpy() {
  expect(1);
  return vi.fn();
}
