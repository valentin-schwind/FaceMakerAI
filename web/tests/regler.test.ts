import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ANORDNUNG } from "../src/bedienfeld";
import { HILFE } from "../src/hilfe";
import { Bart, bartVon, waechst } from "../src/bart";
import { Frisur, frisurVon } from "../src/frisur";
import { ebenen, gewichte, HERKUNFT, KOERPER, ohneMakeup, fuerKanten, TEILE, TEXTUREN } from "../src/gesicht";
import { baueNetze } from "../src/modelle";
import { alsLink, ausLink, pruefeWerte, REGLER, standardwerte, zufallswerte, zwischenStufen, type Werte } from "../src/regler";

const assets = new URL("../public/assets/", import.meta.url);
const angaben = JSON.parse(readFileSync(new URL("modelle.json", assets), "utf8"));
const mimik = JSON.parse(readFileSync(new URL("mimik.json", assets), "utf8"));
const lies = (name: string) => {
  const roh = readFileSync(new URL(name, assets));
  return roh.buffer.slice(roh.byteOffset, roh.byteOffset + roh.byteLength) as ArrayBuffer;
};
const daten = lies("modelle.bin");
const mimikdaten = lies("mimik.bin");

describe("Regler", () => {
  it("sind die 37 des alten FaceMaker und dahinter die neuen in fester Reihenfolge", () => {
    expect(REGLER.slice(37).map((r) => r.name)).toEqual([
      "hairLength", "hairWaves", "hairStrands", "hairVolume",
      "faceAge", "skinFreckles", "skinMoles", "skinScar", "faceAsymmetry", "hairGrey",
      "beardLength", "beardDensity", "beardShape", "originAfrican", "originEastAsian", "originSouthAsian", "hairCoils",
      "hairBangs", "hairParting", "eyebrowsLength", "expression",
    ]);
    expect(new Set(REGLER.map((r) => r.name)).size).toBe(58);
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

  it("enden bei Formen, die es bei Menschen gibt, und bleiben dazwischen gleichmäßig", () => {
    const abstand = (eyeDistance: number) => gewichte({ ...standardwerte(), eyeDistance }).get("eyes_wide") ?? 0;
    expect(abstand(1)).toBeCloseTo(0.6);
    expect(abstand(0.75)).toBeCloseTo(0.3);
    expect(gewichte({ ...standardwerte(), earSize: 1 }).get("ears_big")).toBe(1);
  });

  it("wirken alle: jeder ändert Form oder Farbe", () => {
    const bild = (w: ReturnType<typeof standardwerte>) =>
      JSON.stringify([[...gewichte(w)], TEILE.map((t) => ebenen(t, w)), frisurVon({ ...w, hairLength: 1 }), w.hairLength,
        bartVon({ ...w, beardLength: 1 }), w.beardLength]);
    for (const r of REGLER) {
      if (r.name === "faceAge") expect(bild({ ...standardwerte(), faceAge: 1 })).not.toBe(bild(standardwerte()));
      if (r.name === "faceAge") continue; // unter 30 Jahren ändert sich nur der Text für das Bildmodell
      for (const ende of [0, 1]) {
        if (ende === r.standard) continue;
        expect(bild({ ...standardwerte(), [r.name]: ende }), r.name).not.toBe(bild(standardwerte()));
      }
    }
  });

  it("lassen Herkunft und Hautfarbe getrennt und mischen Herkünfte ohne Übertreibung", () => {
    const w = standardwerte();
    for (const n of Object.keys(HERKUNFT)) {
      for (const t of TEILE) expect(ebenen(t, { ...w, [n]: 1 }), n).toEqual(ebenen(t, w));
    }
    const alle = gewichte({ ...w, originAfrican: 1, originEastAsian: 1, originSouthAsian: 1 }).get("nose_thick")!;
    const breiten = Object.values(HERKUNFT).map((f) => f.nose_thick);
    expect(alle).toBeCloseTo(breiten.reduce((a, b) => a + b) / breiten.length);
  });

  it("führen den Ausdruck ohne Sprung von Trauer über neutral zur Freude", () => {
    const form = (expression: number, name: string) => gewichte({ ...standardwerte(), expression }).get(name) ?? 0;
    expect(form(0.6, "mimik_trauer")).toBeCloseTo(1);
    expect(form(0.7, "mimik_trauer")).toBeCloseTo(0.5);
    expect(form(0.9, "mimik_freude")).toBeCloseTo(0.5);
    expect(form(1, "mimik_freude")).toBeCloseTo(1);
    expect(form(1, "mimik_trauer")).toBe(0);
  });

  it("überschreiten zusammen keine Form", () => {
    const w = Object.fromEntries(REGLER.map((r) => [r.name, 1]));
    for (const [name, wert] of gewichte(w)) expect(wert, name).toBeLessThanOrEqual(1);
  });

  it("geben dem Bildmodell Hautflecken mit, aber kein Make-up", () => {
    const flecken = { ...standardwerte(), skinFreckles: 1, skinMoles: 1, skinScar: 1 };
    const w = { ...flecken, lipStick: 1, rouge: 1, eyeShadow: 1 };
    expect(ohneMakeup(w)).toEqual(flecken);
    expect(ebenen("face", w).length).toBe(ebenen("face", standardwerte()).length + 6);
  });

  it("lassen für die Kanten nur Stoppeln weg", () => {
    const laenge = (beardLength: number) => fuerKanten({ ...standardwerte(), beardLength }).beardLength;
    expect([0, 0.25, 0.49, 0.5, 1].map(laenge)).toEqual([0, 0, 0, 0.5, 1]);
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
    for (const anzahl of [37, 39, 41, 53, 57]) {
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
  const netze = baueNetze(angaben, daten, mimik, mimikdaten);
  const position = () => Float32Array.from(netze.face.geometrie.getAttribute("position").array);

  it("kehrt nach einer Verformung in die Grundform zurück", () => {
    netze.face.verforme(new Map());
    const vorher = position();
    netze.face.verforme(new Map([["nose_long", 1]]));
    expect(position()).not.toEqual(vorher);
    netze.face.verforme(new Map());
    expect(position()).toEqual(vorher);
  });

  it("verschiebt bei Asymmetrie nur eine Seite", () => {
    netze.face.verforme(new Map());
    const vorher = position();
    netze.face.verforme(new Map([["eyes_down|links", 1]]));
    const nachher = position();
    let [links, rechts] = [0, 0];
    for (let i = 0; i < vorher.length; i += 3) {
      const weg = Math.abs(nachher[i + 1] - vorher[i + 1]);
      if (vorher[i] < -0.05) links = Math.max(links, weg);
      if (vorher[i] > 0.05) rechts = Math.max(rechts, weg);
    }
    expect(links).toBeGreaterThan(0.04);
    expect(rechts).toBe(0);
  });

  it("hebt bei Freude die Mundwinkel und senkt sie bei Trauer", () => {
    const mund = (expression: number) => {
      netze.face.verforme(new Map());
      const vorher = position();
      netze.face.verforme(gewichte({ ...standardwerte(), faceGender: 0, expression }));
      const nachher = position();
      const hoeher = (x: number) => {
        let [summe, zahl] = [0, 0];
        for (let i = 0; i < vorher.length; i += 3) {
          if (Math.abs(Math.abs(vorher[i]) - x) > 0.02 || Math.abs(vorher[i + 1] + 0.345) > 0.02) continue;
          summe += nachher[i + 1] - vorher[i + 1];
          zahl++;
        }
        return summe / zahl;
      };
      return { winkel: hoeher(0.15), mitte: hoeher(0) };
    };
    expect(mund(1).winkel).toBeGreaterThan(0.01);
    expect(mund(0.8)).toEqual({ winkel: 0, mitte: 0 });
    const traurig = mund(0.6);
    expect(traurig.winkel).toBeLessThan(0);
    expect(traurig.winkel - traurig.mitte).toBeLessThan(-0.002); // das Kinn schiebt die Mitte hoch
  });

  it("öffnet bei Freude und Ekel den Mund und zeigt dahinter Zähne, bei neutral bleiben sie verborgen", () => {
    const g = netze.face.geometrie;
    const index = g.getIndex()!.array;
    // Vorderste Stelle in der Mitte zwischen den Lippen: Gehört sie zu einem Zahn?
    const zahnVorn = (expression: number) => {
      netze.face.verforme(gewichte({ ...standardwerte(), expression }));
      const p = g.getAttribute("position").array;
      let zaehne = 0;
      for (let y = -0.4; y < -0.3; y += 0.002) {
        let [vorn, zahn] = [-Infinity, false];
        for (let i = 0; i < index.length; i += 3) {
          const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
          const x = 0.012;
          const d = (p[b + 1] - p[c + 1]) * (p[a] - p[c]) + (p[c] - p[b]) * (p[a + 1] - p[c + 1]);
          if (!d) continue;
          const u = ((p[b + 1] - p[c + 1]) * (x - p[c]) + (p[c] - p[b]) * (y - p[c + 1])) / d;
          const v = ((p[c + 1] - p[a + 1]) * (x - p[c]) + (p[a] - p[c]) * (y - p[c + 1])) / d;
          const z = u * p[a + 2] + v * p[b + 2] + (1 - u - v) * p[c + 2];
          if (u >= 0 && v >= 0 && u + v <= 1 && z > vorn) [vorn, zahn] = [z, i >= netze.face.zahnanfang];
        }
        zaehne += Number(zahn);
      }
      return zaehne;
    };
    for (const expression of [0.2, 1]) expect(zahnVorn(expression), String(expression)).toBeGreaterThan(4);
    for (const expression of [0, 0.6, 0.8]) expect(zahnVorn(expression), String(expression)).toBe(0);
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
  const netze = baueNetze(angaben, daten, mimik, mimikdaten);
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

  it("fällt als Pony in die Stirn, ohne die Augen zu verdecken", () => {
    const stirn = (hairBangs: number) => {
      const p = forme(0.5, 0, 0.5, { hairBangs });
      let [y, anzahl] = [Infinity, 0];
      for (let i = 0; i < p.length; i += 3) {
        if (Math.abs(p[i]) > 0.15 || p[i + 2] < 0.1) continue;
        y = Math.min(y, p[i + 1]);
        anzahl++;
      }
      return { y, anzahl };
    };
    const [ohne, halb, lang] = [0, 0.5, 1].map(stirn);
    expect(halb.anzahl).toBeGreaterThan(ohne.anzahl + 1000);
    expect(lang.y).toBeLessThan(halb.y - 0.05);
    expect(lang.y).toBeGreaterThan(0.08);
  });

  it("fällt je nach Scheitel anders", () => {
    const links = [...forme(0.5, 0, 0.5, { hairParting: 0 })];
    expect([...forme(0.5, 0, 0.5, { hairParting: 1 })]).not.toEqual(links);
    expect([...forme(0.5, 0, 0.5, { hairParting: 0 })]).toEqual(links);
  });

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
    for (const l of [0.25, 0.5, 0.75, 1]) for (const wellen of [0, 1]) for (const hairVolume of [0, 1]) for (const hairCoils of [0, 0.5, 1]) {
      const p = forme(l, wellen, 0.5, { hairVolume, hairCoils, hairStrands: 1 - hairVolume });
      let verdeckt = 0;
      for (let i = 0; i < p.length; i += 3) {
        if (Math.abs(p[i]) < 0.28 && p[i + 1] > -0.5 && p[i + 1] < 0.3 && p[i + 2] > -0.1) verdeckt++;
      }
      expect(verdeckt, `Länge ${l}, Wellen ${wellen}, Krause ${hairCoils}`).toBe(0);
    }
  });

  it("steht kraus rund vom Kopf ab, statt zu fallen", () => {
    const masse = (hairCoils: number) => {
      const p = forme(0.75, 0.5, 0.5, { hairCoils });
      let [oben, unten] = [-9, 9];
      for (let i = 1; i < p.length; i += 3) [oben, unten] = [Math.max(oben, p[i]), Math.min(unten, p[i])];
      return { oben, unten };
    };
    const [glatt, kraus] = [masse(0), masse(1)];
    expect(kraus.oben).toBeGreaterThan(glatt.oben + 0.2);
    expect(kraus.unten).toBeGreaterThan(glatt.unten);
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

describe("Bart", () => {
  const netze = baueNetze(angaben, daten, mimik, mimikdaten);
  // Vereinfachte Form: ein Streifen unter der Nase gehört zum Schnurrbart, das Kinn darunter zum Vollbart.
  const bart = new Bart(netze.face, netze.shirt, (u, v) =>
    [Number(Math.abs(u - 0.5) < 0.12 && v > 0.36 && v < 0.48), v > 0.45 ? 0 : 0.8], () => 1);
  const forme = (mehr: Partial<Werte>) => {
    const w = { ...standardwerte(), faceGender: 1, ...mehr } as Werte;
    for (const t of KOERPER) netze[t].verforme(gewichte(w));
    bart.forme(w, gewichte(w));
    return Float32Array.from(bart.geometrie.getAttribute("position").array);
  };
  /** Höhe der untersten Spitze und Anzahl der sichtbaren Haare. */
  const messe = (p: Float32Array) => {
    let [tief, zahl] = [Infinity, 0];
    for (let i = 0; i < p.length; i += 48) { // 8 Punkte mit je 2 Ecken
      if (Math.hypot(p[i] - p[i + 45], p[i + 1] - p[i + 46], p[i + 2] - p[i + 47]) < 1e-3) continue;
      zahl++;
      tief = Math.min(tief, p[i + 46]);
    }
    return { tief, zahl };
  };

  it("wächst mit dem Regler und ist ganz links weg", () => {
    expect(messe(forme({ beardLength: 0 })).zahl).toBe(0);
    const tiefen = [0.25, 0.5, 0.75, 1].map((beardLength) => messe(forme({ beardLength })).tief);
    for (let i = 1; i < tiefen.length; i++) expect(tiefen[i]).toBeLessThan(tiefen[i - 1] - 0.01);
  });

  it("wird dichter und breitet sich mit der Form aus", () => {
    const zahl = (mehr: Partial<Werte>) => messe(forme({ beardLength: 0.6, ...mehr })).zahl;
    expect(zahl({ beardDensity: 1 })).toBeGreaterThan(2 * zahl({ beardDensity: 0.2 }));
    expect(zahl({ beardShape: 1 })).toBeGreaterThan(1.5 * zahl({ beardShape: 0 }));
    expect(zahl({ beardShape: 0 })).toBeGreaterThan(0);
    expect([waechst(0, 0) > 0.3, waechst(0, 0.5), waechst(1, 0.92)]).toEqual([true, 0, 1]);
  });

  it("hat gültige Punkte und kehrt in jede Form zurück", () => {
    const vorher = forme({ beardLength: 1 });
    for (const name of ["position", "normal", "haar"]) {
      expect(bart.geometrie.getAttribute(name).array.every(Number.isFinite), name).toBe(true);
    }
    forme({ beardLength: 0.3, faceGender: 0 });
    expect(Buffer.from(forme({ beardLength: 1 }).buffer).equals(Buffer.from(vorher.buffer))).toBe(true);
  });
});
