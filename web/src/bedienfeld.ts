/** Die Reglergruppen links und rechts vom Gesicht, aufgebaut wie im alten FaceMaker. */

import { GRUPPEN, REGLER_NACH_NAME, type Gruppe, type Regler, type Werte } from "./regler";
import { aktuelleSprache, text } from "./texte";

/** Reihenfolge im Bedienfeld. Die Reihenfolge in `REGLER` ist eine andere, an ihr hängen die Links. */
export const ANORDNUNG: Record<"links" | "rechts", [Gruppe, string[]][]> = {
  links: [
    ["makeUp", ["lipStick", "rouge", "eyeShadow"]],
    ["nose", ["noseLength", "noseWidth", "noseBridge", "noseCartilage", "noseShape"]],
    ["eyebrows", ["eyebrowsShape", "eyebrowsColor", "eyebrowsLine", "eyebrowsLength"]],
    ["jaw", ["jawShape", "jawChin", "jawLength", "cheeksBone"]],
    ["outerface", ["earSize", "throatSize", "foreheadHeight"]],
    ["general", ["expression", "faceStyle", "skinDetails", "skinColor", "faceGender"]],
    ["origin", ["originAfrican", "originEastAsian", "originSouthAsian"]],
  ],
  rechts: [
    ["eyes", ["eyeDistance", "eyeHeight", "eyeSize", "eyeOpening", "eyeShape", "eyeColor", "eyeRotation", "eyeDepth"]],
    ["mouth", ["lipRatio", "mouthWidth", "mouthHeight", "mouthDepth", "mouthOverlap", "mouthVolume"]],
    ["hair", ["hairColor", "hairLength", "hairBangs", "hairParting", "hairWaves", "hairCoils", "hairStrands", "hairVolume", "hairGrey"]],
    ["beard", ["beardLength", "beardShape", "beardDensity"]],
    ["skin", ["faceAge", "skinFreckles", "skinMoles", "skinScar", "faceAsymmetry"]],
  ],
};

/** Diese Gruppen kamen später dazu und stehen am Anfang nur mit ihrem Titel da, so bleibt für die alten alles beim Alten. */
const ANFANGS_ZU: Gruppe[] = ["origin", "beard", "skin"];

interface Rueckruf {
  /** Während des Ziehens. */
  bewegt(name: string, wert: number): void;
  /** Nach dem Loslassen: ein Schritt für Rückgängig. */
  fertig(): void;
  /** Ein Regler wird angefasst. */
  angefasst(regler: Regler): void;
  /** Der Mauszeiger liegt über einem Regler, `null` heißt: über keinem mehr. */
  ueber(regler: Regler | null): void;
  hilfe(gruppe: Gruppe): void;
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

interface Abschnitt {
  id: Gruppe;
  huelle: HTMLElement;
  titel: HTMLElement;
  hilfe: HTMLButtonElement;
  marke: HTMLButtonElement;
  klappe: HTMLButtonElement;
  /** Höher heißt: später benutzt. */
  benutzt: number;
}

/** Höhe eines Titels, siehe stil.css. */
const KOPF = 26;
const KLAPPE = '<svg viewBox="0 0 12 12" aria-hidden="true"><path class="voll" d="M2 4h8L6 9z" /></svg>';
const PFEIL = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M10 9v5h5M10.5 13.5a7 7 0 1 1-1.5 5" /></svg>';

function neues<K extends keyof HTMLElementTagNameMap>(art: K, klasse = "", eltern?: Element): HTMLElementTagNameMap[K] {
  const e = document.createElement(art);
  if (klasse) e.className = klasse;
  if (e instanceof HTMLButtonElement) e.type = "button";
  eltern?.append(e);
  return e;
}

export class Bedienfeld {
  private readonly zeilen: Zeile[] = [];
  private readonly abschnitte: Abschnitt[] = [];
  /** Gruppen, die vom Rand gelöst sind, und die Lücke, die sie dort hinterlassen. */
  private readonly geloest = new Map<HTMLElement, HTMLElement>();

  private takt = 0;

