export class Repo {
  #items: string[] = [];
  static make(): Repo {
    return new Repo();
  }
  findAt(i: number): string | undefined {
    return this.#items[i];
  }
  get count(): number {
    return this.#items.length;
  }
  set count(n: number) {
    this.#items.length = n;
  }
}
