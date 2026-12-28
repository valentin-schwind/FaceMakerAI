/**
 * Alle Regler als Daten: die 37 des alten FaceMaker und dahinter die neuen für Frisur, Alter, Haut, Bart, Herkunft und Ausdruck.
 *
 * Namen, Reihenfolge der Enden und Wertebereich (0 bis 1) sind dieselben wie im alten FaceMaker,
 * damit gespeicherte Gesichter aus dem alten Datensatz weiter passen.
 */

export type Sprache = "de" | "en";
export type Text = Record<Sprache, string>;

export type Gruppe = "general" | "eyes" | "eyebrows" | "nose" | "mouth" | "jaw" | "outerface" | "makeUp" | "hair"
  | "skin" | "beard" | "origin";

/** Blick der Kamera, während ein Regler benutzt wird (aus dem alten FaceMaker übernommen). */
export interface Blick {
  /** Drehung in Grad, 0 ist frontal. */
  drehung: number;
  neigung: number;
  bildwinkel: number;
  hoehe: number;
}

interface Basis {
  name: string;
  gruppe: Gruppe;
  titel: Text;
  /** Beschriftung der Stufen. Bei zwei Einträgen sind es nur die beiden Enden. */
  stufen: Text[];
  standard: number;
  blick: Blick;
}

/** Zwei Formen, dazwischen liegt das Durchschnittsgesicht. */
interface Zweiseitig extends Basis {
  art: "zweiseitig";
  unten: string;
  oben: string;
}

/** Mehrere Formen hintereinander, `null` ist das Durchschnittsgesicht. */
interface Formfolge extends Basis {
  art: "formfolge";
  formen: (string | null)[];
}

/** Wirkt auf Texturen oder auf mehrere Dinge zugleich, siehe `gesicht.ts`. */
interface Besonders extends Basis {
  art: "besonders";
  verlauf?: string[];
}

export type Regler = Zweiseitig | Formfolge | Besonders;
export type Werte = Record<string, number>;

const t = (de: string, en: string): Text => ({ de, en });
const blick = (gier: number, neigung: number, bildwinkel: number, hoehe: number): Blick => ({
  drehung: Math.round(90 - (gier * 180) / Math.PI),
  neigung: Math.round((neigung * 180) / Math.PI),
  // Damals galt der Winkel für die Höhe eines breiten Fensters, heute für die Breite des Porträts.
  bildwinkel: bildwinkel * 0.8,
  hoehe,
});

export const GRUPPEN: { id: Gruppe; titel: Text }[] = [
  { id: "general", titel: t("Allgemein", "General") },
  { id: "eyes", titel: t("Augen", "Eyes") },
  { id: "eyebrows", titel: t("Augenbrauen", "Eyebrows") },
  { id: "nose", titel: t("Nase", "Nose") },
  { id: "mouth", titel: t("Mund", "Mouth") },
  { id: "jaw", titel: t("Wangen und Kiefer", "Cheeks and Jaw") },
  { id: "outerface", titel: t("Äußere Gesichtsteile", "Outer Face Parts") },
  { id: "makeUp", titel: t("Make-Up", "Make-Up") },
  { id: "hair", titel: t("Haare", "Hair") },
  { id: "skin", titel: t("Alter und Haut", "Age and Skin") },
  { id: "beard", titel: t("Bart", "Beard") },
  { id: "origin", titel: t("Herkunft", "Origin") },
];

const HAARE = [
  t("schwarz", "black"),
  t("brünett", "brunette"),
  t("blond", "blonde"),
  t("rot", "red"),
  t("hellblond", "platinum"),
];
const HAARVERLAUF = ["#000000", "#412921", "#6b4d33", "#864e36", "#934a36", "#d1b096"];

function zwei(
  gruppe: Gruppe, name: string, titel: Text, unten: [string, Text], oben: [string, Text], b: Blick,
): Zweiseitig {
  return {
    art: "zweiseitig", gruppe, name, titel, stufen: [unten[1], oben[1]],
    unten: unten[0], oben: oben[0], standard: 0.5, blick: b,
  };
}

