import { getUser } from "./index";
import { getUser as load } from "./user";
import * as all from "./star";

export const api = { getUser };
export const both = getUser("a") + load("b") + all.getUser("c");
