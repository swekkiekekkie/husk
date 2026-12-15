export const base = 10;
export const doubled = base * 2;
export function describe() {
  return `${label}: ${doubled}`;
}
export const shout = () => describe().toUpperCase();
export const label = "value";