function besonders(
  gruppe: Gruppe, name: string, titel: Text, stufen: Text[], standard: number, b: Blick, verlauf?: string[],
): Besonders {
  return { art: "besonders", gruppe, name, titel, stufen, standard, blick: b, verlauf };
}

const AUGEN = blick(1.57, 0, 7, -5);
const MUND = blick(1.57, 0, 7, -30);
const BRAUEN = blick(1.57, 0, 7.5, 10);
const BART = blick(1.57, 0, 8.5, -30);
/** 30 Jahre auf der Skala von 20 bis 80. */
export const STANDARDALTER = 1 / 6;
/** Etwas rechts der Mitte, so lag der Scheitel vor dem Regler. */
const SCHEITELSTANDARD = 0.7;
/** Neutral ist die fünfte von sechs Stufen. */
const OHNE_AUSDRUCK = 0.8;
const OHNE_STARK = [t("ohne", "none"), t("stark", "strong")];

export const REGLER: Regler[] = [
  besonders("general", "faceGender", t("Geschlecht", "Gender"),
    [t("weiblich", "female"), t("männlich", "male")], 0.5, blick(1.57, 0, 8, 0)),
  besonders("general", "faceStyle", t("Stil", "Style"),
    [t("real", "real"), t("cartoon", "cartoon")], 0, blick(1.57, 0, 8, 0)),
  besonders("general", "skinDetails", t("Details", "Details"),
    [t("glatt", "smooth"), t("fotoecht", "photoreal")], 0.5, blick(0.8, 0, 6, -10)),
  besonders("general", "skinColor", t("Hautfarbe", "Skin Color"),
    [t("dunkel", "dark"), t("hell", "bright")], 0.5, blick(1.57, 0, 9, 0)),
  besonders("hair", "hairColor", t("Haarfarbe", "Hair Color"), HAARE, 0.5, blick(0.8, 0.5, 9, 20), HAARVERLAUF),

  zwei("eyes", "eyeDistance", t("Augenabstand", "Eyes Distance"),
    ["eyes_narrow", t("eng", "narrow")], ["eyes_wide", t("weit", "wide")], AUGEN),
  zwei("eyes", "eyeHeight", t("Augenhöhe", "Eyes Height"),
    ["eyes_up", t("hoch", "up")], ["eyes_down", t("tief", "down")], AUGEN),
  zwei("eyes", "eyeSize", t("Augengröße", "Eyes Size"),
    ["eyes_small", t("klein", "small")], ["eyes_big", t("groß", "big")], AUGEN),
  zwei("eyes", "eyeOpening", t("Augenöffnung", "Eyes Opening"),
    ["eyes_slim", t("schmal", "narrow")], ["eyes_open", t("offen", "wide")], AUGEN),
  {
    art: "formfolge", gruppe: "eyes", name: "eyeShape", titel: t("Augenform", "Eyes Shape"),
    stufen: [
      t("hängend", "droopy"), t("abfallend", "downturned"), t("rund", "round"), t("oval", "oval"),
      t("mandelförmig", "almond"), t("aufsteigend", "upturned"), t("asiatisch", "asian"),
    ],
    formen: ["eyes_droopy", "eyes_downturned", "eyes_round", null, "eyes_almond", "eyes_upturned", "eyes_asian"],
    standard: 0.5, blick: AUGEN,
  },
  besonders("eyes", "eyeColor", t("Augenfarbe", "Eyes Color"), [
    t("schwarz", "black"), t("braun", "brown"), t("bernstein", "amber"), t("grün", "green"),
    t("blau", "blue"), t("hellblau", "bright blue"), t("grau", "grey"),
  ], 1 / 6, AUGEN,
    ["#090301", "#7e3714", "#ac591a", "#498e34", "#4d6dc8", "#8896ff", "#8488a7"]),
  zwei("eyes", "eyeRotation", t("Augendrehung", "Eyes Rotation"),
    ["eyes_rotation_in", t("innen", "in")], ["eyes_rotation_out", t("außen", "out")], AUGEN),
  zwei("eyes", "eyeDepth", t("Augenhöhle", "Eyes Orbit"),
    ["eyes_bulgy", t("vorstehend", "bulgy")], ["eyes_cavernous", t("tiefliegend", "cavernous")], blick(2.5, 0, 7, -5)),

  {
    art: "formfolge", gruppe: "eyebrows", name: "eyebrowsShape", titel: t("Brauenform", "Eyebrows Shape"),
    stufen: [
      t("spitz", "pointed"), t("gerade", "straight"), t("normal", "normal"), t("rund", "round"),
      t("hakig", "hooked"),
    ],
    formen: ["eyebrows_pointed", "eyebrows_straight", null, "eyebrows_round", "eyebrows_hooked"],
    standard: 0.5, blick: BRAUEN,
  },
  besonders("eyebrows", "eyebrowsColor", t("Brauenfarbe", "Eyebrows Color"), HAARE, 0.5, BRAUEN, HAARVERLAUF),
  besonders("eyebrows", "eyebrowsLine", t("Brauenlinie", "Eyebrows Line"),
    [t("dünn", "thin"), t("dick", "thick")], 0.5, BRAUEN),

  zwei("nose", "noseLength", t("Nasenlänge", "Nose Length"),
    ["nose_short", t("kurz", "short")], ["nose_long", t("lang", "long")], blick(0.1, 0, 8, -10)),
  zwei("nose", "noseWidth", t("Nasenbreite", "Nose Width"),
    ["nose_thin", t("schmal", "thin")], ["nose_thick", t("breit", "thick")], blick(1.57, 0, 6, -10)),
  zwei("nose", "noseBridge", t("Nasenrücken", "Nosebridge"),
    ["nose_bridgethin", t("schmal", "thin")], ["nose_bridgethick", t("breit", "thick")], blick(1.57, 0, 6, 0)),
  zwei("nose", "noseCartilage", t("Nasenknorpel", "Nose Cartilage"),
    ["nose_cartilage_big", t("rund", "round")], ["nose_cartilage_small", t("flach", "flat")], blick(0.1, 0, 8, -10)),
  zwei("nose", "noseShape", t("Nasenform", "Nose Shape"),
    ["nose_snub", t("Stupsnase", "snub")], ["nose_hooked", t("Hakennase", "hooked")], blick(0.1, 0, 7, -10)),

  zwei("mouth", "lipRatio", t("Größenverhältnis", "Lip Size Ratio"),
    ["lips_upbig", t("Oberlippe", "upper lip")], ["lips_downbig", t("Unterlippe", "lower lip")], blick(1.57, 0, 6, -25)),
  zwei("mouth", "mouthWidth", t("Mundbreite", "Mouth Width"),
    ["lips_wide", t("breit", "wide")], ["lips_narrow", t("schmal", "narrow")], MUND),
  zwei("mouth", "mouthHeight", t("Mundhöhe", "Mouth Height"),
    ["lips_up", t("hoch", "up")], ["lips_down", t("tief", "down")], MUND),
  zwei("mouth", "mouthDepth", t("Mundtiefe", "Mouth Depth"),
    ["lips_backward", t("zurück", "backwards")], ["lips_forward", t("vor", "forwards")], blick(0.1, 0, 7, -30)),
  zwei("mouth", "mouthOverlap", t("Mundform", "Mouth Shape"),
    ["lips_downturned", t("abfallend", "down")], ["lips_upturned", t("aufsteigend", "up")], MUND),
  zwei("mouth", "mouthVolume", t("Lippenvolumen", "Lips Volume"),
    ["lips_thin", t("dünn", "thin")], ["lips_full", t("voll", "full")], MUND),

  zwei("jaw", "jawShape", t("Kieferform", "Jaw Shape"),
    ["chin_round", t("dreieckig", "triangle")], ["chin_square", t("eckig", "squared")], blick(1.57, 0, 7.5, -20)),
  zwei("jaw", "jawChin", t("Kinnform", "Chin Shape"),
    ["chin_pointed", t("spitz", "pointed")], ["chin_cleft", t("gespalten", "cleft")], blick(1.57, 0, 6.5, -40)),
  zwei("jaw", "jawLength", t("Kinnlänge", "Chin Length"),
    ["chin_short", t("kurz", "short")], ["chin_long", t("lang", "long")], blick(2, 0, 8.5, -30)),
  zwei("jaw", "cheeksBone", t("Wangen", "Cheeks"),
    ["cheeks_fat", t("voll", "full")], ["cheeks_scraggy", t("hager", "scraggy")], blick(2.1, 0, 7, -20)),

  zwei("outerface", "foreheadHeight", t("Stirn", "Forehead"),
    ["forehead_down", t("niedrig", "down")], ["forehead_up", t("hoch", "up")], blick(1.57, 0, 8, 20)),
  zwei("outerface", "earSize", t("Ohrengröße", "Ears Size"),
    ["ears_small", t("klein", "small")], ["ears_big", t("groß", "big")], blick(1.57, 0, 8, 0)),
  zwei("outerface", "throatSize", t("Halsgröße", "Throat Size"),
    ["throat_thin", t("dünn", "thin")], ["throat_thick", t("dick", "thick")], blick(1.57, 0, 7, -40)),

  besonders("makeUp", "lipStick", t("Lippenstift", "Lipstick"), OHNE_STARK, 0, blick(1.57, 0, 6, -30)),
  besonders("makeUp", "rouge", t("Rouge", "Rouge"), OHNE_STARK, 0, blick(0.8, 0, 9, -10)),
  besonders("makeUp", "eyeShadow", t("Lidschatten", "Eye Shadow"), OHNE_STARK, 0, blick(1.57, 0, 6, 5)),

  // Neu in FaceMakerAI. Neue Regler immer hinten anfügen, an der Reihenfolge hängen die Links.
  besonders("hair", "hairLength", t("Haarlänge", "Hair Length"), [
    t("zurückgekämmt", "combed back"), t("kurz", "short"), t("kinnlang", "chin"), t("schulterlang", "shoulder"),
    t("lang", "long"),
  ], 0, blick(1.57, 0, 9.25, -8)),
  besonders("hair", "hairWaves", t("Wellen", "Waves"),
    [t("glatt", "straight"), t("wellig", "wavy"), t("lockig", "curly")], 0, blick(1.57, 0, 9.25, -8)),
  besonders("hair", "hairStrands", t("Strähnen", "Strands"),
    [t("fein", "fine"), t("dick", "thick")], 0.2, blick(1.57, 0, 9.25, -8)),
  besonders("hair", "hairVolume", t("Volumen", "Volume"),
    [t("flach", "flat"), t("viel", "full")], 0.5, blick(1.57, 0, 9.25, -8)),

  // Nur Erwachsene. 30 Jahre entspricht dem Gesicht des alten FaceMaker.
  besonders("skin", "faceAge", t("Alter", "Age"),
    [20, 30, 40, 50, 60, 70, 80].map((jahre) => t(`${jahre} Jahre`, `${jahre} years`)), STANDARDALTER, blick(1.57, 0, 8, 0)),
  besonders("skin", "skinFreckles", t("Sommersprossen", "Freckles"),
    [t("ohne", "none"), t("viele", "many")], 0, blick(1.57, 0, 7, -10)),
  besonders("skin", "skinMoles", t("Muttermale", "Moles"),
    [t("ohne", "none"), t("viele", "many")], 0, blick(1.57, 0, 7, -10)),
  besonders("skin", "skinScar", t("Narbe", "Scar"), OHNE_STARK, 0, blick(1.3, 0, 7, -10)),
  besonders("skin", "faceAsymmetry", t("Asymmetrie", "Asymmetry"),
    [t("ohne", "none"), t("stark", "strong")], 0, blick(1.57, 0, 8, 0)),
  besonders("hair", "hairGrey", t("Graue Haare", "Grey Hair"),
    [t("ohne", "none"), t("grau", "grey")], 0, blick(1.57, 0, 9.25, 0)),
  besonders("beard", "beardLength", t("Bartlänge", "Beard Length"), [
    t("ohne", "none"), t("Stoppeln", "stubble"), t("kurz", "short"), t("voll", "full"), t("lang", "long"),
  ], 0, BART),
  besonders("beard", "beardDensity", t("Bartdichte", "Beard Density"),
    [t("licht", "sparse"), t("dicht", "dense")], 0.7, BART),
  besonders("beard", "beardShape", t("Bartform", "Beard Shape"),
    [t("Schnurrbart", "moustache"), t("Kinnbart", "goatee"), t("Vollbart", "full beard")], 1, BART),
  // Gesichtszüge ohne Hautfarbe, die hat ihren eigenen Regler. Null ist das europäische Gesicht des alten FaceMaker.
  besonders("origin", "originAfrican", t("Afrikanisch", "African"), OHNE_STARK, 0, blick(1.57, 0, 8, 0)),
  besonders("origin", "originEastAsian", t("Ostasiatisch", "East Asian"), OHNE_STARK, 0, blick(1.57, 0, 8, 0)),
  besonders("origin", "originSouthAsian", t("Südasiatisch", "South Asian"), OHNE_STARK, 0, blick(1.57, 0, 8, 0)),

  besonders("hair", "hairCoils", t("Krause", "Coils"), OHNE_STARK, 0, blick(1.57, 0, 9.25, -8)),
  besonders("hair", "hairBangs", t("Pony", "Bangs"),
    [t("ohne", "none"), t("halb", "half"), t("lang", "long")], 0, blick(1.57, 0, 8, 10)),
  // Links und rechts im Bild, nicht von der Person aus.
  besonders("hair", "hairParting", t("Scheitel", "Parting"),
    [t("links", "left"), t("Mitte", "middle"), t("rechts", "right")], SCHEITELSTANDARD, blick(1.57, 0.3, 9.25, 10)),
  besonders("eyebrows", "eyebrowsLength", t("Brauenlänge", "Eyebrows Length"),
    [t("kurz", "short"), t("lang", "long")], 0.5, BRAUEN),
  // Trauer und Freude liegen links und rechts neben neutral, so führt ein Weg stufenlos von traurig bis lächelnd.
  besonders("general", "expression", t("Ausdruck", "Expression"), [
    t("Wut", "anger"), t("Ekel", "disgust"), t("Angst", "fear"), t("Trauer", "sadness"), t("neutral", "neutral"), t("Freude", "joy"),
  ], OHNE_AUSDRUCK, blick(1.57, 0, 8, 0)),
];

