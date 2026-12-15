import { readFile } from "node:fs/promises";
import type { Db } from "./db";
export * from "./other";
export { x as y, type T } from "./types";

/** License-ish file comment that is a JSDoc but attached to the first declaration. */
const PAGE = 50;

/**
 * Loads a user.
 * @param id the user id
 */
export async function getUser(db: Db, id: string): Promise<string> {
  const row = await db.query(id);
  return row.name;
}

export function over(a: string): string;
export function over(a: number): number;
export function over(a: any): any {
  return a;
}

export const config = {
  retries: 3,
  backoff: (n: number) => n * 1000,
  endpoints: ["a", "b", "c"],
};

export const short = { a: 1 };
export const handler = async (req: Request, res: Response): Promise<void> => {
  res.send(await req.json());
};
export const schema = z.object({ id: z.string(), name: z.string().min(1), email: z.string().email() }).strict();

/** A service. */
export class UserService<T> extends Base implements Svc {
  static instances = 0;
  private cache = new Map<string, T>();
  constructor(private db: Db) {
    super();
  }
  /** Lists. */
  list(page?: number): Promise<T[]>;
  list(page: number, size: number): Promise<T[]>;
  list(page?: number, size?: number): Promise<T[]> {
    return this.db.list(page, size);
  }
  get count(): number { return 1; }
  static {
    UserService.instances = 0;
  }
}

export interface User {
  id: string;
  /** Mail. */
  email: string;
  greet(name: string): void;
}

export type Pair = { a: number; b: number };
export enum Color { Red, Green = "g" }

function helper(x: number) {
  return x * 2;
}
export { helper };

app.use(router);
if (process.env.DEBUG) {
  console.log("debug enabled, this is a long statement that goes on");
}
export default UserService;
