// Copyright header stays put.
import { readFileSync } from "node:fs";

export const third = 3; // trailing comment travels

// a comment about second
export function second() {
  return readFileSync;
}
/** First. */
export function first() {
  return 1;
}
