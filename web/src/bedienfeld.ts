/** Die Reglerliste mit Sprungmarken. */

import { GRUPPEN, REGLER, type Gruppe, type Regler, type Werte } from "./regler";
import { aktuelleSprache, text } from "./texte";

interface Rueckruf {
  /** Während des Ziehens. */
  bewegt(name: string, wert: number): void;
  /** Nach dem Loslassen: ein Schritt für Rückgängig. */
  fertig(): void;
  /** Ein Regler wird angefasst. */
  angefasst(regler: Regler): void;
}

interface Zeile {
  regler: Regler;
  huelle: HTMLElement;
  titel: HTMLLabelElement;
  eingabe: HTMLInputElement;
  wert: HTMLOutputElement;
  enden: [HTMLElement, HTMLElement];
  neu: HTMLButtonElement;
}

function neues<K extends keyof HTMLElementTagNameMap>(art: K, klasse = "", eltern?: Element): HTMLElementTagNameMap[K] {
  const e = document.createElement(art);
  if (klasse) e.className = klasse;
  eltern?.append(e);
  return e;
}

export class Bedienfeld {
  private readonly zeilen: Zeile[] = [];
  private readonly abschnitte = new Map<Gruppe, { huelle: HTMLElement; titel: HTMLElement; marke: HTMLButtonElement }>();

  constructor(private readonly liste: HTMLElement, private readonly marken: HTMLElement, private readonly ruf: Rueckruf) {
    for (const g of GRUPPEN) {
      const huelle = neues("section", "", liste);
      const titel = neues("h2", "", huelle);
      titel.id = `gruppe-${g.id}`;
      huelle.setAttribute("aria-labelledby", titel.id);
      const marke = neues("button", "", marken);
      marke.type = "button";
      marke.addEventListener("click", () => this.springe(g.id));
      this.abschnitte.set(g.id, { huelle, titel, marke });
      for (const r of REGLER) if (r.gruppe === g.id) this.zeilen.push(this.baueZeile(r, huelle));
    }
    liste.addEventListener("scroll", () => this.markiere(), { passive: true });
    this.beschrifte();
    this.markiere();
  }

  beschrifte(): void {
    const s = aktuelleSprache();
    this.marken.setAttribute("aria-label", text("gruppen"));
    for (const g of GRUPPEN) {
      const a = this.abschnitte.get(g.id)!;
      a.titel.textContent = a.marke.textContent = g.titel[s];
    }
    for (const z of this.zeilen) {
      z.titel.textContent = z.regler.titel[s];
      z.enden[0].textContent = z.regler.stufen[0][s];
      z.enden[1].textContent = z.regler.stufen.at(-1)![s];
      z.neu.title = `${z.regler.titel[s]} ${text("zuruecksetzen")}`;
      z.neu.setAttribute("aria-label", z.neu.title);
      this.zeigeWert(z);
    }
  }

  setze(werte: Werte): void {
    for (const z of this.zeilen) {
      z.eingabe.value = String(werte[z.regler.name] * 100);
      this.zeigeWert(z);
    }
  }

  springe(gruppe: Gruppe): void {
    const sanft = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const ziel = this.abschnitte.get(gruppe)!.huelle;
    this.liste.scrollTo({ top: ziel.offsetTop - this.liste.offsetTop, behavior: sanft ? "smooth" : "auto" });
    for (const [id, a] of this.abschnitte) a.huelle.classList.toggle("gewaehlt", id === gruppe);
    setTimeout(() => ziel.classList.remove("gewaehlt"), 1200);
  }

  private baueZeile(regler: Regler, abschnitt: HTMLElement): Zeile {
    const huelle = neues("div", "zeile", abschnitt);
    const titel = neues("label", "", huelle);
    const wert = neues("output", "", huelle);
    const neu = neues("button", "neu", huelle);
    neu.type = "button";
    neu.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5v5h5M5.5 10a7.5 7.5 0 1 1-1 4" /></svg>';
    const eingabe = neues("input", "", huelle);
    const links = neues("small", "", huelle);
    const rechts = neues("small", "", huelle);

    eingabe.type = "range";
    eingabe.id = `regler-${regler.name}`;
    titel.htmlFor = eingabe.id;
    wert.htmlFor.value = eingabe.id;
    [eingabe.min, eingabe.max, eingabe.step] = ["0", "100", "any"];
    eingabe.value = String(regler.standard * 100);
    if (regler.art === "besonders" && regler.verlauf) {
      huelle.classList.add("farbig");
      eingabe.style.setProperty("--verlauf", `linear-gradient(90deg, ${regler.verlauf.join(", ")})`);
    }

    const zeile: Zeile = { regler, huelle, titel, eingabe, wert, enden: [links, rechts], neu };
    eingabe.addEventListener("pointerdown", () => this.ruf.angefasst(regler));
    eingabe.addEventListener("input", () => {
      this.rasteEin(zeile);
      this.zeigeWert(zeile);
      this.ruf.bewegt(regler.name, Number(eingabe.value) / 100);
    });
    eingabe.addEventListener("change", () => this.ruf.fertig());
    eingabe.addEventListener("keydown", (e) => this.taste(e, zeile));
    neu.addEventListener("click", () => this.stelleZurueck(zeile));
    return zeile;
  }

  /** Mit `step=any` sind die Pfeiltasten zu grob, deshalb eigene Schritte: 1, mit Umschalt 10. */
  private taste(e: KeyboardEvent, z: Zeile): void {
    const richtung = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    if (!richtung || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    this.ruf.angefasst(z.regler);
    this.aendere(z, Math.round(Number(z.eingabe.value)) + richtung * (e.shiftKey ? 10 : 1));
  }

  private stelleZurueck(z: Zeile): void {
    this.aendere(z, z.regler.standard * 100);
    z.eingabe.focus(); // der Knopf verschwindet, der Fokus soll nicht verloren gehen
  }

  private aendere(z: Zeile, wert: number): void {
    z.eingabe.value = String(wert);
    this.zeigeWert(z);
    this.ruf.bewegt(z.regler.name, Number(z.eingabe.value) / 100);
    this.ruf.fertig();
  }

  /** Kleiner Rastpunkt am Ausgangswert, damit man ihn beim Ziehen wiederfindet. */
  private rasteEin(z: Zeile): void {
    const standard = z.regler.standard * 100;
    if (Math.abs(Number(z.eingabe.value) - standard) < 1.2) z.eingabe.value = String(standard);
  }

  private zeigeWert(z: Zeile): void {
    const s = aktuelleSprache();
    const w = Number(z.eingabe.value);
    const { stufen, standard } = z.regler;
    const zahl = String(Math.round(w));
    const stufe = stufen.length > 2 ? stufen[Math.round((w / 100) * (stufen.length - 1))][s] : "";
    z.wert.textContent = stufe || zahl;
    z.eingabe.setAttribute("aria-valuetext", stufe ? `${zahl}, ${stufe}` : `${zahl}, ${stufen[0][s]} – ${stufen[1][s]}`);
    z.huelle.classList.toggle("geaendert", Math.abs(w - standard * 100) > 0.05);
  }

  private markiere(): void {
    const l = this.liste;
    let aktiv: Gruppe = GRUPPEN[0].id;
    for (const [id, a] of this.abschnitte) {
      if (a.huelle.offsetTop - l.offsetTop <= l.scrollTop + 60) aktiv = id;
    }
    for (const [id, a] of this.abschnitte) {
      if (id === aktiv) a.marke.setAttribute("aria-current", "true");
      else a.marke.removeAttribute("aria-current");
    }
  }
}
