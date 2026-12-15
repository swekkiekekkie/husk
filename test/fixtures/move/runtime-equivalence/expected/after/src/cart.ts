import { round, TAX } from "./money";

export class ShoppingCart {
  items: number[] = [];
  add(price: number): this {
    this.items.push(price);
    return this;
  }
  total(): number {
    return round(this.items.reduce((a, b) => a + b, 0) * (1 + TAX));
  }
}