  constructor(private readonly felder: HTMLElement, private readonly marken: HTMLElement, private readonly ruf: Rueckruf) {
    for (const seite of ["links", "rechts"] as const) {
      const spalte = felder.querySelector(`#${seite}`)!;
      const schluss = spalte.firstElementChild;
      for (const [id, namen] of ANORDNUNG[seite]) {
        const huelle = neues("section", "gruppe");
        spalte.insertBefore(huelle, schluss);
        const kopf = neues("header", "", huelle);
        const klappe = neues("button", "klappe", kopf);
        klappe.innerHTML = KLAPPE;
        const titel = neues("h2", "", kopf);
        titel.id = `gruppe-${id}`;
        huelle.setAttribute("aria-labelledby", titel.id);
        const hilfe = neues("button", "frage", kopf);
        hilfe.textContent = "?";
        hilfe.addEventListener("click", () => ruf.hilfe(id));
        const marke = neues("button", "", marken);
        marke.addEventListener("click", () => this.springe(id));
        const abschnitt: Abschnitt = { id, huelle, titel, hilfe, marke, klappe, benutzt: 0 };
        this.abschnitte.push(abschnitt);
        klappe.addEventListener("click", () => this.klappe(abschnitt, huelle.classList.contains("zu")));
        huelle.addEventListener("input", () => { abschnitt.benutzt = ++this.takt; });
        this.klappe(abschnitt, !ANFANGS_ZU.includes(id));
        for (const name of namen) this.zeilen.push(this.baueZeile(REGLER_NACH_NAME.get(name)!, huelle));
      }
    }
    for (const kopf of felder.querySelectorAll<HTMLElement>(".gruppe > header")) this.macheBeweglich(kopf);
    felder.addEventListener("scroll", () => this.markiere(), { passive: true });
    // Andere Breite oder fertig geladene Schrift: Es passt vielleicht mehr oder weniger Text an die Regler.
    new ResizeObserver(() => {
      for (const z of this.zeilen) this.zeigeWert(z);
      this.markiere();
    }).observe(felder.querySelector(".zeile")!);
    void document.fonts.ready.then(() => { for (const z of this.zeilen) this.zeigeWert(z); });
    this.beschrifte();
  }

  /**
   * Zeigt oder versteckt die Regler einer Gruppe. Reicht die Höhe der Spalte dann nicht mehr, schließen sich dort die am
   * längsten nicht benutzten. Auf dem Handy sind immer alle offen, siehe stil.css.
   */
  private klappe(a: Abschnitt, auf: boolean): void {
    this.stelle(a, auf);
    if (!auf) return;
    a.benutzt = ++this.takt;
    const spalte = a.huelle.parentElement!;
    const uebrig = () => spalte.scrollHeight - spalte.clientHeight;
    if (this.geloest.has(a.huelle) || getComputedStyle(spalte).overflowY !== "auto") return;
    const andere = this.abschnitte.filter((b) =>
      b !== a && b.huelle.parentElement === spalte && !this.geloest.has(b.huelle) && !b.huelle.classList.contains("zu"));
    while (andere.length && uebrig() > 1) {
      const aelteste = Math.min(...andere.map((b) => b.benutzt));
      const wahl = andere.filter((b) => b.benutzt === aelteste).sort((b, c) => b.huelle.offsetHeight - c.huelle.offsetHeight);
      const weg = wahl.find((b) => b.huelle.offsetHeight - KOPF >= uebrig()) ?? wahl.at(-1)!;
      this.stelle(weg, false);
      andere.splice(andere.indexOf(weg), 1);
    }
  }

  private stelle(a: Abschnitt, auf: boolean): void {
    a.huelle.classList.toggle("zu", !auf);
    a.klappe.setAttribute("aria-expanded", String(auf));
    if (auf) for (const z of this.zeilen) if (z.regler.gruppe === a.id) this.zeigeWert(z);
  }

