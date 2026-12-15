import { Repo } from "./repo";
const r = Repo.create();
r.size = 2;
export const first = r.find(0) ?? String(r.size);
