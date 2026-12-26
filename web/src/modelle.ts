/** Lädt die umgewandelten FaceMaker-Modelle und verformt sie nach Gewichten. */

import { BufferAttribute, BufferGeometry, Sphere, Vector3 } from "three";
import { KOERPER, SEITE, zielname, type Koerperteil } from "./gesicht";

interface MorphAngabe {
  name: string;
  anzahl: number;
  skala: number;
  punkte: number;
  deltas: number;
}

interface TeilAngabe {
  punkte: number;
  ecken: number;
  indizes: number;
  position: number;
  eckpunkt: number;
  normale: number;
  uv: number;
  index: number;
  morphs: MorphAngabe[];
}

interface Morph {
  punkte: Uint16Array;
  deltas: Int16Array;
  skala: number;
}

/** Größte Verbreiterung des Kopfes je Seite, wenn `gesicht_breit` ganz wirkt. */
const BREITER = 0.03;
/** Größter Weg, den eine Beule in eine Richtung haben kann. */
const BEULE = 0.1;
/** Mitte, Radius (oder je einer für Breite und Höhe) und Weg einer weichen Beule. Sie liegt auf beiden Seiten gleich. */
type Beule = [mitte: number[], radius: number | [number, number], weg: number[]];
/** Was mit 80 Jahren erschlafft ist. */
const ERSCHLAFFT: Beule[] = [
  [[0.24, -0.45, 0], 0.1, [0.022, -0.045, 0.018]], // Hängebäckchen am Kiefer
  [[0.13, -0.55, 0.08], 0.05, [0, 0.014, -0.012]], // Einschnitt daneben am Kinn
  [[0.17, -0.25, 0.1], 0.06, [0, -0.012, 0.02]], // Wulst über der Falte von der Nase zum Mund
  [[0.27, -0.2, 0.05], 0.09, [-0.012, -0.012, -0.022]], // flachere Wange
  [[0.38, 0.22, -0.15], 0.1, [-0.014, 0, -0.012]], // eingefallene Schläfe
  [[0.04, -0.6, -0.1], 0.13, [0.01, -0.035, 0.02]], // lose Haut unter dem Kinn
];

/** Muskelbewegungen und Zähne aus Scans echter Gesichter, erzeugt von `tools/mimik_uebertragen.py`. */
export interface MimikAngabe {
  morphs: Partial<Record<Koerperteil | "zaehne", MorphAngabe[]>>;
  zaehne: { punkte: number; indizes: number; position: number; index: number };
}

/** Zwischen den Lippen: Höhe der Linie, halbe Breite der Rinne und wie weit ihr Grund bei offenem Mund nach hinten rückt. */
const SPALT = { hoehe: -0.355, breite: 0.13, tief: 0.2 };
/** So weit stehen die Zähne bei geschlossenem Mund hinter ihrem Platz. */
const ZURUECK = 0.08;

/** Weicher Übergang von 0 bei `von` auf 1 bei `bis`. */
function weich(von: number, bis: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - von) / (bis - von)));
  return t * t * (3 - 2 * t);
}

/**
 * Ein Teil des Kopfes. Verformt werden die ursprünglichen Punkte. An Texturnähten teilen sich mehrere
 * WebGL-Ecken einen Punkt, `eckpunkt` ordnet sie zu, damit dort keine Kante in der Schattierung entsteht.
 */
export class Netz {
  readonly geometrie = new BufferGeometry();
  private readonly basis: Float32Array;
  private readonly eckpunkt: Uint16Array;
  private readonly dreiecke: Uint32Array;
  private readonly grundnormalen: Float32Array;
  private readonly glattGrund: Float32Array;
  private readonly glatt: Float32Array;
  private readonly punkte: Float32Array;
  private readonly morphs = new Map<string, Morph>();
  /** Punkte des Kopfes, danach kommen die der Zähne. */
  private readonly ohneZaehne: number;
  /** Ab hier stehen im Index die Dreiecke der Zähne. */
  readonly zahnanfang: number;
  /** Weg der Lippenmitte je Morphziel. Die Zähne gehen ihn mit, sonst stünden sie bei verschobenem Mund daneben. */
  private readonly lippenweg = new Map<string, number[]>();

