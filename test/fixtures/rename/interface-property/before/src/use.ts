import type { Book } from "./types";
export const b: Book = { name: "Dune", pages: 412 };
export function label(book: Book): string {
  const { name } = book;
  return `${name} (${book.pages})`;
}
export const n = b.name;
