import { parseHost } from "./host";

export class URLish {
  host(s: string) {
    return parseHost(s);
  }
}
