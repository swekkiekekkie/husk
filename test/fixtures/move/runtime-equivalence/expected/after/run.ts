import { receipt } from "./src/shop";
import { ShoppingCart } from "./src/cart";
console.log(receipt(new ShoppingCart().add(10).add(5.5)));
