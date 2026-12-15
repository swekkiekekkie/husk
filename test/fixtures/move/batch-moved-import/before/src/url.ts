import { parseHost } from "./parse";
export class URLish {
  host(s: string) {
    return parseHost(s);
  }
}
export const keep = 1;
