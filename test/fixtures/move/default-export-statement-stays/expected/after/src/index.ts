import { client } from "./client";

export function create() {
  return { get: (u: string) => u };
}
export default client;