  constructor(readonly teil: Koerperteil, a: TeilAngabe, daten: ArrayBuffer, mimik: MimikAngabe, mimikdaten: ArrayBuffer) {
    this.basis = new Float32Array(daten, a.position, a.punkte * 3);
    this.eckpunkt = new Uint16Array(daten, a.eckpunkt, a.ecken);
    this.grundnormalen = new Float32Array(daten, a.normale, a.ecken * 3);
    this.ohneZaehne = a.punkte;
    let index = new Uint16Array(daten, a.index, a.indizes);
    let uv = new Float32Array(daten, a.uv, a.ecken * 2);
    const lippe = this.naechster(0, -0.356, 0.166);
    if (teil === "face") {
      this.dreiecke = Uint32Array.from(index, (e) => this.eckpunkt[e]);
      this.glattGrund = new Float32Array(a.punkte * 3);
      this.glatteNormalen(this.basis, this.glattGrund);
      const grund = this.mundgrund(index);
      const z = mimik.zaehne;
      const zahnindex = new Uint16Array(mimikdaten, z.index, z.indizes);
      index = Uint16Array.from([...index, ...grund, ...zahnindex.map((i) => i + a.ecken)]);
      this.basis = Float32Array.from([...this.basis, ...new Float32Array(mimikdaten, z.position, z.punkte * 3)]);
      this.eckpunkt = Uint16Array.from([...this.eckpunkt, ...Array.from({ length: z.punkte }, (_, i) => a.punkte + i)]);
      this.grundnormalen = Float32Array.from([...this.grundnormalen, ...new Float32Array(z.punkte * 3)]);
      const ort = 2 * this.eckpunkt.indexOf(lippe);
      uv = Float32Array.from([...uv, ...Array.from({ length: 2 * z.punkte }, (_, i) => uv[ort + (i % 2)])]);
    }
    this.dreiecke = Uint32Array.from(index, (e) => this.eckpunkt[e]);
    this.zahnanfang = index.length - (teil === "face" ? mimik.zaehne.indizes : 0);
    this.punkte = this.basis.slice();
    this.glatt = new Float32Array(this.basis.length);
    this.glattGrund = new Float32Array(this.basis.length);
    this.glatteNormalen(this.basis, this.glattGrund);
    // Der Grund des Mundes und die Zähne haben keine eigenen Normalen in der Datei.
    for (let e = a.ecken; e < this.eckpunkt.length; e++) {
      this.grundnormalen.set(this.glattGrund.subarray(3 * this.eckpunkt[e], 3 * this.eckpunkt[e] + 3), 3 * e);
    }
    const lies = (m: MorphAngabe, von: ArrayBuffer): Morph => ({
      punkte: new Uint16Array(von, m.punkte, m.anzahl), deltas: new Int16Array(von, m.deltas, m.anzahl * 3), skala: m.skala });
    for (const m of a.morphs) this.morphs.set(m.name, lies(m, daten));
    if (teil === "face") {
      this.morphs.set("gesicht_breit", this.breiteres());
      // Für das Erschlaffen im Alter haben die alten Modelle auch keines.
      this.morphs.set("gesicht_alt", this.beulen(ERSCHLAFFT));
    }
    if (teil === "face") {
      for (const [name, m] of this.morphs) {
        const i = 3 * m.punkte.indexOf(lippe);
        if (i >= 0) this.lippenweg.set(name, Array.from(m.deltas.subarray(i, i + 3), (d) => d * m.skala));
      }
      this.morphs.set("mund_offen", this.mundtiefe());
    }
    for (const m of mimik.morphs[teil] ?? []) this.morphs.set(m.name, lies(m, mimikdaten));
    if (teil === "face") {
      for (const m of mimik.morphs.zaehne!) this.morphs.set(`${m.name} zaehne`, (({ punkte, ...rest }) => ({ ...rest, punkte: punkte.map((i) => i + a.punkte) }))(lies(m, mimikdaten)));
    }

    const g = this.geometrie;
    g.setIndex(new BufferAttribute(index, 1));
    g.setAttribute("position", new BufferAttribute(new Float32Array(this.eckpunkt.length * 3), 3));
    g.setAttribute("normal", new BufferAttribute(new Float32Array(this.eckpunkt.length * 3), 3));
    g.setAttribute("uv", new BufferAttribute(uv, 2));
    // Wie bei der Aufnahme des KI-Bildes, siehe Gesichtsszene.projiziere(). 0 gehört zum neuen, 1 zum vorigen.
    for (const n of ["kiPunkt0", "kiPunkt1", "kiNormale0", "kiNormale1"]) {
      g.setAttribute(n, new BufferAttribute(new Float32Array(this.eckpunkt.length * 3), 3));
    }
    g.setAttribute("hals", new BufferAttribute(Float32Array.from([...this.eckpunkt].flatMap((e) => this.hals(e))), 2));
    g.setAttribute("mund", new BufferAttribute(Float32Array.from(this.eckpunkt, (e) => this.mundhoehle(e)), 1));
    // Feste Hülle: Die Verformungen bleiben klein, neu berechnen lohnt sich nicht.
    g.boundingSphere = new Sphere(new Vector3(0, -0.4, 0), 4);
    this.verforme(new Map());
  }

