import { type T } from "./a";
import { foo as f2, foo } from "./b";
export const r: T = { a: foo(1) + f2(2) };