  beschrifte(): void {
    const s = aktuelleSprache();
    this.marken.setAttribute("aria-label", text("gruppen"));
    for (const a of this.abschnitte) {
      a.titel.textContent = a.marke.textContent = GRUPPEN.find((g) => g.id === a.id)!.titel[s];
      a.klappe.setAttribute("aria-label", a.titel.textContent);
      a.hilfe.title = `${a.titel.textContent}: ${text("erklaerung")}`;
      a.hilfe.setAttribute("aria-label", a.hilfe.title);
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
    const ruhig = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const abschnitt = this.abschnitte.find((a) => a.id === gruppe)!;
    const { huelle } = abschnitt;
    if (huelle.classList.contains("zu")) this.klappe(abschnitt, true);
    if (!this.geloest.has(huelle)) huelle.scrollIntoView({ block: "start", behavior: ruhig ? "auto" : "smooth" });
    for (const a of this.abschnitte) a.huelle.classList.toggle("gewaehlt", a.huelle === huelle);
    setTimeout(() => huelle.classList.remove("gewaehlt"), 1200);
  }

  /** Alle Gruppen zurück an ihren Platz am Rand. */
  ordne(): void {
    for (const [huelle, luecke] of this.geloest) {
      huelle.classList.remove("geloest");
      huelle.removeAttribute("style");
      luecke.remove();
    }
    this.geloest.clear();
  }

  /** Wie damals: Am Titel lässt sich eine Gruppe über das Bild ziehen. Auf dem Handy bleibt sie in der Liste. */
  private macheBeweglich(kopf: HTMLElement): void {
    const huelle = kopf.parentElement!;
    let griff: { x: number; y: number; links: number; oben: number } | null = null;
    let gezogen = false;
    kopf.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || (e.target as Element).closest("button") || getComputedStyle(this.marken).display !== "none") return;
      const r = huelle.getBoundingClientRect();
      griff = { x: e.clientX, y: e.clientY, links: r.left, oben: r.top };
      kopf.setPointerCapture(e.pointerId);
    });
    kopf.addEventListener("pointermove", (e) => {
      if (!griff) return;
      const [dx, dy] = [e.clientX - griff.x, e.clientY - griff.y];
      gezogen ||= Math.hypot(dx, dy) >= 4;
      if (!this.geloest.has(huelle)) {
        if (Math.hypot(dx, dy) < 4) return;
        const { width, height } = huelle.getBoundingClientRect();
        const luecke = neues("div");
        luecke.style.height = `${height}px`;
        huelle.before(luecke);
        huelle.classList.add("geloest");
        huelle.style.width = `${width}px`;
        this.geloest.set(huelle, luecke);
      }
      // Der Titel bleibt immer erreichbar.
      huelle.style.left = `${Math.max(60 - huelle.offsetWidth, Math.min(innerWidth - 60, griff.links + dx))}px`;
      huelle.style.top = `${Math.max(0, Math.min(innerHeight - 26, griff.oben + dy))}px`;
    });
    const ende = () => { griff = null; };
    kopf.addEventListener("pointerdown", () => { gezogen = false; });
    kopf.addEventListener("click", (e) => {
      const a = this.abschnitte.find((b) => b.huelle === huelle);
      if (a && !gezogen && !(e.target as Element).closest("button")) this.klappe(a, huelle.classList.contains("zu"));
    });
    kopf.addEventListener("pointerup", ende);
    kopf.addEventListener("pointercancel", ende);
  }

  private baueZeile(regler: Regler, abschnitt: HTMLElement): Zeile {
    const huelle = neues("div", "zeile", abschnitt);
    const titel = neues("label", "", huelle);
    const schiene = neues("div", "schiene", huelle);
    const eingabe = neues("input", "", schiene);
    const links = neues("small", "", schiene);
    const rechts = neues("small", "", schiene);
    const wert = neues("output", "", schiene);
    const neu = neues("button", "rund", huelle);
    neu.innerHTML = PFEIL;

    eingabe.type = "range";
    eingabe.id = `regler-${regler.name}`;
    titel.htmlFor = eingabe.id;
    wert.htmlFor.value = eingabe.id;
    [eingabe.min, eingabe.max, eingabe.step] = ["0", "100", "any"];
    eingabe.value = String(regler.standard * 100);
    schiene.style.setProperty("--start", String(regler.standard));
    if (regler.art === "besonders" && regler.verlauf) {
      huelle.classList.add("farbig");
      eingabe.style.setProperty("--verlauf", `linear-gradient(90deg, ${regler.verlauf.join(", ")})`);
    }

    const zeile: Zeile = { regler, huelle, titel, eingabe, wert, enden: [links, rechts], neu };
    huelle.dataset.regler = regler.name;
    huelle.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") this.ruf.ueber(regler); });
    huelle.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") this.ruf.ueber(null); });
    eingabe.addEventListener("pointerdown", () => this.ruf.angefasst(regler));
    eingabe.addEventListener("input", () => {
      this.rasteEin(zeile);
      this.zeigeWert(zeile);
      this.ruf.bewegt(regler.name, Number(eingabe.value) / 100);
    });
    eingabe.addEventListener("change", () => this.ruf.fertig());
    eingabe.addEventListener("keydown", (e) => this.taste(e, zeile));
    neu.addEventListener("click", () => this.aendere(zeile, regler.standard * 100));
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

  /** Regler mit benannten Stufen zeigen die aktuelle unter dem Griff, dafür weicht die Beschriftung am Ende. */
  private zeigeWert(z: Zeile): void {
    const s = aktuelleSprache();
    const w = Number(z.eingabe.value);
    const { stufen } = z.regler;
    const zahl = String(Math.round(w));
    const stufe = stufen.length > 2 ? stufen[Math.round((w / 100) * (stufen.length - 1))][s] : "";
    z.wert.textContent = stufe;
    z.wert.parentElement!.style.setProperty("--ort", String(w / 100));
    z.huelle.classList.toggle("geaendert", Math.abs(w - z.regler.standard * 100) > 0.05);
    if (stufe) {
      const mitte = z.wert.getBoundingClientRect();
      const [links, rechts] = z.enden.map((e) => e.getBoundingClientRect());
      z.enden[0].style.visibility = mitte.left < links.right + 3 ? "hidden" : "";
      z.enden[1].style.visibility = mitte.right > rechts.left - 3 ? "hidden" : "";
    }
    // Ohne offenes Haar bewirken Wellen, Strähnen und Volumen nichts.
    if (z.regler.name === "hairLength") this.felder.classList.toggle("ohne-frisur", w === 0);
    if (z.regler.name === "beardLength") this.felder.classList.toggle("ohne-bart", w === 0);
    z.eingabe.setAttribute("aria-valuetext", stufe ? `${zahl}, ${stufe}` : `${zahl}, ${stufen[0][s]} – ${stufen[1][s]}`);
  }

  private markiere(): void {
    const oben = this.felder.getBoundingClientRect().top + 60;
    let aktiv = this.abschnitte[0];
    for (const a of this.abschnitte) if (a.huelle.getBoundingClientRect().top <= oben) aktiv = a;
    for (const a of this.abschnitte) {
      if (a === aktiv) a.marke.setAttribute("aria-current", "true");
      else a.marke.removeAttribute("aria-current");
    }
  }
}
