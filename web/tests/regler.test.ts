import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ANORDNUNG } from "../src/bedienfeld";
import { HILFE } from "../src/hilfe";
import { Frisur, frisurVon } from "../src/frisur";
import { ebenen, gewichte, KOERPER, TEILE, TEXTUREN } from "../src/gesicht";
import { baueNetze } from "../src/modelle";
import { alsLink, ausLink, pruefeWerte, REGLER, standardwerte, zufallswerte, zwischenStufen, type Werte } from "../src/regler";

const assets = new URL("../public/assets/", import.meta.url);
const angaben = JSON.parse(readFileSync(new URL("modelle.json", assets), "utf8"));
const roh = readFileSync(new URL("modelle.bin", assets));
const daten = roh.buffer.slice(roh.byteOffset, roh.byteOffset + roh.byteLength) as ArrayBuffer;

describe("Regler", () => {
  it("sind die 37 des alten FaceMaker und vier für die Frisur", () => {
    expect(REGLER.slice(37).map((r) => r.name)).toEqual(["hairLength", "hairWaves", "hairStrands", "hairVolume"]);
    expect(new Set(REGLER.map((r) => r.name)).size).toBe(41);
  });

  it("stehen alle einmal im Bedienfeld und in der Hilfe, in ihrer Gruppe", () => {
    const soll = REGLER.map((r) => `${r.gruppe} ${r.name}`).sort();
    const feld = Object.values(ANORDNUNG).flat().flatMap(([g, namen]) => namen.map((n) => `${g} ${n}`));
    const hilfe = Object.entries(HILFE).flatMap(([g, h]) => Object.keys(h.regler).map((n) => `${g} ${n}`));
    expect(feld.sort()).toEqual(soll);
    expect(hilfe.sort()).toEqual(soll);
  });

  it("haben für jede Form ein Morphziel im Modell", () => {
    const ziele = new Set(angaben.face.morphs.map((m: { name: string }) => m.name));
    for (const r of REGLER) {
      const formen = r.art === "zweiseitig" ? [r.unten, r.oben] : r.art === "formfolge" ? r.formen : [];
      for (const f of formen) if (f) expect(ziele, r.name).toContain(f);
    }
  });

  it("verändern in der Grundstellung keine Form", () => {
    expect([...gewichte(standardwerte())]).toEqual([["male", 0.5]]);
  });

  it("wirken alle: jeder ändert Form oder Farbe", () => {
    const bild = (w: ReturnType<typeof standardwerte>) =>
      JSON.stringify([[...gewichte(w)], TEILE.map((t) => ebenen(t, w)), frisurVon({ ...w, hairLength: 1 }), w.hairLength]);
    for (const r of REGLER) {
      for (const ende of [0, 1]) {
        if (ende === r.standard) continue;
        expect(bild({ ...standardwerte(), [r.name]: ende }), r.name).not.toBe(bild(standardwerte()));
      }
    }
  });

  it("treffen die Stufen genau und mischen dazwischen", () => {
    expect(zwischenStufen(0, 5)).toEqual([0, 0]);
    expect(zwischenStufen(1, 5)).toEqual([3, 1]);
    expect(zwischenStufen(0.375, 5)).toEqual([1, 0.5]);
    expect(gewichte({ ...standardwerte(), eyeShape: 0 }).get("eyes_droopy")).toBe(1);
    expect(gewichte({ ...standardwerte(), eyeShape: 1 }).get("eyes_asian")).toBe(1);
  });

  it("nutzen nur Texturen, die auch geladen werden", () => {
    for (let i = 0; i < 200; i++) {
      const w = zufallswerte();
      for (const t of TEILE) for (const e of ebenen(t, w)) expect(TEXTUREN).toContain(e.bild);
    }
  });
});

describe("Speichern", () => {
  it("bringt ein Gesicht über den Link unverändert zurück", () => {
    const w = zufallswerte();
    const zurueck = ausLink(alsLink(w))!;
    for (const r of REGLER) expect(zurueck[r.name]).toBeCloseTo(w[r.name], 3);
  });

  it("liest alte Links, was damals fehlte, steht auf Standard", () => {
    const w = zufallswerte();
    for (const anzahl of [37, 39]) {
      const zurueck = ausLink(alsLink(w).slice(0, 2 * anzahl))!;
      REGLER.forEach((r, i) => expect(zurueck[r.name], r.name).toBeCloseTo(i < anzahl ? w[r.name] : r.standard, 3));
    }
  });

  it("weist fremde Links ab und begrenzt fremde Werte", () => {
    expect(ausLink("abschnitt")).toBeNull();
    expect(ausLink("z".repeat(74))!.faceGender).toBe(1);
    expect(pruefeWerte({ noseWidth: 7, eyeSize: "x", fremd: 1 })).toEqual({ ...standardwerte(), noseWidth: 1 });
    expect(pruefeWerte(null)).toEqual(standardwerte());
  });
});

