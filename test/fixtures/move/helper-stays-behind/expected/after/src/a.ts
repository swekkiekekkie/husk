import { foo } from "./b";

export function helper(x: number) {
  return x * 2;
}

export type T = { a: number };

export const usesFoo = () => foo(1);
