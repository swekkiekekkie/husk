import { Repo } from "./repo";
const r = Repo.make();
r.count = 2;
export const first = r.findAt(0) ?? String(r.count);
