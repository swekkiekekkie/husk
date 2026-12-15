declare module "vitest" {
  export const vi: { fn(): () => void };
  export const expect: (x: unknown) => void;
}