  /**
   * Zwei Werte je Punkt. Der erste ist 0 im Gesicht und 1 am Hals, die Grenze läuft unter dem Kiefer vom Kinn zum Ohr.
   * Der zweite ist 1 auf allem unter dem Kiefer, auch auf der Unterseite des Kinns. Dort liegt der Schatten des Halses.
   */
  private hals(punkt: number): [number, number] {
    if (this.teil !== "face") return [0, 0];
    const [, y, z] = this.basis.subarray(punkt * 3, punkt * 3 + 3);
    const dahinter = (-33 * (z + 0.2) - 25 * (y + 0.55)) / 41.4;
    const kiefer = -0.56 + Math.max(0, Math.min(0.25, -0.2 - z)) * 1.36;
    const amHals = weich(-0.02, 0.06, dahinter);
    return [amHals, Math.max(amHals, weich(0, 0.05, kiefer - y))];
  }

  /** Die alten Modelle haben kein Ziel für die Gesichtsbreite. Es schiebt Schläfen, Wangenbeine, Kiefer und Ohren nach außen. */
  private breiteres(): Morph {
    const punkte = Uint16Array.from({ length: this.basis.length / 3 }, (_, i) => i);
    const deltas = new Int16Array(this.basis.length);
    for (const i of punkte) {
      const [x, y] = this.basis.subarray(3 * i);
      deltas[3 * i] = Math.round(32767 * Math.sign(x) * weich(0.2, 0.36, Math.abs(x)) * weich(-0.75, -0.45, y));
    }
    return { punkte, deltas, skala: BREITER / 32767 };
  }

  private beulen(liste: Beule[]): Morph {
    const punkte = Uint16Array.from({ length: this.basis.length / 3 }, (_, i) => i);
    const deltas = new Int16Array(this.basis.length);
    for (const i of punkte) {
      const [x, y, z] = this.basis.subarray(3 * i, 3 * i + 3);
      for (const [[mx, my, mz], radius, weg] of liste) {
        const [breit, hoch] = typeof radius === "number" ? [radius, radius] : radius;
        const d = ((Math.abs(x) - mx) / breit) ** 2 + ((y - my) / hoch) ** 2 + ((0.6 * (z - mz)) / breit) ** 2;
        for (let k = 0; k < 3; k++) {
          // Genau in der Mitte bewegt sich nichts zur Seite.
          deltas[3 * i + k] += Math.round(32767 * (weg[k] / BEULE) * Math.exp(-d) * (k ? 1 : Math.sign(x) * weich(0, 0.05, Math.abs(x))));
        }
      }
    }
    return { punkte, deltas, skala: BEULE / 32767 };
  }

