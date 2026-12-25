/**
 * Offenes Haar aus schmalen Strähnen. Länge und Wellen kommen von den Reglern, das Bildmodell macht daraus echtes Haar.
 *
 * Jede Strähne wächst aus einem festen Punkt der Kopfhaut, wird vom Scheitel zur Seite gekämmt und fällt dann über Kopf,
 * Hals und Schultern. Sie behält bei jeder Länge gleich viele Punkte, damit das KI-Bild beim Ziehen an ihr haften bleibt.
 */

import { BufferAttribute, BufferGeometry, Sphere, Vector3 } from "three";
import type { Netz } from "./modelle";
import { zwischenStufen, type Werte } from "./regler";
import { zufallsfolge } from "./zufall";

const STRAEHNEN = 5000;
const LEITEN = 170;
/** Punkte je Strähne, an jedem stehen zwei Ecken nebeneinander. Der Shader zählt sie ab. */
export const PUNKTE = 60;
/** So viele Punkte braucht eine Locke, mit weniger wird sie eckig wie Kreppeisen. */
const JE_LOCKE = 12;
const SCHRITT = 0.06;
const SCHRITTE = 54;
/** Mitte des Kopfes, von hier aus wird gemessen, wo seine Oberfläche liegt. */
const MITTE = [0, 0.12, -0.38];
const KARTE = { b: 48, h: 32 };
const RUMPF = { x: 1.25, oben: -0.4, unten: -1.95, b: 40, h: 50 };

/** Blick voraus nach unten: Abstand und welcher Teil des Wegs jetzt schon fällig ist. */
const VORAUS = [[0.06, 0.5], [0.14, 0.3], [0.26, 0.18]];

/** Zu den fünf Stufen des Reglers: längste Strähne und Höhe, auf der das Haar endet. */
const LAENGEN = [0, 0.42, 1.5, 2.2, 3.2];
const ENDEN = [0.3, -0.05, -0.5, -0.82, -1.35];
/** Aus welchem Stück des Haaransatzes der Pony wächst und auf welcher Höhe er endet. */
const PONY = { ab: -0.25, ueber: 0.4, breit: 0.36, kurz: 0.42, lang: 0.17 };
/** Steht statt der Seite der Schulter bei Strähnen, die in die Stirn fallen. */
const PONYHAAR = 2;
/** So weit steht krauses Haar bei jeder Stufe der Länge vom Kopf ab. */
const AFRO = [0.02, 0.08, 0.2, 0.3, 0.4];

/** Alle Reglerwerte der Frisur als Schlüssel. Ohne offenes Haar zählt nur, dass keines da ist. */
export const frisurVon = (w: Werte): string =>
  w.hairLength ? [w.hairLength, w.hairWaves, w.hairCoils, w.hairBangs, w.hairParting, w.hairStrands, w.hairVolume].join(" ") : "";

const klemme = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const weich = (von: number, bis: number, x: number) => {
  const t = klemme((x - von) / (bis - von));
  return t * t * (3 - 2 * t);
};
const stufe = (wert: number, liste: number[]) => {
  const [i, anteil] = zwischenStufen(wert, liste.length);
  return liste[i] + (liste[i + 1] - liste[i]) * anteil;
};

/** Wie weit krauses Haar insgesamt absteht. */
export const afroweite = (w: Werte): number => (w.hairLength ? w.hairCoils * stufe(w.hairLength, AFRO) * (0.7 + 0.6 * w.hairVolume) : 0);

interface Wurzel {
  ecken: [number, number, number];
  anteile: [number, number, number];
  /** Texturstelle, von der die Strähne ihre Farbe hat. */
  u: number;
  v: number;
  /** Vier feste Zufallszahlen: Lage über der Kopfhaut, Länge, Versatz, Ton. */
  z: [number, number, number, number];
  /** Seite des Scheitels, -1 oder 1. */
  seite: number;
  leit: number;
  phase: number;
  /** Ort auf dem Kopf im Durchschnittsgesicht und die eigene Zufallszahl der Welle. */
  ort: Vector3;
  eigen: number;
  /** 1 direkt am Haaransatz, 0 weiter innen. Am Rand sind die Haare dünn und manche ganz kurz. */
  rand: number;
}

interface Form {
  schluessel: string;
  position: Float32Array;
  normal: Float32Array;
  haar: Float32Array;
}

export class Frisur {
  readonly geometrie = new BufferGeometry();
  private readonly wurzeln: Wurzel[] = [];
  /** Die letzten Formen. Beim Einblenden eines KI-Bildes wechselt die Szene mehrmals zwischen zwei Ständen. */
  private readonly formen: Form[] = [];
  private readonly wirksam: Set<string>;
  private readonly linien = new Float32Array(STRAEHNEN * PUNKTE * 3);
  private readonly bogen = new Float32Array(STRAEHNEN);
  private readonly auf = [0, 0, 0];
  /** Fällt die Strähne vor (1) oder hinter (-1) der Schulter? */
  private readonly schulter = new Int8Array(STRAEHNEN);
  private gemessen = "";
  private gelegt = "";
  private gescheitelt = NaN;
  private readonly kopf = new Float32Array(KARTE.b * KARTE.h);
  private readonly vorn = new Float32Array(RUMPF.b * RUMPF.h);
  private readonly hinten = new Float32Array(RUMPF.b * RUMPF.h);

