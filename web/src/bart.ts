/**
 * Der Bart aus vielen kurzen Haaren. Er wächst aus der Gesichtshaut, wo die Textur `bartform` es vorsieht, und fällt mit
 * zunehmender Länge nach unten. Wie bei der Frisur gibt er nur die Form vor, echtes Haar macht das Bildmodell daraus.
 */

import { BufferAttribute, BufferGeometry, Sphere, Vector3 } from "three";
import type { Netz } from "./modelle";
import { zwischenStufen, type Werte } from "./regler";
import { zufallsfolge } from "./zufall";

const HAARE = 16000;
const PUNKTE = 8;
/** Zu den fünf Stufen des Reglers: Länge am Kinn. Ein Kopf ist etwa 1,3 hoch, 0,01 sind knapp 2 mm. */
const LAENGEN = [0, 0.009, 0.045, 0.12, 0.36];
/** Länger wird der Schnurrbart nicht, sonst verdeckt er den Mund. */
const SCHNURRBART = 0.048;

const weich = (von: number, bis: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - von) / (bis - von)));
  return t * t * (3 - 2 * t);
};

/** Wächst bei dieser Bartform (0 bis 1) an einer Stelle Bart, die erst `ab` einer Form dazugehört? Mit weichem Rand. */
export const waechst = (form: number, ab: number): number => weich(-0.05, 0.06, form - ab);

/** Alle Reglerwerte des Barts als Schlüssel. */
export const bartVon = (w: Werte): string =>
  w.beardLength ? [w.beardLength, w.beardDensity, w.beardShape].join(" ") : "";

interface Wurzel {
  ecken: [number, number, number];
  anteile: [number, number, number];
  dicht: number;
  ab: number;
  z: [number, number, number, number];
}

export class Bart {
  readonly geometrie = new BufferGeometry();
  private readonly wurzeln: Wurzel[] = [];
  private readonly wirksam: Set<string>;
  private stand = "";