  /**
   * Hinter den Lippen ist das alte Modell offen, bei offenem Mund sähe man hindurch. Diese Dreiecke verbinden dort die
   * Ränder von Ober- und Unterlippe. Sie zeigen nach beiden Seiten, so ändern sie die Schattierung der Lippen nicht.
   */
  private mundgrund(index: Uint16Array): number[] {
    const kanten = new Map<string, [number, number]>();
    for (let i = 0; i < index.length; i += 3) for (let k = 0; k < 3; k++) {
      const [a, b] = [index[i + k], index[i + ((k + 1) % 3)]];
      const [p, q] = [this.eckpunkt[a], this.eckpunkt[b]].sort((x, y) => x - y);
      if (this.mundhoehle(p) < 0.5 || this.mundhoehle(q) < 0.5) continue;
      if (!kanten.delete(`${p} ${q}`)) kanten.set(`${p} ${q}`, [a, b]); // übrig bleiben Kanten mit nur einem Dreieck
    }
    const rand = [...new Map([...kanten.values()].flat().map((e) => [this.eckpunkt[e], e])).values()];
    const x = (e: number) => this.basis[3 * this.eckpunkt[e]];
    const [oben, unten] = [true, false].map((o) => rand.filter((e) => this.glattGrund[3 * this.eckpunkt[e] + 1] < 0 === o).sort((a, b) => x(a) - x(b)));
    const dreiecke: number[] = [];
    for (let i = 0, k = 0; i < oben.length - 1 || k < unten.length - 1;) {
      const weiterOben = k >= unten.length - 1 || (i < oben.length - 1 && x(oben[i + 1]) < x(unten[k + 1]));
      const [a, b, c] = [oben[i], unten[k], weiterOben ? oben[++i] : unten[++k]];
      dreiecke.push(a, b, c, a, c, b);
    }
    return dreiecke;
  }

  /** 1 an den Punkten der Rinne zwischen den Lippen, 2 an den Zähnen, 0 überall sonst. */
  private mundhoehle(punkt: number): number {
    if (this.teil !== "face") return 0;
    if (punkt >= this.ohneZaehne) return 2;
    const [x, y, z] = this.basis.subarray(3 * punkt, 3 * punkt + 3);
    if (z < 0 || Math.abs(x) > SPALT.breite || Math.abs(y - SPALT.hoehe) > 0.025) return 0;
    return weich(0, 0.03, 0.165 - 3.7 * x * x - z); // hinter der Stelle, an der die Lippen aufeinander liegen
  }

  private naechster(...ort: number[]): number {
    let [bester, weg] = [0, Infinity];
    for (let i = 0; i < this.basis.length; i += 3) {
      const d = Math.hypot(...ort.map((o, k) => this.basis[i + k] - o));
      if (d < weg) [bester, weg] = [i / 3, d];
    }
    return bester;
  }

  /** Zwischen den Lippen der alten Modelle liegt nur eine flache Rinne. Ihr Grund rückt hinter die Zähne, so wird daraus eine Mundhöhle. */
  private mundtiefe(): Morph {
    const punkte = Uint16Array.from({ length: this.ohneZaehne }, (_, i) => i).filter((i) => this.mundhoehle(i) > 0);
    const deltas = new Int16Array(3 * punkte.length);
    punkte.forEach((p, i) => (deltas[3 * i + 2] = -32767 * weich(0.6, 1, this.mundhoehle(p))));
    return { punkte, deltas, skala: SPALT.tief / 32767 };
  }

  /** Namen der Morphziele, die mindestens eine dieser Ecken weiter als `weite` bewegen. */
  bewegen(ecken: Iterable<number>, weite: number): string[] {
    const punkte = new Set(Array.from(ecken, (e) => this.eckpunkt[e]));
    return [...this.morphs].filter(([, m]) => m.punkte.some((p, i) =>
      punkte.has(p) && m.skala * Math.hypot(m.deltas[3 * i], m.deltas[3 * i + 1], m.deltas[3 * i + 2]) > weite)).map(([name]) => name);
  }

