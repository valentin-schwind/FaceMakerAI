import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ANORDNUNG } from "../src/bedienfeld";
import { HILFE } from "../src/hilfe";
import { ebenen, gewichte, TEILE, TEXTUREN } from "../src/gesicht";
import { baueNetze } from "../src/modelle";
import { alsLink, ausLink, pruefeWerte, REGLER, standardwerte, zufallswerte, zwischenStufen } from "../src/regler";

const assets = new URL("../public/assets/", import.meta.url);
const angaben = JSON.parse(readFileSync(new URL("modelle.json", assets), "utf8"));
const roh = readFileSync(new URL("modelle.bin", assets));
const daten = roh.buffer.slice(roh.byteOffset, roh.byteOffset + roh.byteLength) as ArrayBuffer;

describe("Regler", () => {
  it("sind die 37 des alten FaceMaker", () => {
    expect(REGLER).toHaveLength(37);
    expect(new Set(REGLER.map((r) => r.name)).size).toBe(37);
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
      JSON.stringify([[...gewichte(w)], TEILE.map((t) => ebenen(t, w))]);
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
    for (const teil of TEILE) {
      netze[teil].verforme(gewichte(zufallswerte()));
      const n = netze[teil].geometrie.getAttribute("normal").array;
      expect(n.every(Number.isFinite), teil).toBe(true);
    }
  });
});
