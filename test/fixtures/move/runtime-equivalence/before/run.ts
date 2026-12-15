import { Cart, receipt } from "./src/shop";
console.log(receipt(new Cart().add(10).add(5.5)));