  /** `deckung` sagt, wie viel Haar die Kopfhaut an einer Texturstelle trägt, von 0 bis 1. */
  constructor(private readonly gesicht: Netz, private readonly pullover: Netz, deckung: (u: number, v: number) => number) {
    this.setzeWurzeln(deckung);
    const benutzt = new Set(this.wurzeln.flatMap((w) => w.ecken));
    this.wirksam = new Set(["male", "cartoon", ...gesicht.bewegen(benutzt, 0.004)]);

    const n = STRAEHNEN * PUNKTE * 2;
    const g = this.geometrie;
    const uv = new Float32Array(n * 2);
    const index = new Uint32Array(STRAEHNEN * (PUNKTE - 1) * 6);
    let e = 0;
    let k = 0;
    for (const w of this.wurzeln) {
      for (let i = 0; i < PUNKTE; i++) for (const seite of [-1, 1]) {
        // Die Farbe kommt von der Kopfhaut an der Wurzel, so gehen beide ohne Rand ineinander über.
        uv[2 * e] = w.u + seite * 0.003;
        uv[2 * e + 1] = w.v + 0.012 * (i / PUNKTE);
        e++;
      }
      for (let i = 0; i < PUNKTE - 1; i++) {
        const a = e - 2 * PUNKTE + 2 * i;
        index.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], k);
        k += 6;
      }
    }
    g.setIndex(new BufferAttribute(index, 1));
    g.setAttribute("uv", new BufferAttribute(uv, 2));
    for (const name of ["position", "normal", "kiPunkt0", "kiPunkt1", "kiNormale0", "kiNormale1"]) {
      g.setAttribute(name, new BufferAttribute(new Float32Array(n * 3), 3));
    }
    g.setAttribute("haar", new BufferAttribute(new Float32Array(n * 4), 4));
    g.boundingSphere = new Sphere(new Vector3(0, -0.4, 0), 4);
  }

  /** Bringt das Haar in Form. Die Netze von Gesicht und Pullover müssen schon verformt sein. */
  forme(werte: Werte, gewichte: Map<string, number>): void {
    const laenge = werte.hairLength;
    const wirkt = [...gewichte].filter(([n]) => this.wirksam.has(n.split("|")[0]));
    const schluessel = JSON.stringify([frisurVon(werte), wirkt]);
    if (this.formen[0]?.schluessel === schluessel) return;
    const i = this.formen.findIndex((f) => f.schluessel === schluessel);
    let form: Form;
    if (i > 0) [form] = this.formen.splice(i, 1);
    else {
      const n = STRAEHNEN * PUNKTE * 2;
      form = (this.formen.length > 2 && this.formen.pop()) || {
        schluessel, position: new Float32Array(n * 3), normal: new Float32Array(n * 3), haar: new Float32Array(n * 4),
      };
      form.schluessel = schluessel;
      const koerper = JSON.stringify(wirkt);
      if (laenge && this.gemessen !== koerper) {
        this.messeKopf();
        this.messeRumpf();
        this.gemessen = koerper;
      }
      this.scheitle((werte.hairParting - 0.5) / 2);
      const lage = JSON.stringify([laenge, laenge && [werte.hairVolume, werte.hairCoils, werte.hairBangs, werte.hairParting], wirkt]);
      if (this.gelegt !== lage) this.lege(laenge, werte.hairVolume, werte.hairCoils, werte.hairBangs);
      this.gelegt = lage;
      this.baueBaender(form, laenge, werte.hairWaves, werte.hairStrands, werte.hairCoils);
    }
    this.formen.unshift(form);
    for (const name of ["position", "normal", "haar"] as const) {
      const ziel = this.geometrie.getAttribute(name) as BufferAttribute;
      ziel.array = form[name];
      ziel.needsUpdate = true;
    }
  }

  private setzeWurzeln(deckung: (u: number, v: number) => number): void {
    const zufall = zufallsfolge(11);
    const uv = this.gesicht.geometrie.getAttribute("uv");
    const ort = this.gesicht.geometrie.getAttribute("position");
    const index = this.gesicht.geometrie.getIndex()!;
    const ecke = (e: number) => new Vector3(ort.getX(e), ort.getY(e), ort.getZ(e));
    const dreiecke: [number, number, number][] = [];
    const summe: number[] = [];
    let gesamt = 0;
    for (let i = 0; i < index.count; i += 3) {
      const d = [index.getX(i), index.getX(i + 1), index.getX(i + 2)] as [number, number, number];
      const [u, v] = [0, 1].map((k) => (uv.getComponent(d[0], k) + uv.getComponent(d[1], k) + uv.getComponent(d[2], k)) / 3);
      const [a, b, c] = d.map(ecke);
      if ((a.y + b.y + c.y) / 3 < -0.32 || v < 0.4 || deckung(u, v) < 0.3) continue; // unten in der Textur liegen Wimpern
      gesamt += b.clone().sub(a).cross(c.clone().sub(a)).length();
      dreiecke.push(d);
      summe.push(gesamt);
    }
    const orte: Vector3[] = [];
    // Von mehreren Vorschlägen gewinnt der mit dem größten Abstand zu allen bisherigen Wurzeln. Das verteilt sie gleichmäßig.
    const raster = new Map<string, Vector3[]>();
    const feld = (x: number) => Math.floor(x / 0.05);
    const abstand = (p: Vector3) => {
      let nah = 0.0025;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
        for (const q of raster.get(`${feld(p.x) + i} ${feld(p.y) + j} ${feld(p.z) + k}`) ?? []) nah = Math.min(nah, q.distanceToSquared(p));
      }
      return nah;
    };
    const vorschlag = () => {
      const ziel = zufall() * gesamt;
      let [unten, oben] = [0, summe.length - 1];
      while (unten < oben) {
        const m = (unten + oben) >> 1;
        if (summe[m] < ziel) unten = m + 1;
        else oben = m;
      }
      const d = dreiecke[unten];
      let [a, b] = [zufall(), zufall()];
      if (a + b > 1) [a, b] = [1 - a, 1 - b];
      const anteile: [number, number, number] = [1 - a - b, a, b];
      const [u, v] = [0, 1].map((k) => d.reduce((s, e, j) => s + uv.getComponent(e, k) * anteile[j], 0));
      if (deckung(u, v) < 0.3 + 0.6 * zufall()) return null;
      const p = new Vector3();
      d.forEach((e, j) => p.addScaledVector(ecke(e), anteile[j]));
      return { d, anteile, u, v, p };
    };
    while (this.wurzeln.length < STRAEHNEN) {
      let bester: ReturnType<typeof vorschlag> = null;
      let weiteste = -1;
      for (let i = 0; i < 8; i++) {
        const neu = vorschlag();
        const weite = neu ? abstand(neu.p) : -1;
        if (weite > weiteste) [bester, weiteste] = [neu, weite];
      }
      if (!bester) continue;
      const { d, anteile, p } = bester;
      let { u, v } = bester;
      // Am Haaransatz ist die Textur zur Haut hin ausgeblichen, die Farbe kommt deshalb von etwas weiter oben.
      let rand = 0;
      for (let i = 0; i < 12 && deckung(u, v - 0.02) < 0.99; i++) {
        rand = Math.min(1, rand + 0.34);
        v += 0.01;
        u += 0.004 * Math.sign(u - 0.5);
      }
      orte.push(p);
      const platz = `${feld(p.x)} ${feld(p.y)} ${feld(p.z)}`;
      raster.set(platz, [...(raster.get(platz) ?? []), p]);
      const z = [zufall(), zufall(), zufall(), zufall()] as Wurzel["z"];
      const eigen = this.wurzeln.length < LEITEN ? zufall() * 2 * Math.PI : zufall() - 0.5;
      this.wurzeln.push({ ecken: d, anteile, u, v, z, seite: 1, leit: 0, phase: 0, rand, ort: p, eigen });
    }
  }

  /** Jede Strähne schließt sich der nächsten Leitsträhne auf ihrer Seite des Scheitels an, so entstehen Partien. */
  private scheitle(x: number): void {
    if (this.gescheitelt === x) return;
    this.gescheitelt = x;
    this.gelegt = "";
    this.wurzeln.forEach((w, nr) => {
      w.seite = w.ort.x < x ? -1 : 1;
      w.leit = nr;
      if (nr < LEITEN) {
        w.phase = w.eigen;
        return;
      }
      let nah = Infinity;
      for (let j = 0; j < LEITEN; j++) {
        const q = this.wurzeln[j];
        const abstand = q.ort.distanceToSquared(w.ort) + (q.seite === w.seite ? 0 : 1);
        if (abstand < nah) [nah, w.leit] = [abstand, j];
      }
      w.phase = this.wurzeln[w.leit].phase + w.eigen;
    });
  }

  /** Abstand der Kopfoberfläche von MITTE, je Richtung. */
  private messeKopf(): void {
    const { b, h } = KARTE;
    const karte = this.kopf.fill(0);
    const ort = this.gesicht.geometrie.getAttribute("position").array;
    for (let i = 0; i < ort.length; i += 3) {
      if (ort[i + 1] < -0.58) continue; // die Schultern zählen zum Rumpf
      const [x, y, z] = [ort[i] - MITTE[0], ort[i + 1] - MITTE[1], ort[i + 2] - MITTE[2]];
      const r = Math.hypot(x, y, z);
      const s = Math.floor(((Math.atan2(x, z) / Math.PI + 1) / 2) * b) % b;
      const t = Math.min(h - 1, Math.floor((Math.acos(klemme(y / r, -1, 1)) / Math.PI) * h));
      karte[t * b + s] = Math.max(karte[t * b + s], r);
    }
    for (let runde = 0; runde < 6; runde++) this.fuelle(karte, b, h, true);
    // Einmal glätten, sonst zeichnen sich die Felder der Karte im Haar ab.
    const alt = karte.slice();
    for (let t = 0; t < h; t++) for (let s = 0; s < b; s++) {
      let [summe, zahl] = [0, 0];
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const w = alt[klemme(t + j, 0, h - 1) * b + ((s + i + b) % b)];
        if (w) [summe, zahl] = [summe + w, zahl + 1];
      }
      karte[t * b + s] = zahl ? summe / zahl : 0;
    }
  }

  /** Leere Felder bekommen den Mittelwert ihrer gefüllten Nachbarn. */
  private fuelle(karte: Float32Array, b: number, h: number, rund: boolean): void {
    const alt = karte.slice();
    for (let t = 0; t < h; t++) for (let s = 0; s < b; s++) {
      if (alt[t * b + s]) continue;
      let [summe, zahl] = [0, 0];
      for (const [i, j] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const x = rund ? (s + i + b) % b : s + i;
        const w = x < 0 || x >= b || t + j < 0 || t + j >= h ? 0 : alt[(t + j) * b + x];
        if (w) [summe, zahl] = [summe + w, zahl + 1];
      }
      if (zahl) karte[t * b + s] = summe / zahl;
    }
  }

  private kopfradius(x: number, y: number, z: number, r: number): number {
    const { b, h } = KARTE;
    const s = ((Math.atan2(x, z) / Math.PI + 1) / 2) * b - 0.5;
    const t = klemme((Math.acos(klemme(y / r, -1, 1)) / Math.PI) * h - 0.5, 0, h - 1.001);
    const s0 = Math.floor(s);
    const t0 = Math.floor(t);
    const fs = s - s0;
    const ft = t - t0;
    const k = this.kopf;
    const links = (s0 + b) % b;
    const rechts = (s0 + 1) % b;
    const reihe = t0 * b;
    return (k[reihe + links] * (1 - fs) + k[reihe + rechts] * fs) * (1 - ft)
      + (k[reihe + b + links] * (1 - fs) + k[reihe + b + rechts] * fs) * ft;
  }

  /** Wie weit Brust und Rücken reichen, je Feld von vorn gesehen. 0 heißt: hier ist kein Rumpf. */
  private messeRumpf(): void {
    const { b, h } = RUMPF;
    this.vorn.fill(0);
    this.hinten.fill(0);
    const setze = (x: number, y: number, z: number) => {
      const s = Math.floor(((x / RUMPF.x + 1) / 2) * b);
      const t = Math.floor(((RUMPF.oben - y) / (RUMPF.oben - RUMPF.unten)) * h);
      if (s < 0 || s >= b || t < 0 || t >= h) return;
      const i = t * b + s;
      this.vorn[i] = this.vorn[i] ? Math.max(this.vorn[i], z) : z;
      this.hinten[i] = this.hinten[i] ? Math.min(this.hinten[i], z) : z;
    };
    for (const netz of [this.pullover, this.gesicht]) {
      const p = netz.geometrie.getAttribute("position").array;
      const d = netz.geometrie.getIndex()!.array;
      for (let i = 0; i < d.length; i += 3) {
        const [e, f, g] = [d[i] * 3, d[i + 1] * 3, d[i + 2] * 3];
        if (netz === this.gesicht && p[e + 1] > -0.56) continue;
        for (const [u, v] of [[1, 0], [0, 1], [0, 0], [0.34, 0.33], [0.5, 0.5], [0, 0.5], [0.5, 0]]) {
          const w = 1 - u - v;
          setze(p[e] * u + p[f] * v + p[g] * w, p[e + 1] * u + p[f + 1] * v + p[g + 1] * w, p[e + 2] * u + p[f + 2] * v + p[g + 2] * w);
        }
      }
    }
    // Leere Lücken füllen und etwas verbreitern, dann glätten, sonst zeichnen sich die Felder im Haar ab.
    for (const [karte, zeichen] of [[this.vorn, 1], [this.hinten, -1]] as const) {
      for (const glatt of [false, true]) {
        const alt = karte.slice();
        for (let t = 0; t < h; t++) for (let s = 0; s < b; s++) {
          let [aussen, summe, zahl] = [-Infinity, 0, 0];
          for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
            if (s + i < 0 || s + i >= b || t + j < 0 || t + j >= h || !alt[(t + j) * b + s + i]) continue;
            const z = alt[(t + j) * b + s + i];
            aussen = Math.max(aussen, z * zeichen);
            summe += z;
            zahl++;
          }
          if (zahl) karte[t * b + s] = glatt ? summe / zahl : aussen * zeichen;
        }
      }
    }
  }

  /** So weit muss ein Punkt nach vorn (positiv) oder hinten, damit er mit `abstand` neben dem Rumpf liegt. */
  private ausRumpf(x: number, y: number, z: number, vorn: boolean, abstand: number): number {
    const { b, h } = RUMPF;
    const s = klemme(((x / RUMPF.x + 1) / 2) * b - 0.5, 0, b - 1.001);
    const t = ((RUMPF.oben - y) / (RUMPF.oben - RUMPF.unten)) * h - 0.5;
    if (t < 0 || t >= h - 1) return 0;
    const s0 = Math.floor(s);
    const t0 = Math.floor(t);
    const fs = s - s0;
    const ft = t - t0;
    const karte = vorn ? this.vorn : this.hinten;
    const i = t0 * b + s0;
    // Felder ohne Rumpf zählen nicht mit.
    const g0 = karte[i] ? (1 - fs) * (1 - ft) : 0;
    const g1 = karte[i + 1] ? fs * (1 - ft) : 0;
    const g2 = karte[i + b] ? (1 - fs) * ft : 0;
    const g3 = karte[i + b + 1] ? fs * ft : 0;
    const gewicht = g0 + g1 + g2 + g3;
    if (gewicht < 0.05) return 0;
    const rand = (karte[i] * g0 + karte[i + 1] * g1 + karte[i + b] * g2 + karte[i + b + 1] * g3) / gewicht;
    return vorn ? Math.max(0, rand + abstand - z) : Math.min(0, rand - abstand - z);
  }

  /** Mittellinien und Länge aller Strähnen, noch ohne Wellen. Beim Ziehen an den Wellen bleiben sie gleich. */
  private lege(laenge: number, volumen: number, kraus: number, pony: number): void {
    const offen = laenge > 0;
    const haut = this.gesicht.geometrie.getAttribute("position").array;
    const [laengste, ende] = [stufe(laenge, LAENGEN), stufe(laenge, ENDEN)];
    const { linien, bogen } = this;
    const weg = new Float32Array((SCHRITTE + 1) * 3);
    const alt = [0, 0, 0];
    const fuelle = Math.min(1, laenge * 3);
    const kurz = 1 - weich(0.25, 0.5, laenge); // liegt an den Seiten an und ist nach hinten gekämmt

    this.wurzeln.forEach((w, nr) => {
      const p = [0, 0, 0];
      for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) p[k] += haut[w.ecken[j] * 3 + k] * w.anteile[j];
      for (let k = 0; k < 3; k++) weg[k] = p[k];
      const p0 = [...p];
      let [gegangen, anzahl] = [0, 0];
      const inStirn = offen && pony > 0 && p[2] > PONY.ab && w.ort.y > PONY.ueber && Math.abs(w.ort.x) < PONY.breit
        && w.z[2] < weich(0, 0.4, pony);
      if (inStirn) {
        // Der Pony fällt vom Scheitel weg nach vorn. An den Schläfen ist er länger und geht in das übrige Haar über.
        const unten = PONY.kurz + (PONY.lang - PONY.kurz) * pony + 0.08 * (w.z[1] - 0.3) - 0.16 * weich(0.18, 0.36, Math.abs(w.ort.x));
        const r = [0.25 * w.seite * (1 - 0.7 * pony), 0.15, 0.9];
        while (anzahl < SCHRITTE && p[1] + 0.001 > unten - (anzahl < 3 ? 1 : 0)) {
          r[1] -= 0.28;
          const l = Math.hypot(r[0], r[1], r[2]);
          for (let k = 0; k < 3; k++) {
            alt[k] = p[k];
            p[k] += (r[k] / l) * 0.5 * SCHRITT;
          }
          const [x, y, z] = [p[0] - MITTE[0], p[1] - MITTE[1], p[2] - MITTE[2]];
          const weit = Math.hypot(x, y, z);
          const soll = this.kopfradius(x, y, z, weit) + 0.012 + 0.035 * w.z[0] * weich(0, 0.15, gegangen);
          for (let k = 0; k < 3; k++) p[k] = MITTE[k] + ((p[k] - MITTE[k]) * Math.max(soll, weit + (soll - weit) * 0.5)) / weit;
          const echt = Math.hypot(p[0] - alt[0], p[1] - alt[1], p[2] - alt[2]) || 1e-6;
          for (let k = 0; k < 3; k++) r[k] = (p[k] - alt[k]) / echt;
          gegangen += echt;
          anzahl++;
          for (let k = 0; k < 3; k++) weg[3 * anzahl + k] = p[k];
        }
        this.schulter[nr] = PONYHAAR;
      } else if (offen) {
        // Kurzes Haar ist oben länger als an Seiten und Nacken, bei langem zählt nur, wo es endet.
        const oben = weich(0.15, 0.55, p[1]);
        const flaum = w.rand * weich(0.62, 0.7, w.z[3]);
        const hoechstens = laengste * (0.8 + 0.3 * w.z[1]) * (1 - 0.65 * (1 - oben) * (1 - weich(0.25, 0.45, laenge)))
          * (1 - flaum) + flaum * Math.min(laengste, 0.05 + 0.2 * w.z[1] * w.z[1]);
        // Vorn und an den Seiten ist langes Haar gestuft, sonst endet es wie abgeschnitten.
        const unten = ende + 0.28 * laenge * (w.z[1] - 0.35) + 0.3 * laenge * weich(-0.35, 0.05, p[2]) * w.z[3]
          + 0.12 * laenge * (this.wurzeln[w.leit].z[0] - 0.5);
        const { seite } = w;
        const flacher = (1 - 0.62 * weich(0.3, 0.6, p[1])) * fuelle * (1 - 0.7 * kurz * (1 - oben));
        const lage = 0.012 + flacher * (0.14 * volumen * w.z[0] + 0.16 * Math.max(0, volumen - 0.5));
        const vonHinten = weich(-0.5, -0.8, p[2]);
        const nacken = p[2] < -0.35;
        const schwung = 0.05 + 0.13 * this.wurzeln[w.leit].z[2];
        let schulter = 0;
        // Vorn geht das Haar ein Stück nach hinten und fällt dann über die Schläfen.
        const r = [seite * (1 - 0.9 * vonHinten), 0.12 * oben - vonHinten, -0.5 - 0.1 * weich(-0.2, 0.05, p[2]) - 0.8 * kurz * (1 - oben)];
        while (anzahl < SCHRITTE && gegangen < hoechstens && !(p[1] < unten && anzahl > 1)) {
          const zug = weich(0.2, 0.42, Math.abs(p[0])) + weich(0.35, 0.0, p[1]) + weich(-0.55, -0.85, p[2]);
          const fall = 0.06 + 0.5 * Math.min(1, zug);
          const kamm = 0.22 * (1 - Math.min(1, zug)) * (1 - vonHinten);
          r[0] += kamm * seite;
          r[1] -= fall;
          // Unter der Wange schwingt es zum Hals hin, jede Partie anders. Gerade herab hinge es wie ein Vorhang.
          r[0] -= seite * schwung * weich(0, -0.35, p[1]) * weich(-1.1, -0.7, p[1]);
          r[2] -= kamm * 0.35;
          const l = Math.sqrt(r[0] * r[0] + r[1] * r[1] + r[2] * r[2]);
          const schritt = Math.min(SCHRITT, hoechstens - gegangen);
          for (let k = 0; k < 3; k++) {
            alt[k] = p[k];
            p[k] += (r[k] / l) * schritt;
          }
          this.halteDraussen(p, alt, lage * weich(0, 0.2, gegangen + schritt), seite, w.z[2], kurz);
          if (p[1] < -0.3) {
            schulter ||= p[2] > -0.6 && !(nacken && Math.abs(p[0]) < 0.36) ? 1 : -1;
            this.weicheAus(p, schulter > 0, 0.02 + lage);
          }
          for (let k = 0; k < 3; k++) r[k] = p[k] - alt[k];
          const echt = Math.sqrt(r[0] * r[0] + r[1] * r[1] + r[2] * r[2]) || 1e-6;
          for (let k = 0; k < 3; k++) r[k] /= echt;
          gegangen += echt;
          anzahl++;
          for (let k = 0; k < 3; k++) weg[3 * anzahl + k] = p[k];
        }
        this.schulter[nr] = schulter;
      }
      bogen[nr] = gegangen;
      const steht = kraus && offen ? this.richteAuf(p0, w, stufe(laenge, AFRO) * (0.7 + 0.6 * volumen)) : 0;
      if (steht) {
        bogen[nr] += (steht - gegangen) * kraus;
        if (inStirn) this.schulter[nr] = 0;
        this.schulter[nr] ||= p0[2] > -0.6 ? 1 : -1;
      }
      for (let i = 0; i < PUNKTE; i++) {
        const x = (i / (PUNKTE - 1)) * anzahl;
        const a = Math.min(Math.max(0, anzahl - 1), Math.floor(x));
        const b = Math.min(anzahl, a + 1);
        for (let k = 0; k < 3; k++) {
          const o = (nr * PUNKTE + i) * 3 + k;
          linien[o] = weg[3 * a + k] + (weg[3 * b + k] - weg[3 * a + k]) * (x - a);
          if (steht) linien[o] += (p0[k] + this.auf[k] * steht * (i / (PUNKTE - 1)) - linien[o]) * kraus;
        }
      }
    });
  }

  /** Krauses Haar steht vom Kopf ab, statt zu fallen. Legt die Richtung in `auf` ab und gibt die Länge zurück. */
  private richteAuf(p: number[], w: Wurzel, weite: number): number {
    const { auf } = this;
    // Im Nacken und über den Ohren ist es kürzer, so bleibt der Umriss rund und die Schultern sind frei.
    const lang = weite * (0.88 + 0.12 * w.z[1]) * (1 - 0.6 * weich(0.1, -0.5, p[1])) * (1 - 0.4 * w.rand);
    for (let k = 0; k < 3; k++) auf[k] = p[k] - MITTE[k];
    auf[2] = Math.min(auf[2], 0.12); // vorn eher nach oben als über die Stirn
    const l = Math.hypot(auf[0], auf[1], auf[2]) || 1;
    for (let k = 0; k < 3; k++) auf[k] = auf[k] / l + 0.25 * (w.z[(k + 1) % 4] - 0.5);
    return lang;
  }

  /** Schiebt einen Punkt aus Kopf, Rumpf und Gesicht heraus. */
  private halteDraussen(p: number[], alt: number[], lage: number, seite: number, versatz: number, kurz: number): void {
    if (p[1] > -0.62) {
      const x = p[0] - MITTE[0];
      const y = p[1] - MITTE[1];
      const z = p[2] - MITTE[2];
      const r = Math.sqrt(x * x + y * y + z * z);
      const soll = this.kopfradius(x, y, z, r) + 0.008 + lage;
      // Oben schmiegt sich das Haar an, weiter unten hängt es frei.
      const ziel = r < soll ? soll : r + (soll - r) * Math.max(0.6 * weich(0.1, 0.4, p[1]), 0.9 * kurz);
      for (let k = 0; k < 3; k++) p[k] = MITTE[k] + ((p[k] - MITTE[k]) * ziel) / r;
    }
    // Das Gesicht bleibt frei: Das Haar rahmt es ein und fällt vor den Ohren herab, einzelne Strähnen auch weiter innen.
    if (p[2] > -0.24 && p[1] < 0.42) {
      const frei = (0.34 - 0.05 * weich(-0.05, -0.55, p[1]) - 0.05 * weich(-0.55, -0.95, p[1]) + 0.09 * versatz * (1 - kurz)) * weich(0.42, 0.3, p[1]);
      if (p[0] * seite < frei) p[0] = seite * Math.min(frei, Math.abs(alt[0]) + 0.05);
    }
  }

  /** Lenkt eine Strähne schon oberhalb der Schulter nach vorn oder hinten, damit sie daran vorbeigleitet. */
  private weicheAus(p: number[], vorn: boolean, abstand: number): void {
    let weg = this.ausRumpf(p[0], p[1], p[2], vorn, abstand);
    for (let i = 0; i < VORAUS.length; i++) {
      const spaeter = this.ausRumpf(p[0], p[1] - VORAUS[i][0], p[2], vorn, abstand) * VORAUS[i][1];
      if (Math.abs(spaeter) > Math.abs(weg)) weg = spaeter;
    }
    p[2] += weg;
  }

  /** Macht aus den Mittellinien schmale Bänder, mit Partien, Wellen und Schattierung. */
  private baueBaender(form: Form, laenge: number, wellen: number, straehnen: number, kraus: number): void {
    const { linien, bogen } = this;
    const mische = (lockig: number, krause: number) => lockig + (krause - lockig) * kraus;
    const fuelle = Math.min(1, laenge * 3);
    const { position, normal, haar } = form;
    const locken = weich(0.5, 1, wellen) * (1 - kraus); // ab der Mitte werden aus Wellen Locken, die zusammenhalten
    const buendel = mische(Math.min(0.85 + 0.07 * locken, 0.8 * straehnen + wellen * (0.25 + 0.4 * straehnen) + 0.45 * locken), 0.5 * straehnen);
    const ausschlag = mische((0.01 + 0.065 * Math.pow(wellen, 0.8)) * (1 + 0.35 * locken) * fuelle, 0.022 * fuelle);
    const tiefe = 0.55 - 0.2 * locken;
    const wellenlaenge = mische(0.62 - 0.24 * wellen + 0.06 * locken, 0.09);
    const linie = new Float32Array(PUNKTE * 3);
    const takt = (2 * Math.PI) / wellenlaenge;
    const locker = Float32Array.from({ length: PUNKTE }, (_, i) => buendel * weich(0.04, 0.9 - 0.5 * straehnen, i / (PUNKTE - 1)));
    const schmal = Float32Array.from({ length: PUNKTE }, (_, i) => {
      const t = i / (PUNKTE - 1);
      return (0.45 + 0.55 * weich(0, 0.35, t)) * (1 - 0.8 * weich(0.6, 1, t));
    });
    // Benachbarte Locken schwingen auf gleicher Höhe ähnlich. Ohne diesen Gleichklang kreuzen sie sich wie in einem Zopf.
    const gleich = new Float32Array(LEITEN);
    const abOhr = new Float32Array(LEITEN);
    // Dazu pendelt jede Locke als Ganzes etwas zur Seite und nach außen, so bleibt der Umriss locker.
    const pendel = new Float32Array(LEITEN * PUNKTE * 2);
    for (let nr = 0; nr < LEITEN; nr++) {
      let i = 0;
      while (i < PUNKTE - 1 && linien[(nr * PUNKTE + i) * 3 + 1] > 0) i++;
      const o = (nr * PUNKTE + i) * 3;
      abOhr[nr] = i / (PUNKTE - 1);
      gleich[nr] = 4 * Math.atan2(linien[o], linien[o + 2] - MITTE[2]) + 2.2 * (this.wurzeln[nr].z[0] - 0.5);
      const { phase, z } = this.wurzeln[nr];
      for (let j = 0; j < PUNKTE; j++) {
        const ort = (j / (PUNKTE - 1)) * bogen[nr];
        const weit = 0.06 * locken * fuelle;
        const takt = ort * (3 + 2.5 * z[0]);
        pendel[2 * (nr * PUNKTE + j)] = weit * Math.sin(phase * 3 + takt);
        pendel[2 * (nr * PUNKTE + j) + 1] = weit * (0.5 + 0.5 * Math.sin(phase * 5 + takt));
      }
    }
    // Läuft beim Ziehen eines Reglers für 300.000 Punkte je Bild. Deshalb einzelne Zahlen statt Listen und Hilfsfunktionen.
    for (let nr = 0; nr < STRAEHNEN; nr++) {
      const w = this.wurzeln[nr];
      const von = nr * PUNKTE * 3;
      const leit = w.leit * PUNKTE * 3;
      const s = bogen[nr];
      // Strähnen vor und hinter der Schulter bilden keine gemeinsame Partie.
      const getrennt = this.schulter[nr] !== this.schulter[w.leit];
      const aehnlich = getrennt ? 0 : weich(0.45, 0.15, Math.abs(bogen[w.leit] - s) / Math.max(s, 0.01));
      for (let i = 0; i < PUNKTE; i++) {
        const zu = aehnlich * locker[i];
        for (let o = 3 * i; o < 3 * i + 3; o++) linie[o] = linien[von + o] + (linien[leit + o] - linien[von + o]) * zu;
      }
      const stirn = this.schulter[nr] === PONYHAAR;
      const wellig = ausschlag > 0 && s > 0;
      const drehsinn = w.seite;
      // Jede Locke dreht sich in ihrem eigenen Takt, sonst sähe das Haar nach Kreppeisen aus.
      const eigen = Math.min(takt * (1 + locken * 0.3 * (this.wurzeln[w.leit].z[1] - 0.35)), (2 * Math.PI * PUNKTE) / (JE_LOCKE * Math.max(s, 0.01)));
      const fuehrung = this.wurzeln[w.leit];
      // Haare einer Locke liegen nebeneinander und laufen gleich. Sonst kreuzen sie sich wie in einem Korbgeflecht.
      const hub = ausschlag * (0.7 + 0.5 * (w.z[2] + (fuehrung.z[2] - w.z[2]) * 0.75 * locken));
      const phase = gleich[w.leit] + (w.phase - fuehrung.phase) * (1 - 0.35 * locken) - abOhr[w.leit] * s * eigen;
      const dicke = s > 0 ? (0.0035 + 0.004 * w.z[3]) * (1 - 0.6 * w.rand) : 0;
      // Tiefer liegende Strähnen bekommen weniger Licht.
      const licht = (0.78 + 0.22 * w.z[0]) * (0.9 + 0.2 * w.z[3]) * (1 + 0.4 * straehnen * (this.wurzeln[w.leit].z[3] - 0.5));
      for (let i = 0; i < PUNKTE; i++) {
        const o = 3 * i;
        const a = i > 0 ? o - 3 : o;
        const b = i < PUNKTE - 1 ? o + 3 : o;
        // Richtung der Strähne (r), nach außen (a) und quer dazu (q).
        let rx = linie[b] - linie[a];
        let ry = linie[b + 1] - linie[a + 1];
        let rz = linie[b + 2] - linie[a + 2];
        let l = Math.sqrt(rx * rx + ry * ry + rz * rz);
        if (l < 1e-6) {
          rx = rz = 0;
          ry = -1;
          l = 1;
        }
        rx /= l;
        ry /= l;
        rz /= l;
        let x = linie[o];
        let y = linie[o + 1];
        let z = linie[o + 2];
        let ax = x;
        let ay = Math.max(0, y - MITTE[1]);
        let az = z - MITTE[2] + 0.05;
        let d = ax * rx + ay * ry + az * rz;
        ax -= d * rx;
        ay -= d * ry;
        az -= d * rz;
        l = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
        ax /= l;
        ay /= l;
        az /= l;
        let qx = ry * az - rz * ay;
        let qy = rz * ax - rx * az;
        let qz = rx * ay - ry * ax;
        let tief = 1; // innen in der Locke ist es dunkler
        if (wellig) {
          const ort = (i / (PUNKTE - 1)) * s;
          // Locken sind am Kopf noch weit und werden erst nach unten hin voll.
          const h = hub * (weich(0.08 * (1 - kraus), mische(0.6, 0.1), ort) * (1 - locken) + locken * (0.4 * weich(0.08, 0.35, ort) + 0.55 * weich(0.3, 1.2, ort)));
          const sinus = h * Math.sin(phase + ort * eigen);
          const kosinus = h * Math.cos(phase + ort * eigen);
          const weit = weich(0.3, 1, ort); // ganz kurze Härchen am Ansatz pendeln nicht mit
          const seitlich = drehsinn * sinus + weit * pendel[2 * (w.leit * PUNKTE + i)];
          const vor = tiefe * (h + kosinus) + weit * pendel[2 * (w.leit * PUNKTE + i) + 1];
          tief = 1 - locken * 0.3 * (0.5 - (0.5 * kosinus) / (h + 1e-6));
          x += qx * seitlich + ax * vor;
          y += qy * seitlich + ay * vor;
          z += qz * seitlich + az * vor;
          // Die Welle dreht auch die Richtung, das ist die Ableitung der Auslenkung.
          const quer = drehsinn * kosinus * eigen;
          const hoch = -tiefe * sinus * eigen;
          rx += qx * quer + ax * hoch;
          ry += qy * quer + ay * hoch;
          rz += qz * quer + az * hoch;
          l = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1;
          rx /= l;
          ry /= l;
          rz /= l;
          d = ax * rx + ay * ry + az * rz;
          ax -= d * rx;
          ay -= d * ry;
          az -= d * rz;
          l = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
          ax /= l;
          ay /= l;
          az /= l;
          qx = ry * az - rz * ay;
          qy = rz * ax - rx * az;
          qz = rx * ay - ry * ax;
        }
        // Auch eine weit schwingende Locke bleibt neben dem Gesicht.
        if (!stirn && z > -0.12 && y < 0.32 && y > -0.52 && x * w.seite < 0.29) x = 0.29 * w.seite;
        // Partien und Wellen können eine Strähne wieder in die Schulter drücken.
        if (y < -0.45 && this.schulter[nr] && !stirn) z += this.ausRumpf(x, y, z, this.schulter[nr] > 0, 0.015 + 0.03 * w.z[0]);
        for (let j = 0; j < 2; j++) {
          const seite = 2 * j - 1;
          const breite = seite * dicke * schmal[i];
          const e = (nr * PUNKTE + i) * 2 + j;
          position[3 * e] = x + qx * breite;
          position[3 * e + 1] = y + qy * breite;
          position[3 * e + 2] = z + qz * breite;
          normal[3 * e] = ax + qx * seite * 0.45;
          normal[3 * e + 1] = ay + qy * seite * 0.45;
          normal[3 * e + 2] = az + qz * seite * 0.45;
          haar[4 * e] = rx;
          haar[4 * e + 1] = ry;
          haar[4 * e + 2] = rz;
          haar[4 * e + 3] = licht * tief;
        }
      }
    }
  }
}
