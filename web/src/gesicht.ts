/** Übersetzt Reglerwerte in Gewichte der Morphziele und Deckkraft der Texturebenen. */

import { REGLER, STANDARDALTER, zwischenStufen, type Werte } from "./regler";

/** Teile mit fertigem Modell. Offenes Haar (`hair`) und Bart (`beard`) werden berechnet, siehe `frisur.ts` und `bart.ts`. */
export type Koerperteil = "face" | "lashes" | "eyes" | "shirt";
export type Haarteil = "hair" | "beard";
export type Teil = Koerperteil | Haarteil;
export const KOERPER: Koerperteil[] = ["face", "lashes", "eyes", "shirt"];
export const TEILE: Teil[] = [...KOERPER, "hair", "beard"];
export const istHaar = (teil: Teil): teil is Haarteil => teil === "hair" || teil === "beard";

export interface Ebene {
  bild: string;
  deckkraft: number;
  mischung: "source-over" | "multiply" | "copy" | "hard-light";
  /** Nur beim Bart: seine Farbe und Form. Das Bild sagt dann, wo er ab welcher Form wächst. */
  bart?: { farbe: string; form: number };
  /** Nur bei den Brauen: So viel länger sind sie nach außen hin. */
  dehnung?: number;
}

const HAARE = ["black", "brunette", "mediumblonde", "red", "brightblonde"];
const IRIS = ["black", "brown", "amber", "green", "blue", "brightblue", "grey"];

/** Wie weit das Gesicht über 30 Jahre hinaus gealtert ist, von 0 bis 1 (80 Jahre). */
export const gealtert = (w: Werte): number => Math.max(0, (w.faceAge - STANDARDALTER) / (1 - STANDARDALTER));

/** Mit 80 Jahren: Lider und Mundwinkel hängen, Lippen werden dünner, Nase und Ohren länger, Wangen und Kiefer erschlaffen. Die Falten sind eine Textur. */
const ALTERSFORM: Record<string, number> = {
  eyes_droopy: 0.45, eyes_slim: 0.35, eyes_cavernous: 0.25, lips_thin: 0.45, lips_downturned: 0.4, nose_long: 0.25,
  ears_big: 0.5, cheeks_scraggy: 0.2, chin_square: 0.25, gesicht_alt: 1,
};

/**
 * Formen zur Herkunft. Afrikanisch und ostasiatisch treffen am rechten Ende die mittleren Unterschiede aus Zhuang u. a.
 * 2010 (Ann. Occup. Hyg. 54(4), 391–402, 3.997 Berufstätige in den USA): Breite von Nase, Mund, Gesicht und Kiefer,
 * Gesichtslänge, Augenabstand und Nasentiefe. Lippenvolumen und Augenform sind dort nicht gemessen und geschätzt, für
 * Südasien fanden sich keine vergleichbaren Mittelwerte, diese Formen sind ganz geschätzt.
 */
export const HERKUNFT: Record<string, Record<string, number>> = {
  originAfrican: {
    nose_thick: 0.8, lips_wide: 0.37, gesicht_breit: 0.07, chin_long: 0.25, eyes_wide: 0.19, nose_cartilage_small: 0.36,
    nose_short: 0.15, chin_round: 0.11, lips_full: 0.6,
  },
  originEastAsian: {
    nose_thick: 0.38, gesicht_breit: 0.47, eyes_wide: 0.08, nose_cartilage_small: 0.31, chin_square: 0.04, eyes_asian: 0.8,
  },
  originSouthAsian: { nose_thick: 0.25, nose_hooked: 0.3, eyes_almond: 0.6, eyes_big: 0.2, eyes_cavernous: 0.45, lips_full: 0.3 },
};

/** Zusammen höchstens ein ganzes Gesicht, sonst würden sich mehrere Herkünfte zu Übertreibungen addieren. */
export function herkunft(w: Werte): [string, number][] {
  const summe = Object.keys(HERKUNFT).reduce((s, n) => s + w[n], 0);
  return Object.keys(HERKUNFT).map((n) => [n, w[n] / Math.max(1, summe)]);
}

/** Stufen des Ausdrucks. Ihre Muskelbewegungen (`mimik_…`, `offen_…`, `mann_…`) stehen in `tools/mimik_uebertragen.py`. */
export const AUSDRUCK = ["wut", "ekel", "angst", "trauer", null, "freude"];
/** Bei diesen Stufen geht der Mund auf. */
const MUND_OFFEN = ["ekel", "angst", "freude"];
/** Hier bewegen sich die Brauen bei Männern anders. */
const MANN_ANDERS = ["ekel", "angst", "trauer"];

