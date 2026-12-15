import { ShoppingCart } from "./cart";

export function receipt(c: ShoppingCart): string {
  return `total ${c.total()}`;
}
