/** Übersetzt Reglerwerte in Gewichte der Morphziele und Deckkraft der Texturebenen. */

import { REGLER, zwischenStufen, type Werte } from "./regler";

/** Teile mit fertigem Modell. Das offene Haar (`hair`) wird berechnet, siehe `frisur.ts`. */
export type Koerperteil = "face" | "lashes" | "eyes" | "shirt";
export type Teil = Koerperteil | "hair";
export const KOERPER: Koerperteil[] = ["face", "lashes", "eyes", "shirt"];
export const TEILE: Teil[] = [...KOERPER, "hair"];

export interface Ebene {
  bild: string;
  deckkraft: number;
  mischung: "source-over" | "multiply" | "copy";
}

const HAARE = ["black", "brunette", "mediumblonde", "red", "brightblonde"];
const IRIS = ["black", "brown", "amber", "green", "blue", "brightblue", "grey"];

/** Gewichte je Morphziel. Die Namen folgen den Zielen des Gesichts (`eyes_big`, `nose_long`, ...). */
export function gewichte(werte: Werte): Map<string, number> {
  const g = new Map<string, number>();
  const setze = (name: string | null, wert: number) => {
    if (name && wert > 0) g.set(name, wert);
  };
  for (const r of REGLER) {
    const w = werte[r.name];
    if (r.art === "zweiseitig") {
      setze(r.unten, 1 - 2 * w);
      setze(r.oben, 2 * w - 1);
    } else if (r.art === "formfolge") {
      const [i, anteil] = zwischenStufen(w, r.formen.length);
      setze(r.formen[i], 1 - anteil);
      setze(r.formen[i + 1], anteil);
    }
  }
  setze("male", werte.faceGender);
  setze("cartoon", werte.faceStyle);
  return g;
}

/** Name des Ziels in einem Teil: Wimpern und Augäpfel führen `eyes_big` nur als `big`. */
export function zielname(teil: Teil, morph: string): string {
  return teil === "lashes" || teil === "eyes" ? morph.replace(/^eyes_/, "") : morph;
}

/** Überblendung ohne Loch: die untere Farbe bleibt deckend, die obere kommt darüber. */
function ueberblendung(praefix: string, farben: string[], wert: number): Ebene[] {
  const [i, anteil] = zwischenStufen(wert, farben.length);
  return [
    { bild: praefix + farben[i], deckkraft: 1, mischung: "source-over" },
    { bild: praefix + farben[i + 1], deckkraft: anteil, mischung: "source-over" },
  ];
}

export function makeup(w: Werte): Ebene[] {
  return [
    { bild: "skin_eyeshadow", deckkraft: w.eyeShadow, mischung: "multiply" },
    { bild: "skin_lipstick", deckkraft: w.lipStick, mischung: "multiply" },
    { bild: "skin_rouge", deckkraft: w.rouge, mischung: "multiply" },
  ];
}

export const ohneMakeup = (w: Werte): Werte => ({ ...w, eyeShadow: 0, lipStick: 0, rouge: 0 });

/** Die Haare decken in jeder Farbe dieselbe Fläche. */
export const HAARFORM: Ebene[] = [{ bild: "hair_black", deckkraft: 1, mischung: "source-over" }];

/** Nur die Iris, ohne Augapfel. */
export const iris = (w: Werte): Ebene[] => ueberblendung("eye_", IRIS, w.eyeColor);

export function ebenen(teil: Teil, w: Werte): Ebene[] {
  const alle: Ebene[] = [];
  const normal = (bild: string, deckkraft: number) => alle.push({ bild, deckkraft, mischung: "source-over" });
  const mal = (bild: string, deckkraft: number) => alle.push({ bild, deckkraft, mischung: "multiply" });

  if (teil === "face") {
    normal("skin_base", 1);
    normal("skin_noDetails_dark", 1 - 2 * w.skinColor);
    normal("skin_noDetails_bright", 2 * w.skinColor - 1);
    mal("skin_details", w.skinDetails);
    normal("skin_male", w.faceGender);
    alle.push(...ueberblendung("hair_", HAARE, w.hairColor));

    const [farbe, farbanteil] = zwischenStufen(w.eyebrowsColor, HAARE.length);
    const [dichte, dichteanteil] = zwischenStufen(w.eyebrowsLine, 3);
    const dichten = ["thin", "normal", "thick"];
    for (const [f, a] of [[farbe, 1 - farbanteil], [farbe + 1, farbanteil]]) {
      mal(`eyebrows_${HAARE[f]}_${dichten[dichte]}`, a * (1 - dichteanteil));
      mal(`eyebrows_${HAARE[f]}_${dichten[dichte + 1]}`, a * dichteanteil);
    }
    alle.push(...makeup(w));
  } else if (teil === "lashes") {
    alle.push({ bild: "lashes_female", deckkraft: 1 - w.faceGender, mischung: "copy" });
    normal("lashes_male", w.faceGender);
  } else if (teil === "eyes") {
    normal("eye_white", 1);
    normal("eye_details", 1 - w.faceStyle);
    normal("eye_black", 1);
    alle.push(...iris(w));
  } else if (teil === "hair") {
    alle.push(...ueberblendung("hair_", HAARE, w.hairColor));
  } else {
    normal("shirt_grey", 1);
  }
  // Eine Ebene mit "copy" leert die Fläche und muss deshalb auch bei Deckkraft 0 gezeichnet werden.
  return alle.filter((e) => e.deckkraft > 0.001 || e.mischung === "copy");
}

/** Alle Texturen, die je gebraucht werden. */
export const TEXTUREN: string[] = [
  "skin_base", "skin_noDetails_dark", "skin_noDetails_bright", "skin_details", "skin_male",
  ...HAARE.map((f) => `hair_${f}`),
  ...HAARE.flatMap((f) => ["thin", "normal", "thick"].map((d) => `eyebrows_${f}_${d}`)),
  "skin_eyeshadow", "skin_lipstick", "skin_rouge", "lashes_female", "lashes_male", "shirt_grey",
  "eye_white", "eye_details", ...IRIS.map((f) => `eye_${f}`),
];
