export const TAX = 0.21;
function round(n: number) {
  return Math.round(n * 100) / 100;
}
export class Cart {
  items: number[] = [];
  add(price: number): this {
    this.items.push(price);
    return this;
  }
  total(): number {
    return round(this.items.reduce((a, b) => a + b, 0) * (1 + TAX));
  }
}
export function receipt(c: Cart): string {
  return `total ${c.total()}`;
}
