export function f(value: string): string;
export function f(value: number): number;
export function f(value: string | number) {
  return value;
}
export function g(value: string): string;
export function g(input: number): number;
export function g(input: string | number) {
  return input;
}