/** So viele Regler hatten frühere Links: vor der Frisur, mit Länge und Wellen, mit der ganzen Frisur, mit Alter bis Herkunft, mit Krause bis Brauenlänge. */
const ALTE_REGLER = [37, 39, 41, 53, 57];

export const REGLER_NACH_NAME = new Map(REGLER.map((r) => [r.name, r]));

export function standardwerte(): Werte {
  return Object.fromEntries(REGLER.map((r) => [r.name, r.standard]));
}

/** Prüft Werte aus fremder Quelle (Datei, Link). Unbekanntes fällt weg, Fehlendes wird Standard. */
export function pruefeWerte(roh: unknown): Werte {
  const werte = standardwerte();
  if (typeof roh !== "object" || roh === null) return werte;
  for (const [name, wert] of Object.entries(roh)) {
    if (REGLER_NACH_NAME.has(name) && typeof wert === "number" && Number.isFinite(wert)) {
      werte[name] = Math.min(1, Math.max(0, wert));
    }
  }
  return werte;
}

/** Ein zufälliges Gesicht. Meist nahe am Durchschnitt, sonst sehen fast alle verzerrt aus. */
export function zufallswerte(zufall: () => number = Math.random): Werte {
  const mitte = () => (zufall() + zufall() + zufall()) / 3;
  const werte = standardwerte();
  for (const r of REGLER) if (r.art !== "besonders") werte[r.name] = mitte();
  werte.faceGender = zufall();
  werte.skinDetails = zufall();
  werte.skinColor = 0.12 + 0.7 * zufall();
  werte.hairColor = zufall();
  werte.eyeColor = zufall();
  werte.hairLength = zufall() < 0.6 * werte.faceGender ? 0.3 * zufall() : 0.2 + 0.8 * zufall();
  werte.hairWaves = zufall();
  if (zufall() < 0.15) werte.hairCoils = zufall() ** 0.5;
  if (zufall() < 0.25) werte.hairBangs = zufall() ** 0.5;
  werte.hairParting = zufall();
  werte.eyebrowsLength = mitte();
  werte.hairStrands = 0.6 * zufall();
  werte.hairVolume = mitte();
  werte.eyebrowsColor = Math.min(1, Math.max(0, werte.hairColor + 0.2 * (zufall() - 0.6)));
  werte.eyebrowsLine = mitte();
  if (werte.faceGender < 0.45) for (const n of ["lipStick", "rouge", "eyeShadow"]) werte[n] = 0.6 * zufall() * zufall();
  werte.faceAge = zufall() ** 1.5;
  const alt = Math.max(0, werte.faceAge - STANDARDALTER);
  werte.hairGrey = Math.min(1, 1.6 * alt * zufall());
  werte.faceAsymmetry = 0.4 * zufall();
  if (zufall() < 0.25) werte.skinFreckles = zufall();
  if (zufall() < 0.3) werte.skinMoles = 0.7 * zufall();
  if (zufall() < 0.05) werte.skinScar = zufall();
  if (werte.faceGender > 0.65 && zufall() < 0.5) {
    werte.beardLength = 0.1 + 0.75 * zufall();
    werte.beardDensity = 0.4 + 0.6 * zufall();
    werte.beardShape = zufall() < 0.6 ? 1 : zufall();
  }
  const herkunft = ["originAfrican", "originEastAsian", "originSouthAsian"][Math.floor(4 * zufall())];
  if (herkunft) werte[herkunft] = 0.4 + 0.6 * zufall();
  for (const n of Object.keys(werte)) werte[n] = Math.round(werte[n] * 100) / 100;
  return werte;
}

/** Lage zwischen zwei Stufen: Nummer der unteren Stufe und Anteil der oberen. */
export function zwischenStufen(wert: number, anzahl: number): [number, number] {
  const x = Math.min(1, Math.max(0, wert)) * (anzahl - 1);
  const i = Math.min(anzahl - 2, Math.floor(x + 1e-9));
  return [i, Math.max(0, x - i)];
}

/** Kurzform für den Link: je Regler zwei Zeichen (Tausendstel zur Basis 36). */
export function alsLink(werte: Werte): string {
  return REGLER.map((r) => Math.round(werte[r.name] * 1000).toString(36).padStart(2, "0")).join("");
}

export function ausLink(text: string): Werte | null {
  if (![...ALTE_REGLER, REGLER.length].includes(text.length / 2) || !/^[0-9a-z]+$/.test(text)) return null;
  return pruefeWerte(
    Object.fromEntries(REGLER.slice(0, text.length / 2).map((r, i) => [r.name, parseInt(text.slice(2 * i, 2 * i + 2), 36) / 1000])),
  );
}
