export class Repo {
  #rows: string[] = [];
  static create(): Repo {
    return new Repo();
  }
  find(i: number): string | undefined {
    return this.#rows[i];
  }
  get size(): number {
    return this.#rows.length;
  }
  set size(n: number) {
    this.#rows.length = n;
  }
}
