function helper(x: number) {
  return x * 2;
}

/** Doubles. */
export function foo(x: number): number {
  return helper(x);
}

export type T = { a: number };

export const usesFoo = () => foo(1);
