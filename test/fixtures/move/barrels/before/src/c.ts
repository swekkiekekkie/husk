import { foo } from "./index";
import { foo as viaStar } from "./star";
export const r = foo() + viaStar();