  verforme(gewichte: Map<string, number>): void {
    const p = this.punkte;
    p.set(this.basis);
    const wende = (m: Morph | undefined, gewicht: number, seite?: string) => {
      if (!m) return;
      const richtung = seite === "links" ? -1 : 1;
      for (let i = 0; i < m.punkte.length; i++) {
        const o = m.punkte[i] * 3;
        const s = m.skala * gewicht * (seite ? weich(-0.04, 0.04, richtung * this.basis[o]) : 1);
        p[o] += m.deltas[3 * i] * s;
        p[o + 1] += m.deltas[3 * i + 1] * s;
        p[o + 2] += m.deltas[3 * i + 2] * s;
      }
    };
    const lippe = [0, 0, 0];
    for (const [name, gewicht] of gewichte) {
      const [, ganz, seite] = SEITE.exec(name) ?? [];
      // Der Grund des Mundes muss hinter den Zähnen sein, sobald sie zu sehen sind.
      wende(this.morphs.get(zielname(this.teil, ganz ?? name)), name === "mund_offen" ? weich(0, 0.15, gewicht) : gewicht, seite);
      wende(this.morphs.get(`${name} zaehne`), gewicht);
      this.lippenweg.get(name)?.forEach((d, k) => (lippe[k] += d * gewicht)); // Zähne stehen auch bei Asymmetrie gerade
    }
    // Hinter geschlossenen Lippen rücken die Zähne zurück, damit sie auch bei dünnen Lippen nirgends herausschauen.
    lippe[2] -= ZURUECK * (1 - weich(0, 0.1, gewichte.get("mund_offen") ?? 0));
    for (let i = 3 * this.ohneZaehne; i < p.length; i++) p[i] += lippe[i % 3];
    this.glatteNormalen(p, this.glatt);

    const position = this.geometrie.getAttribute("position") as BufferAttribute;
    const normale = this.geometrie.getAttribute("normal") as BufferAttribute;
    const pos = position.array;
    const nor = normale.array;
    for (let e = 0; e < this.eckpunkt.length; e++) {
      const o = this.eckpunkt[e] * 3;
      const z = e * 3;
      // Die exportierten Normalen bleiben erhalten, dazu kommt nur die Änderung durch die Verformung.
      for (let k = 0; k < 3; k++) {
        pos[z + k] = p[o + k];
        nor[z + k] = this.grundnormalen[z + k] + this.glatt[o + k] - this.glattGrund[o + k];
      }
    }
    position.needsUpdate = true;
    normale.needsUpdate = true;
  }

  /** Name des Morphziels, das einen Punkt am stärksten bewegt, begrenzt auf eine Auswahl. */
  staerksterMorph(ecke: number, auswahl: Iterable<string>): string | null {
    const punkt = this.eckpunkt[ecke];
    let bester: string | null = null;
    let groesste = 0;
    for (const name of auswahl) {
      const m = this.morphs.get(zielname(this.teil, name));
      const i = m ? m.punkte.indexOf(punkt) : -1;
      if (!m || i < 0) continue;
      // Bezogen auf den größten Ausschlag des Ziels, sonst gewinnen immer die großflächigen Formen.
      const relativ = Math.hypot(m.deltas[3 * i], m.deltas[3 * i + 1], m.deltas[3 * i + 2]) / 32767;
      if (relativ > groesste) [bester, groesste] = [name, relativ];
    }
    return groesste > 0.25 ? bester : null;
  }

  private glatteNormalen(p: Float32Array, ziel: Float32Array): void {
    const d = this.dreiecke;
    ziel.fill(0);
    for (let i = 0; i < d.length; i += 3) {
      const a = d[i] * 3;
      const b = d[i + 1] * 3;
      const c = d[i + 2] * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const o of [a, b, c]) {
        ziel[o] += nx;
        ziel[o + 1] += ny;
        ziel[o + 2] += nz;
      }
    }
    for (let i = 0; i < ziel.length; i += 3) {
      const l = Math.hypot(ziel[i], ziel[i + 1], ziel[i + 2]) || 1;
      ziel[i] /= l;
      ziel[i + 1] /= l;
      ziel[i + 2] /= l;
    }
  }
}

/** Merkt sich die jetzige Form als die des neuen KI-Bildes. Die letzte wird zur vorigen. */
export function merkeForm(g: BufferGeometry): void {
  const kopiere = (von: string, nach: string) => {
    const ziel = g.getAttribute(nach) as BufferAttribute;
    ziel.array.set(g.getAttribute(von).array);
    ziel.needsUpdate = true;
  };
  kopiere("kiPunkt0", "kiPunkt1");
  kopiere("kiNormale0", "kiNormale1");
  kopiere("position", "kiPunkt0");
  kopiere("normal", "kiNormale0");
}

export type Netze = Record<Koerperteil, Netz>;

export function baueNetze(
  angaben: Record<Koerperteil, TeilAngabe>, daten: ArrayBuffer, mimik: MimikAngabe, mimikdaten: ArrayBuffer,
): Netze {
  return Object.fromEntries(KOERPER.map((t) => [t, new Netz(t, angaben[t], daten, mimik, mimikdaten)])) as Netze;
}
