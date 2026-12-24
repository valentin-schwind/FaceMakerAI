import type { Sprache, Text } from "./regler";

const TEXTE = {
  zurueck: { de: "Rückgängig", en: "Undo" },
  vor: { de: "Wiederholen", en: "Redo" },
  zufall: { de: "Zufallsgesicht", en: "Random face" },
  neu: { de: "Gesamtes Gesicht zurücksetzen", en: "Reset complete face" },
  ordnen: { de: "Reglergruppen zurück an ihren Platz", en: "Reset user interface" },
  aufgabe: { de: "Gestalte ein beliebiges Gesicht.", en: "Create an arbitrary face." },
  hilfe: { de: "So geht es", en: "How it works" },
  erklaerung: { de: "Erklärung", en: "about these sliders" },
  weiter: { de: "Weiter", en: "Continue" },
  sichern: { de: "Sichern", en: "Save" },
  alsBild: { de: "3D-Ansicht als Bild (PNG)", en: "3D view as image (PNG)" },
  alsKiBild: { de: "KI-Gesicht als Bild (PNG)", en: "AI face as image (PNG)" },
  alsGlb: { de: "3D-Modell mit Texturen (GLB)", en: "3D model with textures (GLB)" },
  alsWerte: { de: "Reglerwerte (JSON)", en: "Slider values (JSON)" },
  alsLink: { de: "Link zu diesem Gesicht kopieren", en: "Copy link to this face" },
  laden: { de: "Reglerwerte laden …", en: "Load slider values …" },
  modell: { de: "3D-Modell", en: "3D model" },
  kiGesicht: { de: "KI-Gesicht", en: "AI face" },
  licht: { de: "Lichteinstellung ändern", en: "Change light setting" },
  kamera: {
    de: "Kamera folgt den Reglern, etwa ins Profil bei der Nase",
    en: "Camera follows the sliders, such as to the profile for the nose",
  },
  frontal: { de: "Von vorn zeigen", en: "Show from the front" },
  person: { de: "Andere Person im KI-Gesicht, gleiche Reglerwerte", en: "Different person in the AI face, same slider values" },
  laedt: { de: "Gesicht wird geladen", en: "Loading face" },
  regler: { de: "Regler", en: "Sliders" },
  gruppen: { de: "Gesichtsbereiche", en: "Face areas" },
  zuruecksetzen: { de: "zurücksetzen", en: "reset" },
  ansicht: {
    de: "3D-Gesicht. Ziehen dreht, das Mausrad zoomt, ein Klick öffnet die passenden Regler.",
    en: "3D face. Drag to rotate, scroll to zoom, click to open the matching sliders.",
  },
  kiAlt: { de: "Realistisches Gesicht zu den eingestellten Reglerwerten", en: "Realistic face for the current slider values" },
  kiRechnet: { de: "Erzeuge AI-Avatar …", en: "Generating AI avatar …" },
  kiLaedt: { de: "Das KI-Modell wird geladen. Beim ersten Start dauert das einige Minuten.",
    en: "The AI model is loading. On first start this takes a few minutes." },
  kiFehlt: {
    de: "Das KI-Gesicht erscheint, sobald der Bildserver läuft: server/app.py auf einem Rechner mit Grafikkarte starten.",
    en: "The AI face appears once the image server is running: start server/app.py on a computer with a graphics card.",
  },
  kiDefekt: {
    de: "Das Bildmodell ließ sich nicht laden. Den Grund zeigt das Fenster, in dem server/app.py läuft.",
    en: "The image model could not be loaded. The window running server/app.py shows why.",
  },
  kiFehler: { de: "Bild fehlgeschlagen, neuer Versuch bei der nächsten Änderung", en: "Image failed, retrying on the next change" },
  anleitung1: {
    de: "Ziehe an den Reglern links und rechts, bis das Gesicht deiner Vorstellung entspricht. Der runde Knopf neben jedem Regler setzt ihn zurück, das Fragezeichen erklärt die Gruppe.",
    en: "Move the sliders on the left and right until the face matches what you have in mind. The round button next to each slider resets it, the question mark explains the group.",
  },
  anleitung2: {
    de: "Ziehe im Bild, um den Kopf zu drehen, und zoome mit dem Mausrad. Ein Klick auf eine Stelle im Gesicht zeigt die passenden Regler. Die Gruppen lassen sich an ihrem Titel verschieben.",
    en: "Drag in the picture to rotate the head and scroll to zoom. Click a spot on the face to find its sliders. Groups can be moved by their title.",
  },
  anleitung3: {
    de: "In der Mitte liegt das KI-Gesicht genau auf dem 3D-Modell. Während du etwas änderst, siehst du das 3D-Modell, danach das neue KI-Gesicht. Unten schaltest du zwischen beiden um.",
    en: "The AI face sits exactly on top of the 3D model. While you change something you see the 3D model, then the new AI face. Switch between them at the bottom.",
  },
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
