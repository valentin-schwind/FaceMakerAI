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
const ALT = 0.1;
/** Mitte, Radius und Weg der Stellen, die mit 80 Jahren erschlafft sind. */
const ERSCHLAFFT: [number[], number, number[]][] = [
  [[0.24, -0.45, 0], 0.1, [0.022, -0.045, 0.018]], // Hängebäckchen am Kiefer
  [[0.13, -0.55, 0.08], 0.05, [0, 0.014, -0.012]], // Einschnitt daneben am Kinn
  [[0.17, -0.25, 0.1], 0.06, [0, -0.012, 0.02]], // Wulst über der Falte von der Nase zum Mund
  [[0.27, -0.2, 0.05], 0.09, [-0.012, -0.012, -0.022]], // flachere Wange
  [[0.38, 0.22, -0.15], 0.1, [-0.014, 0, -0.012]], // eingefallene Schläfe
  [[0.04, -0.6, -0.1], 0.13, [0.01, -0.035, 0.02]], // lose Haut unter dem Kinn
];
const BREITER = 0.03;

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

  constructor(readonly teil: Koerperteil, a: TeilAngabe, daten: ArrayBuffer) {
    this.basis = new Float32Array(daten, a.position, a.punkte * 3);
    this.eckpunkt = new Uint16Array(daten, a.eckpunkt, a.ecken);
    this.grundnormalen = new Float32Array(daten, a.normale, a.ecken * 3);
    const index = new Uint16Array(daten, a.index, a.indizes);
    this.dreiecke = Uint32Array.from(index, (e) => this.eckpunkt[e]);
    this.punkte = this.basis.slice();
    this.glatt = new Float32Array(a.punkte * 3);
    this.glattGrund = new Float32Array(a.punkte * 3);
    this.glatteNormalen(this.basis, this.glattGrund);
    for (const m of a.morphs) {
      this.morphs.set(m.name, {
        punkte: new Uint16Array(daten, m.punkte, m.anzahl),
        deltas: new Int16Array(daten, m.deltas, m.anzahl * 3),
        skala: m.skala,
      });
    }
    if (teil === "face") {
      this.morphs.set("gesicht_breit", this.breiteres());
      this.morphs.set("gesicht_alt", this.erschlafftes());
    }

    const g = this.geometrie;
    g.setIndex(new BufferAttribute(index, 1));
    g.setAttribute("position", new BufferAttribute(new Float32Array(a.ecken * 3), 3));
    g.setAttribute("normal", new BufferAttribute(new Float32Array(a.ecken * 3), 3));
    g.setAttribute("uv", new BufferAttribute(new Float32Array(daten, a.uv, a.ecken * 2), 2));
    // Wie bei der Aufnahme des KI-Bildes, siehe Gesichtsszene.projiziere(). 0 gehört zum neuen, 1 zum vorigen.
    for (const n of ["kiPunkt0", "kiPunkt1", "kiNormale0", "kiNormale1"]) {
      g.setAttribute(n, new BufferAttribute(new Float32Array(a.ecken * 3), 3));
    }
    g.setAttribute("hals", new BufferAttribute(Float32Array.from([...this.eckpunkt].flatMap((e) => this.hals(e))), 2));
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

  /** Auch für das Erschlaffen im Alter haben die alten Modelle kein Ziel. Jede Zeile ist eine weiche Beule, auf beiden Seiten gleich. */
  private erschlafftes(): Morph {
    const punkte = Uint16Array.from({ length: this.basis.length / 3 }, (_, i) => i);
    const deltas = new Int16Array(this.basis.length);
    for (const i of punkte) {
      const [x, y, z] = this.basis.subarray(3 * i, 3 * i + 3);
      for (const [[mx, my, mz], radius, weg] of ERSCHLAFFT) {
        const d = ((Math.abs(x) - mx) ** 2 + (y - my) ** 2 + (0.6 * (z - mz)) ** 2) / radius ** 2;
        for (let k = 0; k < 3; k++) {
          // Genau in der Mitte bewegt sich nichts zur Seite.
          deltas[3 * i + k] += Math.round(32767 * (weg[k] / ALT) * Math.exp(-d) * (k ? 1 : Math.sign(x) * weich(0, 0.05, Math.abs(x))));
        }
      }
    }
    return { punkte, deltas, skala: ALT / 32767 };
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
    for (const [name, gewicht] of gewichte) {
      const [, ganz, seite] = SEITE.exec(name) ?? [];
      const m = this.morphs.get(zielname(this.teil, ganz ?? name));
      if (!m) continue;
      const richtung = seite === "links" ? -1 : 1;
      for (let i = 0; i < m.punkte.length; i++) {
        const o = m.punkte[i] * 3;
        const s = m.skala * gewicht * (seite ? weich(-0.04, 0.04, richtung * this.basis[o]) : 1);
        p[o] += m.deltas[3 * i] * s;
        p[o + 1] += m.deltas[3 * i + 1] * s;
        p[o + 2] += m.deltas[3 * i + 2] * s;
      }
    }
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

export function baueNetze(angaben: Record<Koerperteil, TeilAngabe>, daten: ArrayBuffer): Netze {
  return Object.fromEntries(KOERPER.map((t) => [t, new Netz(t, angaben[t], daten)])) as Netze;
}
