/** Rückgängig und Wiederholen für beliebige Zustände. */
export class Verlauf<T> {
  private readonly stapel: T[];
  private stelle = 0;

  constructor(anfang: T, private readonly gleich: (a: T, b: T) => boolean, private readonly laenge = 200) {
    this.stapel = [anfang];
  }

  merke(zustand: T): void {
    if (this.gleich(zustand, this.stapel[this.stelle])) return;
    this.stapel.splice(this.stelle + 1, Infinity, zustand);
    if (this.stapel.length > this.laenge) this.stapel.shift();
    this.stelle = this.stapel.length - 1;
  }

  get kannZurueck(): boolean {
    return this.stelle > 0;
  }

  get kannVor(): boolean {
    return this.stelle < this.stapel.length - 1;
  }

  zurueck(): T {
    if (this.kannZurueck) this.stelle--;
    return this.stapel[this.stelle];
  }

  vor(): T {
    if (this.kannVor) this.stelle++;
    return this.stapel[this.stelle];
  }
}
