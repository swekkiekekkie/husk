// Copyright header stays put.
import { readFileSync } from "node:fs";

/** First. */
export function first() {
  return 1;
}

// a comment about second
export function second() {
  return readFileSync;
}
export const third = 3; // trailing comment travels
