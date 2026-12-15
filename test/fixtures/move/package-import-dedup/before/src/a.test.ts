import { vi, expect } from "vitest";
export function makeSpy() {
  expect(1);
  return vi.fn();
}
export const keep = 1;
