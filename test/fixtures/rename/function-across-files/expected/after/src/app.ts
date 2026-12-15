import { fetchUser } from "./index";
import { fetchUser as load } from "./user";
import * as all from "./star";

export const api = { getUser: fetchUser };
export const both = fetchUser("a") + load("b") + all.fetchUser("c");