/** Verschiebt nur eine Gesichtshälfte: `links` und `rechts` im Bild. */
export const SEITE = /^(.*)\|(links|rechts)$/;
const SCHIEF: Record<string, number> = {
  "eyes_down|links": 0.3, "eyes_slim|links": 0.6, "eyebrows_pointed|rechts": 0.35, "lips_up|rechts": 0.28, "nose_thick|links": 0.5,
  "chin_square|rechts": 0.6, "cheeks_scraggy|links": 0.35, "ears_big|rechts": 0.5,
};

/**
 * Manche Formen des alten FaceMaker gehen weit über das hinaus, was es bei Menschen gibt. Ihr Regler endet jetzt bei diesem
 * Anteil der alten Form, geschätzt nach Augenschein.
 */
const GRENZE: Record<string, number> = {
  eyes_narrow: 0.65, eyes_wide: 0.6, eyes_rotation_in: 0.8, eyes_rotation_out: 0.8, nose_thin: 0.7, nose_long: 0.75, nose_short: 0.85,
  nose_bridgethick: 0.8, lips_narrow: 0.8, lips_up: 0.65, lips_down: 0.65, throat_thick: 0.7,
};

/** Gewichte je Morphziel. Die Namen folgen den Zielen des Gesichts (`eyes_big`, `nose_long`, ...). */
export function gewichte(werte: Werte): Map<string, number> {
  const g = new Map<string, number>();
  const setze = (name: string | null, wert: number) => {
    if (name && wert > 0) g.set(name, Math.min(1, (g.get(name) ?? 0) + wert));
  };
  for (const r of REGLER) {
    const w = werte[r.name];
    if (r.art === "zweiseitig") {
      setze(r.unten, (1 - 2 * w) * (GRENZE[r.unten] ?? 1));
      setze(r.oben, (2 * w - 1) * (GRENZE[r.oben] ?? 1));
    } else if (r.art === "formfolge") {
      const [i, anteil] = zwischenStufen(w, r.formen.length);
      setze(r.formen[i], 1 - anteil);
      setze(r.formen[i + 1], anteil);
    }
  }
  setze("male", werte.faceGender);
  setze("cartoon", werte.faceStyle);
  const dazu = (formen: Record<string, number>, anteil: number) => {
    for (const [name, wert] of Object.entries(formen)) setze(name, wert * anteil);
  };
  dazu(ALTERSFORM, gealtert(werte));
  for (const [name, anteil] of herkunft(werte)) dazu(HERKUNFT[name], anteil);
  const [stufe, anteil] = zwischenStufen(werte.expression, AUSDRUCK.length);
  let offen = 0;
  for (const [name, teil] of [[AUSDRUCK[stufe], 1 - anteil], [AUSDRUCK[stufe + 1], anteil]] as const) {
    if (!name) continue;
    setze(`mimik_${name}`, teil);
    if (MANN_ANDERS.includes(name)) setze(`mann_${name}`, teil * werte.faceGender);
    // Schwach bleibt der Mund zu, ein leichtes Lächeln zeigt noch keine Zähne.
    if (MUND_OFFEN.includes(name)) {
      setze(`offen_${name}`, teil ** 2);
      offen += teil ** 2;
    }
  }
  setze("mund_offen", offen);
  dazu(SCHIEF, werte.faceAsymmetry);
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

/** Was zur Haut selbst gehört. Daraus macht das Bildmodell echte Sommersprossen, Muttermale und eine echte Narbe. */
export const hautflecken = (w: Werte): Ebene[] => [
  { bild: "skin_freckles", deckkraft: w.skinFreckles, mischung: "multiply" },
  { bild: "skin_moles", deckkraft: w.skinMoles, mischung: "multiply" },
  { bild: "skin_scar", deckkraft: w.skinScar, mischung: "multiply" },
];

/** Make-up. Das Bildmodell schwächt es stark ab, deshalb kommt es erst danach auf sein Bild und wirkt ohne ein neues. */
export function makeup(w: Werte): Ebene[] {
  return [
    { bild: "skin_eyeshadow", deckkraft: w.eyeShadow, mischung: "multiply" },
    { bild: "skin_lipstick", deckkraft: w.lipStick, mischung: "multiply" },
    { bild: "skin_rouge", deckkraft: w.rouge, mischung: "multiply" },
  ];
}

export const ohneMakeup = (w: Werte): Werte =>
  ({ ...w, eyeShadow: 0, lipStick: 0, rouge: 0 });

/** Bis zur Stufe „kurz“ gelten Barthaare als Stoppeln. */
const KURZER_BART = 0.5;

/**
 * Dasselbe Gesicht ohne Stoppeln und Hautflecken, für die Kanten. Daraus würde das Bildmodell dort dunkle Krümel machen.
 * Längere Bärte bleiben, denn ohne ihre Kanten scheint das Kinn durch.
 */
export const fuerKanten = (w: Werte): Werte =>
  ({ ...w, skinFreckles: 0, skinMoles: 0, skinScar: 0, beardLength: w.beardLength < KURZER_BART ? 0 : w.beardLength });

/** Haarfarbe mit grauem Anteil darüber. */
const haarfarbe = (w: Werte): Ebene[] =>
  [...ueberblendung("hair_", HAARE, w.hairColor), { bild: "hair_grey", deckkraft: w.hairGrey, mischung: "source-over" }];

const BARTFARBEN = [[8, 7, 7], [44, 29, 22], [84, 60, 41], [105, 58, 40], [160, 134, 104]];
const BARTGRAU = [168, 165, 160];

/** Der Schatten der Bartwurzeln auf der Haut, in der Farbe der Haare. Die Form dazu malt die Szene. */
function bartschatten(w: Werte): Ebene {
  const [i, anteil] = zwischenStufen(w.hairColor, BARTFARBEN.length);
  const farbe = BARTGRAU.map((grau, k) => {
    const ton = BARTFARBEN[i][k] + (BARTFARBEN[i + 1][k] - BARTFARBEN[i][k]) * anteil;
    return Math.round(ton + (grau - ton) * w.hairGrey);
  });
  const deckkraft = Math.min(1, 6 * w.beardLength) * (0.25 + 0.45 * w.beardDensity);
  return { bild: "bartform", deckkraft, mischung: "source-over", bart: { farbe: `rgb(${farbe.join(" ")})`, form: w.beardShape } };
}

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
    // Die beiden Enden sind fast schwarz und fast weiß gezeichnet, so etwas gibt es nicht.
    normal("skin_noDetails_dark", 0.9 * (1 - 2 * w.skinColor));
    normal("skin_noDetails_bright", 0.72 * (2 * w.skinColor - 1));
    mal("skin_details", w.skinDetails);
    alle.push({ bild: "skin_age_female", deckkraft: gealtert(w) * (1 - w.faceGender), mischung: "hard-light" });
    alle.push({ bild: "skin_age_male", deckkraft: gealtert(w) * w.faceGender, mischung: "hard-light" });
    normal("skin_male", w.faceGender);
    alle.push(bartschatten(w));
    alle.push(...haarfarbe(w));

    const [farbe, farbanteil] = zwischenStufen(w.eyebrowsColor, HAARE.length);
    const [dichte, dichteanteil] = zwischenStufen(w.eyebrowsLine, 3);
    const dichten = ["thin", "normal", "thick"];
    const dehnung = 0.7 + 0.6 * w.eyebrowsLength;
    const braue = (bild: string, deckkraft: number) =>
      alle.push({ bild, deckkraft, mischung: "multiply", ...(dehnung === 1 ? {} : { dehnung }) });
    // Brauen ergrauen mit den Haaren, aber schwächer, sonst verschwinden sie im Gesicht.
    const grau = 0.6 * w.hairGrey;
    const grautoene = [[farbe, (1 - farbanteil) * (1 - grau)], [farbe + 1, farbanteil * (1 - grau)], [HAARE.length - 1, grau]];
    for (const [f, a] of grautoene) {
      braue(`eyebrows_${HAARE[f]}_${dichten[dichte]}`, a * (1 - dichteanteil));
      braue(`eyebrows_${HAARE[f]}_${dichten[dichte + 1]}`, a * dichteanteil);
    }
    alle.push(...hautflecken(w), ...makeup(w));
  } else if (teil === "lashes") {
    alle.push({ bild: "lashes_female", deckkraft: 1 - w.faceGender, mischung: "copy" });
    normal("lashes_male", w.faceGender);
  } else if (teil === "eyes") {
    normal("eye_white", 1);
    normal("eye_details", 1 - w.faceStyle);
    normal("eye_black", 1);
    alle.push(...iris(w));
  } else if (istHaar(teil)) {
    alle.push(...haarfarbe(w));
  } else {
    normal("shirt_grey", 1);
  }
  // Eine Ebene mit "copy" leert die Fläche und muss deshalb auch bei Deckkraft 0 gezeichnet werden.
  return alle.filter((e) => e.deckkraft > 0.001 || e.mischung === "copy");
}

/** Alle Texturen, die je gebraucht werden. */
export const TEXTUREN: string[] = [
  "skin_base", "skin_noDetails_dark", "skin_noDetails_bright", "skin_details", "skin_male",
  "skin_age_female", "skin_age_male", "skin_freckles", "skin_moles", "skin_scar", "hair_grey", "bartform",
  ...HAARE.map((f) => `hair_${f}`),
  ...HAARE.flatMap((f) => ["thin", "normal", "thick"].map((d) => `eyebrows_${f}_${d}`)),
  "skin_eyeshadow", "skin_lipstick", "skin_rouge", "lashes_female", "lashes_male", "shirt_grey", "shirt_relief",
  "eye_white", "eye_details", ...IRIS.map((f) => `eye_${f}`),
];