  /**
   * `wuchs` sagt je Texturstelle, wie dicht der Bart dort wächst und ab welcher Bartform. `kopfhaar` ist die Deckung der
   * Haare auf der Kopfhaut, von dort bekommt der Bart seine Farbe.
   */
  constructor(
    private readonly gesicht: Netz, private readonly pullover: Netz,
    wuchs: (u: number, v: number) => [number, number], kopfhaar: (u: number, v: number) => number,
  ) {
    const zufall = zufallsfolge(23);
    this.setzeWurzeln(wuchs, zufall);
    this.wirksam = new Set(["male", "cartoon", ...gesicht.bewegen(new Set(this.wurzeln.flatMap((w) => w.ecken)), 0.003)]);

    const n = HAARE * PUNKTE * 2;
    const uv = new Float32Array(n * 2);
    const index = new Uint32Array(HAARE * (PUNKTE - 1) * 6);
    let k = 0;
    for (let nr = 0; nr < HAARE; nr++) {
      let [u, v] = [0.5, 0.85];
      for (let i = 0; i < 20; i++) {
        const [a, b] = [0.25 + 0.5 * zufall(), 0.72 + 0.22 * zufall()];
        if (kopfhaar(a, b) > 0.98) {
          [u, v] = [a, b];
          break;
        }
      }
      for (let i = 0; i < PUNKTE; i++) for (let j = 0; j < 2; j++) {
        const e = (nr * PUNKTE + i) * 2 + j;
        uv[2 * e] = u + (j - 0.5) * 0.004;
        uv[2 * e + 1] = v + 0.01 * (i / PUNKTE);
      }
      for (let i = 0; i < PUNKTE - 1; i++) {
        const a = (nr * PUNKTE + i) * 2;
        index.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], k);
        k += 6;
      }
    }
    const g = this.geometrie;
    g.setIndex(new BufferAttribute(index, 1));
    g.setAttribute("uv", new BufferAttribute(uv, 2));
    for (const name of ["position", "normal", "kiPunkt0", "kiPunkt1", "kiNormale0", "kiNormale1"]) {
      g.setAttribute(name, new BufferAttribute(new Float32Array(n * 3), 3));
    }
    g.setAttribute("haar", new BufferAttribute(new Float32Array(n * 4), 4));
    g.boundingSphere = new Sphere(new Vector3(0, -0.4, 0), 4);
  }

  private setzeWurzeln(wuchs: (u: number, v: number) => [number, number], zufall: () => number): void {
    const uv = this.gesicht.geometrie.getAttribute("uv");
    const ort = this.gesicht.geometrie.getAttribute("position");
    const index = this.gesicht.geometrie.getIndex()!;
    const dreiecke: [number, number, number][] = [];
    const summe: number[] = [];
    let gesamt = 0;
    const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
    for (let i = 0; i < index.count; i += 3) {
      const d: [number, number, number] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      const mitte = [0, 1].map((k) => d.reduce((s, e) => s + uv.getComponent(e, k) / 3, 0));
      // Nur grob vorsortiert, genau entscheidet unten jede Wurzel für sich.
      if (Math.max(...d.map((e) => wuchs(uv.getX(e), uv.getY(e))[0]), wuchs(mitte[0], mitte[1])[0]) < 0.05) continue;
      a.fromBufferAttribute(ort, d[0]);
      b.fromBufferAttribute(ort, d[1]).sub(a);
      c.fromBufferAttribute(ort, d[2]).sub(a);
      gesamt += b.cross(c).length();
      dreiecke.push(d);
      summe.push(gesamt);
    }
    if (!dreiecke.length) throw new Error("Die Bartform ist leer");
    while (this.wurzeln.length < HAARE) {
      const ziel = zufall() * gesamt;
      let [unten, oben] = [0, summe.length - 1];
      while (unten < oben) {
        const m = (unten + oben) >> 1;
        if (summe[m] < ziel) unten = m + 1;
        else oben = m;
      }
      let [s, t] = [zufall(), zufall()];
      if (s + t > 1) [s, t] = [1 - s, 1 - t];
      const ecken = dreiecke[unten];
      const anteile: Wurzel["anteile"] = [1 - s - t, s, t];
      const [u, v] = [0, 1].map((k) => ecken.reduce((x, e, j) => x + uv.getComponent(e, k) * anteile[j], 0));
      const [dicht, ab] = wuchs(u, v);
      // Der Schnurrbart wächst auf kleiner Fläche und muss trotzdem decken.
      if (dicht < 0.05 + 0.9 * zufall() || (ab > 0.12 && zufall() < 0.6)) continue;
      this.wurzeln.push({ ecken, anteile, dicht, ab, z: [zufall(), zufall(), zufall(), zufall()] });
    }
  }

  /** Bringt den Bart in Form. Die Netze von Gesicht und Pullover müssen schon verformt sein. */
  forme(werte: Werte, gewichte: Map<string, number>): void {
    const stand = JSON.stringify([bartVon(werte), werte.beardLength && [...gewichte].filter(([n]) => this.wirksam.has(n.split("|")[0]))]);
    if (stand === this.stand) return;
    this.stand = stand;
    const [stufe, anteil] = zwischenStufen(werte.beardLength, LAENGEN.length);
    const laengste = LAENGEN[stufe] + (LAENGEN[stufe + 1] - LAENGEN[stufe]) * anteil;
    const { gesicht, geometrie, wurzeln } = this;
    const haut = gesicht.geometrie.getAttribute("position").array;
    const hautnormale = gesicht.geometrie.getAttribute("normal").array;
    const position = geometrie.getAttribute("position").array;
    const normal = geometrie.getAttribute("normal").array;
    const haar = geometrie.getAttribute("haar").array;
    const brust = laengste > 0.15 ? this.messeBrust() : null;
    const p = [0, 0, 0];
    const n = [0, 0, 0];
    const r = [0, 0, 0];
    for (let nr = 0; nr < HAARE; nr++) {
      const w = wurzeln[nr];
      p.fill(0);
      n.fill(0);
      for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) {
        p[k] += haut[w.ecken[j] * 3 + k] * w.anteile[j];
        n[k] += hautnormale[w.ecken[j] * 3 + k] * w.anteile[j];
      }
      const nl = Math.hypot(n[0], n[1], n[2]) || 1;
      for (let k = 0; k < 3; k++) n[k] /= nl;

      // Dichte und Form schalten Haare einzeln ein und aus, die übrigen bleiben dabei an ihrem Platz.
      const da = laengste > 0 && w.z[0] < (0.12 + 0.88 * werte.beardDensity) * waechst(werte.beardShape, w.ab);
      // Am Rand des Schnurrbarts geht `ab` in den Kinnbart über.
      const mitte = w.ab < 0.12;
      const seite = Math.sign(p[0]) || 1;
      // An Wangen und Hals ist der Bart kürzer als am Kinn, wie nach dem Stutzen.
      const kuerzer = 1 - weich(0.03, 0.3, laengste) * 0.85 * weich(0.02, 0.28, Math.abs(p[0]));
      const amHals = weich(-0.6, -0.68, p[1]) * weich(0.03, 0.12, laengste);
      // Nur was am Kinn wächst, fällt über die Brust. Von der Seite hängt der Bart frei neben dem Hals.
      const vorn = p[2] > -0.05 && amHals < 0.01;
      const l = da ? (mitte ? Math.min(SCHNURRBART, laengste) : laengste * kuerzer * (1 - 0.7 * amHals)) * (0.7 + 0.45 * w.z[1]) : 0;
      const fall = weich(0.01, 0.09, l);
      const breite = da ? (0.7 + 0.3 * weich(0.01, 0.06, laengste)) * (mitte ? 1.25 : 1) * (0.0011 + 0.0009 * w.z[2] + 0.0009 * fall) : 0;
      const licht = 0.8 + 0.35 * w.z[3];
      r[0] = n[0] * (1 - 0.35 * fall) + (mitte ? seite * 0.6 * fall : 0) + (w.z[2] - 0.5) * 0.5;
      r[1] = n[1] - 0.35 - 0.5 * fall;
      r[2] = n[2] + (w.z[3] - 0.5) * 0.3;
      // Lange Bärte laufen nach unten zusammen und wellen sich leicht.
      const zug = 0.55 * fall;
      const welle = 0.3 * weich(0.04, 0.15, l);
      const phase = w.z[1] * 6.3 + p[0] * 20;
      const schritt = l / (PUNKTE - 1);
      for (let i = 0; i < PUNKTE; i++) {
        const rl = Math.hypot(r[0], r[1], r[2]) || 1;
        const [rx, ry, rz] = [r[0] / rl, r[1] / rl, r[2] / rl];
        // quer zu Haar und Haut
        let qx = ry * n[2] - rz * n[1];
        let qy = rz * n[0] - rx * n[2];
        let qz = rx * n[1] - ry * n[0];
        const ql = Math.hypot(qx, qy, qz) || 1;
        qx /= ql;
        qy /= ql;
        qz /= ql;
        const t = i / (PUNKTE - 1);
        const spitz = breite * (1 - 0.7 * t * t);
        for (let j = 0; j < 2; j++) {
          const s = 2 * j - 1;
          const e = (nr * PUNKTE + i) * 2 + j;
          position[3 * e] = p[0] + qx * s * spitz;
          position[3 * e + 1] = p[1] + qy * s * spitz;
          position[3 * e + 2] = p[2] + qz * s * spitz;
          normal[3 * e] = n[0] + qx * s * 0.4;
          normal[3 * e + 1] = n[1] + qy * s * 0.4;
          normal[3 * e + 2] = n[2] + qz * s * 0.4;
          haar[4 * e] = rx;
          haar[4 * e + 1] = ry;
          haar[4 * e + 2] = rz;
          haar[4 * e + 3] = licht * (0.8 + 0.25 * t);
        }
        p[0] += rx * schritt;
        p[1] += ry * schritt;
        p[2] += rz * schritt;
        if (brust && vorn && p[1] < -0.6) p[2] = Math.max(p[2], brust(p[1]) + 0.02 + 0.05 * w.z[0]);
        r[0] = rx + (mitte ? 0 : -0.3 * zug * Math.sign(p[0]) * weich(0.02, 0.1, Math.abs(p[0]))) + welle * 0.5 * Math.cos(phase + 9 * t);
        r[1] = ry - zug;
        r[2] = rz + welle * 0.35 * Math.sin(phase + 9 * t);
      }
    }
    for (const name of ["position", "normal", "haar"]) geometrie.getAttribute(name).needsUpdate = true;
  }

  /** Wie weit Hals und Pullover in der Mitte nach vorn reichen, je Höhe. */
  private messeBrust(): (y: number) => number {
    const [oben, hoehe, felder] = [-0.6, 0.05, 20];
    const vorn = new Float32Array(felder).fill(-1);
    for (const netz of [this.gesicht, this.pullover]) {
      const p = netz.geometrie.getAttribute("position").array;
      for (let i = 0; i < p.length; i += 3) {
        const feld = Math.floor((oben - p[i + 1]) / hoehe);
        if (Math.abs(p[i]) < 0.25 && feld >= 0 && feld < felder) vorn[feld] = Math.max(vorn[feld], p[i + 2]);
      }
    }
    return (y) => {
      const x = Math.max(0, Math.min(felder - 1.001, (oben - y) / hoehe - 0.5));
      const i = Math.floor(x);
      return vorn[i] + (vorn[i + 1] - vorn[i]) * (x - i);
    };
  }
}
