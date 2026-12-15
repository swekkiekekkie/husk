import type { Book } from "./types";
export const b: Book = { title: "Dune", pages: 412 };
export function label(book: Book): string {
  const { title: name } = book;
  return `${name} (${book.pages})`;
}
export const n = b.title;
