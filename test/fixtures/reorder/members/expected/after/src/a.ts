export class Calc {
  /** Reset. */
  reset(): void {
    this.total = 0;
  }
  add(n: number): this;
  add(n: string): this;
  add(n: number | string): this {
    this.total += Number(n);
    return this;
  }
  total = 0;
}
export interface Shape {
  name: string;
  area: number;
}
