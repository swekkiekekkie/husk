import { db } from "../db";
export function get(k: string) {
  return db.get(k);
}
