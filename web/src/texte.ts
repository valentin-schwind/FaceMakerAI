import type { Sprache, Text } from "./regler";

const TEXTE = {
  zurueck: { de: "Rückgängig", en: "Undo" },
  vor: { de: "Wiederholen", en: "Redo" },
  zufall: { de: "Zufallsgesicht", en: "Random face" },
  neu: { de: "Zurücksetzen", en: "Reset" },
  sichern: { de: "Sichern und laden", en: "Save and load" },
  alsBild: { de: "3D-Ansicht als Bild (PNG)", en: "3D view as image (PNG)" },
  alsKiBild: { de: "KI-Gesicht als Bild (PNG)", en: "AI face as image (PNG)" },
  alsGlb: { de: "3D-Modell mit Texturen (GLB)", en: "3D model with textures (GLB)" },
  alsWerte: { de: "Reglerwerte (JSON)", en: "Slider values (JSON)" },
  alsLink: { de: "Link zu diesem Gesicht kopieren", en: "Copy link to this face" },
  laden: { de: "Reglerwerte laden …", en: "Load slider values …" },
  modell: { de: "3D-Modell", en: "3D model" },
  kiGesicht: { de: "KI-Gesicht", en: "AI face" },
  licht: { de: "Licht", en: "Light" },
  kamera: { de: "Kamera folgt", en: "Camera follows" },
  kameraTipp: {
    de: "Die Kamera zeigt beim Ziehen die passende Stelle, etwa die Nase im Profil",
    en: "While you drag, the camera shows the matching spot, such as the nose in profile",
  },
  frontal: { de: "Frontal", en: "Front" },
  person: { de: "Andere Person", en: "Other person" },
  personTipp: {
    de: "Gleiche Reglerwerte, andere Person",
    en: "Same slider values, different person",
  },
  laedt: { de: "Gesicht wird geladen", en: "Loading face" },
  regler: { de: "Regler", en: "Sliders" },
  gruppen: { de: "Gesichtsbereiche", en: "Face areas" },
  zuruecksetzen: { de: "zurücksetzen", en: "reset" },
  ansicht: {
    de: "3D-Gesicht. Ziehen dreht, das Mausrad zoomt, ein Klick öffnet die passenden Regler.",
    en: "3D face. Drag to rotate, scroll to zoom, click to open the matching sliders.",
  },
  kiAlt: { de: "Realistisches Gesicht zu den eingestellten Reglerwerten", en: "Realistic face for the current slider values" },
  kiRechnet: { de: "rechnet …", en: "rendering …" },
  kiAktuell: { de: "aktuell", en: "up to date" },
  kiLaedt: { de: "Das Bildmodell wird geladen. Beim ersten Start dauert der Download einige Minuten.",
    en: "The image model is loading. On first start the download takes a few minutes." },
  kiFehlt: {
    de: "Hier erscheint das realistische Gesicht, sobald der Bildserver läuft. Er braucht einen Rechner mit Grafikkarte: server/app.py starten, dann verbindet sich diese Seite von selbst.",
    en: "The realistic face appears here once the image server is running. It needs a computer with a graphics card: start server/app.py and this page connects by itself.",
  },
  kiDefekt: {
    de: "Das Bildmodell ließ sich nicht laden. Den Grund zeigt das Fenster, in dem server/app.py läuft.",
    en: "The image model could not be loaded. The window running server/app.py shows why.",
  },
  kiFehler: { de: "Bild fehlgeschlagen, neuer Versuch bei der nächsten Änderung", en: "Image failed, retrying on the next change" },
  linkKopiert: { de: "Link kopiert", en: "Link copied" },
  linkManuell: { de: "Kopieren nicht erlaubt, der Link steht in der Adresszeile", en: "Copying not allowed, the link is in the address bar" },
  dateiFalsch: { de: "Diese Datei enthält keine Reglerwerte", en: "This file contains no slider values" },
  ladeFehler: { de: "Das Gesicht konnte nicht geladen werden. Bitte die Seite neu laden.", en: "The face could not be loaded. Please reload the page." },
} satisfies Record<string, Text>;

export type Schluessel = keyof typeof TEXTE;

let sprache: Sprache = "de";
export const aktuelleSprache = () => sprache;
export const setzeSprache = (s: Sprache) => { sprache = s; };
export const text = (k: Schluessel) => TEXTE[k][sprache];
export const istSchluessel = (k: string | undefined): k is Schluessel => !!k && k in TEXTE;
