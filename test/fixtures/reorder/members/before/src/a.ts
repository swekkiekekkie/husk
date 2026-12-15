export class Calc {
  total = 0;
  add(n: number): this;
  add(n: string): this;
  add(n: number | string): this {
    this.total += Number(n);
    return this;
  }
  /** Reset. */
  reset(): void {
    this.total = 0;
  }
}
export interface Shape {
  area: number;
  name: string;
}