describe("Netz", () => {
  const netze = baueNetze(angaben, daten);
  const position = () => Float32Array.from(netze.face.geometrie.getAttribute("position").array);

  it("kehrt nach einer Verformung in die Grundform zurück", () => {
    netze.face.verforme(new Map());
    const vorher = position();
    netze.face.verforme(new Map([["nose_long", 1]]));
    expect(position()).not.toEqual(vorher);
    netze.face.verforme(new Map());
    expect(position()).toEqual(vorher);
  });

  it("hat nach jeder Verformung gültige Normalen", () => {
    for (const teil of KOERPER) {
      netze[teil].verforme(gewichte(zufallswerte()));
      const n = netze[teil].geometrie.getAttribute("normal").array;
      expect(n.every(Number.isFinite), teil).toBe(true);
    }
  });
});

describe("Frisur", () => {
  const netze = baueNetze(angaben, daten);
  // Ungefähr die Fläche der Haartextur, Bilder gibt es in diesem Test nicht.
  const frisur = new Frisur(netze.face, netze.shirt, (u, v) => Number(v > 0.62 + 0.18 * Math.max(0, 1 - Math.abs(u - 0.5) / 0.25)));
  const forme = (hairLength: number, hairWaves = 0, faceGender = 0.5, mehr = {}) => {
    const w: Werte = { ...standardwerte(), hairLength, hairWaves, faceGender, ...mehr };
    for (const t of KOERPER) netze[t].verforme(gewichte(w));
    frisur.forme(w, gewichte(w));
    return frisur.geometrie.getAttribute("position").array;
  };
  const tiefste = (p: ArrayLike<number>) => {
    let y = Infinity;
    for (let i = 1; i < p.length; i += 3) y = Math.min(y, p[i]);
    return y;
  };

  it("wird mit dem Regler länger", () => {
    const enden = [0.25, 0.5, 0.75, 1].map((l) => tiefste(forme(l)));
    for (let i = 1; i < enden.length; i++) expect(enden[i]).toBeLessThan(enden[i - 1] - 0.15);
  });

  it("steht mit mehr Volumen weiter ab", () => {
    // Mittlerer Abstand vom Scheitelpunkt aus, nur oberhalb der Ohren.
    const abstand = (hairVolume: number) => {
      const p = forme(0.5, 0, 0.5, { hairVolume });
      let [summe, zahl] = [0, 0];
      for (let i = 0; i < p.length; i += 3) {
        if (p[i + 1] < 0.2) continue;
        summe += Math.hypot(p[i], p[i + 1] - 0.12, p[i + 2] + 0.38);
        zahl++;
      }
      return summe / zahl;
    };
    expect(abstand(0.5)).toBeGreaterThan(abstand(0) + 0.01);
    expect(abstand(1)).toBeGreaterThan(abstand(0.5) + 0.03);
  });

  it("lässt das Gesicht in jeder Länge frei", () => {
    for (const l of [0.25, 0.5, 0.75, 1]) for (const wellen of [0, 1]) for (const hairVolume of [0, 1]) {
      const p = forme(l, wellen, 0.5, { hairVolume, hairStrands: 1 - hairVolume });
      let verdeckt = 0;
      for (let i = 0; i < p.length; i += 3) {
        if (Math.abs(p[i]) < 0.28 && p[i + 1] > -0.5 && p[i + 1] < 0.3 && p[i + 2] > -0.1) verdeckt++;
      }
      expect(verdeckt, `Länge ${l}, Wellen ${wellen}`).toBe(0);
    }
  });

  it("gleitet an den Schultern vorbei", () => {
    // Je Feld von vorn gesehen: Haar liegt vor der Brust oder hinter dem Rücken, nicht dazwischen.
    const feld = (x: number, y: number) => `${Math.round(x / 0.08)} ${Math.round(y / 0.08)}`;
    for (const wellen of [0, 1]) {
      const p = forme(1, wellen);
      const rumpf = new Map<string, [number, number]>();
      const s = netze.shirt.geometrie.getAttribute("position").array;
      for (let i = 0; i < s.length; i += 3) {
        const [vorn, hinten] = rumpf.get(feld(s[i], s[i + 1])) ?? [-9, 9];
        rumpf.set(feld(s[i], s[i + 1]), [Math.max(vorn, s[i + 2]), Math.min(hinten, s[i + 2])]);
      }
      let [darin, alle] = [0, 0];
      for (let i = 0; i < p.length; i += 3) {
        const r = rumpf.get(feld(p[i], p[i + 1]));
        if (!r) continue;
        alle++;
        if (p[i + 2] < r[0] - 0.06 && p[i + 2] > r[1] + 0.06) darin++;
      }
      expect(alle).toBeGreaterThan(1000);
      expect(darin / alle, `Wellen ${wellen}`).toBeLessThan(0.01);
    }
  });

  it("hat gültige Punkte und kehrt in jede Form zurück", () => {
    const vorher = Float32Array.from(forme(0.6, 0.7));
    expect(vorher.every(Number.isFinite)).toBe(true);
    expect(frisur.geometrie.getAttribute("normal").array.every(Number.isFinite)).toBe(true);
    for (const l of [0, 0.2, 0.4, 0.9]) forme(l, 1, l);
    expect(Buffer.from(forme(0.6, 0.7).buffer).equals(Buffer.from(vorher.buffer))).toBe(true);
  });
});
