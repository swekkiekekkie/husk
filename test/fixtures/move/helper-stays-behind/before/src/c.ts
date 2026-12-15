import { foo, type T } from "./a";
import { foo as f2 } from "./a";
export const r: T = { a: foo(1) + f2(2) };
