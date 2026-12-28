/** Das 3D-Gesicht: Laden, Verformen, Bemalen, Kamera und Ausgabe von Bildern. */

import {
  BufferAttribute,
  CanvasTexture, Color, MeshBasicMaterial, DirectionalLight, DoubleSide, FrontSide, LinearSRGBColorSpace, Mesh, NoColorSpace, PerspectiveCamera,
  DataTexture, DataUtils, DepthTexture, HalfFloatType, LinearFilter, Matrix4, RGBAFormat, Texture, NearestFilter, Raycaster, Scene, WebGLRenderTarget, ShaderMaterial, UniformsLib, UniformsUtils, Vector2, Vector3, WebGLRenderer, PCFShadowMap,
  SRGBColorSpace, Group, MeshStandardMaterial, PlaneGeometry, CustomBlending, OneFactor, ZeroFactor,
} from "three";
import { Bart, bartVon, waechst } from "./bart";
import { HAARFORM, KOERPER, TEILE, TEXTUREN, ebenen, gewichte, iris, istHaar, fuerKanten, hautflecken, makeup, ohneMakeup, type Ebene, type Teil } from "./gesicht";
import { afroweite, PUNKTE, Frisur, frisurVon } from "./frisur";
import { baueNetze, merkeForm, type Netze } from "./modelle";
import { REGLER, type Blick, type Gruppe, type Werte } from "./regler";
import { FRAGMENT, KULISSE_FRAGMENT, KULISSE_VERTEX, MASKE_FRAGMENT, MASKE_VERTEX, TIEFE_FRAGMENT, TIEFE_VERTEX, VERTEX } from "./shader";

export type Licht = "rechts" | "links" | "mitte";
/** Ausschnitt beider Porträts. Weiter weg kommen Nase und Augen im KI-Bild zu schwach an. */
export const FRONTAL: Blick = { drehung: 0, neigung: 0, bildwinkel: 7.4, hoehe: -8 };
/**
 * So weit lässt sich die Kamera zu jeder Seite drehen. Dahinter wirkt das projizierte KI-Gesicht verzerrt: Augen und
 * Wangen kommen aus einem Bild von vorn.
 */
export const GRENZE = { drehung: 45, neigung: 30 };
/** Dafür gibt es eigene KI-Bilder: links und rechts ganz gedreht. */
export const SEITEN: Blick[] = [-1, 1].map((x) => ({ ...FRONTAL, drehung: x * GRENZE.drehung }));
/** Der Ausschnitt der Porträts eines Gesichts, von vorn oder von einer Seite. Für einen großen Afro geht er weiter auf. */
export function ausschnitt(w: Werte, blick: Blick = FRONTAL): Blick {
  const ab = afroweite(w);
  const halb = Math.tan((FRONTAL.bildwinkel * RAD) / 2) * (ABSTAND / GROESSE);
  const auf = Math.max(1, (0.5 + ab) / halb);
  if (!ab || (auf === 1 && ab < 0.03)) return blick;
  return {
    ...blick,
    bildwinkel: (2 * Math.atan((halb * auf * GROESSE) / ABSTAND)) / RAD,
    hoehe: Math.max(FRONTAL.hoehe, GROESSE * (0.79 + ab - (halb * auf) / FORMAT)),
  };
}
export const begrenze = (x: number, grenze: number) => Math.max(-grenze, Math.min(grenze, x));
/** Seitenverhältnis der Porträts, Breite zu Höhe. */
const FORMAT = 4 / 5;

/** Inneres Ende der linken Braue in der Textur. */
const BRAUENENDE = 0.46;

/** Breite der fertigen KI-Bilder, wie in server/bildmodell.py. */
const SCHARF = 1152;
const ABSTAND = 1000;
const GROESSE = 100;
const RAD = Math.PI / 180;
const begrenztAuf = (i: number, anzahl: number) => Math.max(0, Math.min(anzahl - 1, i));
const NAH = 10;
const FERN = 3000;
/** Größe der Karte, die das 3D-Modell in Farbton und Schatten an das KI-Porträt angleicht. */
const TON = { b: 64, h: 80 };
const FLAECHE: Record<Teil, [breite: number, hoehe: number]> = {
  face: [1000, 1000], lashes: [1000, 1000], eyes: [512, 512], shirt: [4096, 2048], hair: [1000, 1000], beard: [1000, 1000],
};

const HAARMATERIAL = { defines: { HAAR: "", SPIEGELUNG: "0.0", SCHAERFE: "1.0" } };
/** Materialwerte des alten FaceMaker, siehe shader.ts. */
const MATERIAL: Record<Teil, { defines: Record<string, string>; relief?: string }> = {
  face: { defines: { HAUT: "", RELIEF: "0.5" } },
  eyes: { defines: { SPIEGELUNG: "0.0068", SCHAERFE: "1900.0", RELIEF: "0.05", ABDUNKELN: "0.9" }, relief: "eye_grey" },
  lashes: { defines: { WIMPERN: "", SPIEGELUNG: "0.0044", SCHAERFE: "30.0" } },
  shirt: { defines: { STOFF: "", STEIGUNG: "1.5" }, relief: "shirt_relief" },
  hair: { defines: { ...HAARMATERIAL.defines, PUNKTE: String(PUNKTE) } },
  beard: { defines: { ...HAARMATERIAL.defines, BART: "" } },
};

function neueFlaeche(breite: number, hoehe: number): CanvasRenderingContext2D {
  const f = document.createElement("canvas");
  [f.width, f.height] = [breite, hoehe];
  return f.getContext("2d")!;
}

/**
 * Verwischt ein kleines Bild, nur aus den Punkten mit Gewicht. Wo keine in der Nähe sind, zählen weiter entfernte.
 * Mit Kommazahlen, denn auf einer Zeichenfläche bekämen fast durchsichtige Punkte falsche Farben.
 */
function verwische(bild: Uint8ClampedArray, gewicht: (punkt: number) => number, b: number, h: number): Float32Array {
  const quelle = new Float32Array(4 * b * h);
  for (let i = 0; i < b * h; i++) {
    const g = gewicht(i);
    for (let k = 0; k < 3; k++) quelle[4 * i + k] = bild[4 * i + k] * g;
    quelle[4 * i + 3] = g;
  }
  const summe = new Float32Array(quelle.length).fill(1e-6);
  for (const [radius, anteil] of [[1.5, 1], [4, 0.03], [10, 0.001]]) {
    const reicht = Math.ceil(3 * radius);
    const kern = Float32Array.from({ length: reicht + 1 }, (_, d) => Math.exp((-d * d) / (2 * radius * radius)));
    const norm = 2 * Math.PI * radius * radius;
    const zeilen = new Float32Array(quelle.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < b; x++) for (let q = Math.max(0, x - reicht); q <= Math.min(b - 1, x + reicht); q++) for (let k = 0; k < 4; k++) {
      zeilen[4 * (y * b + x) + k] += quelle[4 * (y * b + q) + k] * kern[Math.abs(x - q)];
    }
    for (let y = 0; y < h; y++) for (let q = Math.max(0, y - reicht); q <= Math.min(h - 1, y + reicht); q++) for (let i = 0; i < 4 * b; i++) {
      summe[4 * b * y + i] += (zeilen[4 * b * q + i] * kern[Math.abs(y - q)] * anteil) / norm;
    }
  }
  for (let i = 0; i < summe.length; i += 4) for (let k = 0; k < 3; k++) summe[i + k] /= summe[i + 3];
  return summe;
}

/**
 * Der Haaransatz der alten Texturen ist ein glatter Bogen. Hier wächst er über der Stirn unterschiedlich weit herab, in
 * jeder Haarfarbe gleich. Zu den Schläfen hin läuft das aus.
 */
function belebeAnsatz(bild: ImageBitmap): Promise<ImageBitmap> {
  const { width: b, height: h } = bild;
  const f = neueFlaeche(b, h);
  f.drawImage(bild, 0, 0);
  const [oben, unten] = [Math.round(0.1 * h), Math.round(0.42 * h)];
  f.clearRect(Math.round(0.3 * b), oben, Math.round(0.4 * b), unten - oben);
  for (let x = Math.round(0.3 * b); x < Math.round(0.7 * b); x++) {
    const u = (x + 0.5) / b - 0.5;
    const auslauf = Math.min(1, (0.2 - Math.abs(u)) / 0.07);
    const spitze = Math.exp(-(((u - 0.012) / 0.03) ** 2));
    const wellig = 0.5 + 0.22 * Math.sin(41 * u + 1.3) + 0.16 * Math.sin(97 * u + 0.4) + 0.12 * Math.sin(233 * u + 2.1);
    const tiefer = h * auslauf * (0.005 + 0.004 * spitze + 0.016 * wellig);
    const ansatz = h * (0.22 + 2.2 * u * u + 0.03); // knapp unter dem Bogen, dort ist das Bild schon leer
    f.drawImage(bild, x, oben, 1, ansatz - oben, x, oben, 1, ansatz + tiefer - oben);
    f.drawImage(bild, x, ansatz, 1, unten - ansatz, x, ansatz + tiefer, 1, unten - ansatz - tiefer);
  }
  return createImageBitmap(f.canvas);
}

/** Haar- und Barttracht als Schlüssel. Ändert sie sich, gelten die Haare im letzten KI-Porträt nicht mehr. */
const trachtVon = (w: Werte) => `${frisurVon(w)}|${bartVon(w)}`;

/** Um wie viel Grad schaut die Kamera an der des KI-Porträts vorbei? */
const schraeg = (b: Blick) => Math.hypot(b.drehung, b.neigung);

export class Gesichtsszene {
  readonly renderer: WebGLRenderer;
  private readonly szene = new Scene();
  private readonly kamera = new PerspectiveCamera(FRONTAL.bildwinkel, FORMAT, NAH, FERN);
  private readonly hilfskamera = new PerspectiveCamera(FRONTAL.bildwinkel, FORMAT, NAH, FERN);
  private readonly sonne = new DirectionalLight(0xffffff, 1);
  private readonly hauptlicht = { value: new Vector3(300, 150, 500) };
  private readonly punktlicht = { value: new Vector3(-300, 100, 50) };
  private readonly tiefe = new ShaderMaterial({ vertexShader: TIEFE_VERTEX, fragmentShader: TIEFE_FRAGMENT, side: DoubleSide });
  private readonly texturen = {} as Record<Teil, CanvasTexture<HTMLCanvasElement>>;
  private readonly flaechen = {} as Record<Teil, CanvasRenderingContext2D>;
  private readonly meshes = {} as Record<Teil, Mesh>;
  private readonly letzteEbenen: Partial<Record<Teil, string>> = {};
  private ist: Blick = { ...FRONTAL };
  private ziel: Blick = { ...FRONTAL };
  private werte: Werte | null = null;
  private readonly farbflaeche = Object.assign(document.createElement("canvas"), { width: 1000, height: 1000 })
    .getContext("2d")!;
  private readonly farbtextur = this.alsTextur(this.farbflaeche.canvas);
  private readonly nurFarbe = new MeshBasicMaterial({ map: this.farbtextur, transparent: true });
  private readonly nurVerdecken = new MeshBasicMaterial({ colorWrite: false, side: DoubleSide });
  private readonly nurWeiss = new MeshBasicMaterial({ color: 0xffffff, side: DoubleSide });
  private readonly nurSchwarz = new MeshBasicMaterial({ color: 0, side: DoubleSide });
  private readonly frisur: Frisur;
  private readonly bart: Bart;
  private readonly bartflaeche: CanvasRenderingContext2D;
  private bartbild = "";
  private bartpunkte = new Uint8ClampedArray();
  /** Wie viel Haar die Kopfhaut an einer Texturstelle trägt, von 0 bis 1. */
  private haardeckung: (u: number, v: number) => number = () => 0;
  /** Das KI-Porträt als Haut des 3D-Modells, siehe projiziere(). Listen: erst das neue, dann das vorige. */
  private readonly ki = {
    kiMatrix: { value: new Matrix4() },
    kiOrt: { value: new Vector3(0, 0, ABSTAND) },
    kiAnteil: { value: 0 },
    kiBlende: { value: 1 },
    kiSchraeg: { value: 0 },
    kiGeloest: { value: [0, 0] },
    tKi: { value: [null, null] as (Texture | null)[] },
    tKiTiefe: { value: [null, null] as (Texture | null)[] },
    tKiTon: { value: [null, null] as (Texture | null)[] },
    tHaarform: { value: null as Texture | null },
    kiSeiteMatrix: { value: [new Matrix4(), new Matrix4()] },
    kiSeiteOrt: { value: [new Vector3(0, 0, ABSTAND), new Vector3(0, 0, ABSTAND)] },
    tKiSeite: { value: [null, null] as (Texture | null)[] },
    tKiSeiteTiefe: { value: [null, null] as (Texture | null)[] },
    kiSeite: { value: [0, 0] },
    kiLinks: { value: false },
    kiKulisse: { value: [0, 0, 0] },
    kiTreue: { value: 0 },
  };
  /** Wie weit die Bilder der Seiten schon eingeblendet sind. */
  private readonly seiteDa = [0, 0];
  private readonly seiteGilt = [false, false];
  private readonly seitenTiefen: (WebGLRenderTarget | undefined)[] = [];
  /** Flache KI-Bilder vor dem Modell: vorn, links, rechts. */
  private readonly kulissen: Mesh<PlaneGeometry, ShaderMaterial>[] = [];
  /** Die Werte des KI-Bilds und wie sehr die Kulissen dazu noch passen: Bei neuen Werten müssen sie weg. */
  private kiStand = "";
  private kulisseDa = 0;
  /** Die Farben des 3D-Modells zum jeweiligen Porträt, je Teil. */
  private readonly kiFarben = Object.fromEntries(TEILE.map((t) => [t, { value: [null, null] }])) as
    Record<Teil, { value: (Texture | null)[] }>;
  /** Frisur und Bart im neuen und im vorigen Porträt. */
  private kiFrisur = ["", ""];
  private readonly kiEbenen: Partial<Record<Teil, string>> = {};
  /** Ob Haare weich auslaufen, siehe `weich` im Shader. */
  private readonly weich = { value: 1 };
  /** Ob Barthaare das KI-Bild auf Haut und Hintergrund prüfen, siehe `haarPruefen` im Shader. */
  private readonly bartPruefen = { value: 0 };
  /** Wie weit der Mund jetzt und im KI-Bild offen ist und wie stark die Nase gerümpft ist. */
  private readonly mund = { mundOffen: { value: 0 }, kiMund: { value: 0 }, ekel: { value: 0 } };
  private readonly nurHals = { value: false };
  private readonly masken = {} as Record<Teil, ShaderMaterial>;
  private kiZiel = 0;
  private readonly kiTiefen: WebGLRenderTarget[] = [];
  private angefordert = false;
  private letzteZeit = 0;

  private constructor(
    leinwand: HTMLCanvasElement,
    private readonly netze: Netze,
    private readonly bilder: Map<string, ImageBitmap>,
  ) {
    this.renderer = new WebGLRenderer({ canvas: leinwand, antialias: true, alpha: true });
    // Der Shader gibt fertige Bildschirmfarben aus, three.js soll nichts mehr umrechnen.
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

    const s = this.sonne;
    s.castShadow = true;
    s.shadow.mapSize.set(2048, 2048);
    s.shadow.camera.near = 200;
    s.shadow.camera.far = 1500;
    s.shadow.camera.left = s.shadow.camera.bottom = -350;
    s.shadow.camera.right = s.shadow.camera.top = 350;
    s.shadow.normalBias = 1.5;
    s.shadow.bias = -0.002;
    this.szene.add(s, s.target);

    const haarform = this.baueHaarform();
    this.ki.tHaarform.value = this.alsTextur(haarform);
    this.frisur = this.baueFrisur(haarform);
    const wuchs = this.bilder.get("bartform")!;
    this.bartflaeche = neueFlaeche(wuchs.width, wuchs.height);
    this.bart = new Bart(this.netze.face, this.netze.shirt, this.liesBartform(), this.haardeckung);
    for (const teil of TEILE) this.baueTeil(teil);
    // In der offenen Mundhöhle sind keine Farben der Haut, sonst bekämen die Zähne Lippenstift.
    this.nurFarbe.onBeforeCompile = (s) => {
      s.uniforms.mundOffen = this.mund.mundOffen;
      s.vertexShader = `attribute float mund;\nvarying float vMund;\n${s.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvMund = mund;")}`;
      s.fragmentShader = `uniform float mundOffen;\nvarying float vMund;\n${s.fragmentShader.replace("void main() {", "void main() {\nif (mundOffen > 0.06 && vMund > 0.35) discard;")}`;
    };
    this.baueKulissen();
    this.setzeLicht("rechts");
  }

  static async lade(leinwand: HTMLCanvasElement, fortschritt: (anteil: number) => void): Promise<Gesichtsszene> {
    let fertig = 0;
    const gesamt = TEXTUREN.length + 4;
    const hole = async (pfad: string) => {
      const antwort = await fetch(`assets/${pfad}`);
      if (!antwort.ok) throw new Error(`${pfad}: ${antwort.status}`);
      return antwort;
    };
    const zaehle = <T>(p: Promise<T>) => p.then((x) => (fortschritt(++fertig / gesamt), x));
    const [angaben, daten, mimik, mimikdaten, ...bilder] = await Promise.all([
      zaehle(hole("modelle.json").then((a) => a.json())),
      zaehle(hole("modelle.bin").then((a) => a.arrayBuffer())),
      zaehle(hole("mimik.json").then((a) => a.json())),
      zaehle(hole("mimik.bin").then((a) => a.arrayBuffer())),
      ...TEXTUREN.map((n) =>
        zaehle(hole(`texturen/${n}.webp`).then((a) => a.blob()).then((b) => createImageBitmap(b))
          .then((b) => (n.startsWith("hair_") ? belebeAnsatz(b) : b)))),
    ]);
    const nachName = new Map(TEXTUREN.map((n, i) => [n, bilder[i] as ImageBitmap]));
    return new Gesichtsszene(leinwand, baueNetze(angaben, daten as ArrayBuffer, mimik, mimikdaten as ArrayBuffer), nachName);
  }

  setzeWerte(werte: Werte): void {
    this.wendeAn(werte);
    this.zeichneBald();
  }

  private wendeAn(werte: Werte): void {
    this.werte = werte;
    const g = gewichte(werte);
    for (const teil of KOERPER) this.netze[teil].verforme(g);
    this.mund.mundOffen.value = g.get("mund_offen") ?? 0;
    this.mund.ekel.value = g.get("mimik_ekel") ?? 0;
    this.frisur.forme(werte, g);
    this.bart.forme(werte, g);
    this.meshes.hair.visible = werte.hairLength > 0;
    this.meshes.beard.visible = werte.beardLength > 0;
    this.bartPruefen.value = Math.max(0, Math.min(1, (werte.beardLength - 0.4) / 0.2));
    this.ki.kiGeloest.value = this.kiFrisur.map((f) => Number(f !== trachtVon(werte)));
    for (const teil of TEILE) this.bemale(teil, werte);
  }

  setzeLicht(licht: Licht): void {
    const x = licht === "rechts" ? 300 : licht === "links" ? -300 : 0;
    this.hauptlicht.value.x = x;
    this.punktlicht.value.x = -x;
    this.sonne.position.copy(this.hauptlicht.value);
    this.zeichneBald();
  }

  /** Kamera sanft auf einen neuen Blick führen. */
  blicke(ziel: Partial<Blick>): void {
    this.ziel = { ...this.ziel, ...ziel };
    this.ziel.drehung = begrenze(this.ziel.drehung, GRENZE.drehung);
    this.ziel.neigung = begrenze(this.ziel.neigung, GRENZE.neigung);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) this.ist = { ...this.ziel };
    this.zeichneBald();
  }

  get blick(): Blick {
    return this.ziel;
  }

  groesse(breite: number, hoehe: number): void {
    this.renderer.setSize(breite, hoehe, false);
    this.kamera.aspect = breite / hoehe;
    this.zeichneBald();
  }

  zeichneBald(): void {
    if (this.angefordert) return;
    this.angefordert = true;
    requestAnimationFrame((zeit) => {
      this.angefordert = false;
      const vergangen = Math.min(50, zeit - this.letzteZeit);
      this.letzteZeit = zeit;
      if (this.naehere(1 - Math.exp(-vergangen / 130))) this.zeichneBald();
      this.zeichne();
    });
  }

  zeichne(): void {
    this.stelleKamera(this.kamera, this.ist);
    this.stelleKi(this.ist, true);
    this.renderer.render(this.szene, this.kamera);
  }

  /** Wie viel an diesem Blick aus welchem KI-Bild kommt. `alles` heißt: samt Seiten und Kulissen, wie auf der Bühne. */
  private stelleKi(blick: Blick, alles: boolean): void {
    const { ki } = this;
    ki.kiSchraeg.value = schraeg(blick);
    const uebergang = (von: number, bis: number, x: number) => {
      const t = Math.max(0, Math.min(1, (x - von) / (bis - von)));
      return t * t * (3 - 2 * t);
    };
    SEITEN.forEach((_, i) => {
      ki.kiSeite.value[i] = alles ? this.seiteDa[i] * uebergang(2, 10, Math.abs(blick.drehung)) : 0;
    });
    ki.kiLinks.value = blick.drehung * SEITEN[0].drehung > 0;
    this.kulissen.forEach((kulisse, i) => {
      const winkel = Math.hypot(blick.drehung - (i ? SEITEN[i - 1].drehung : 0), blick.neigung);
      const da = alles ? ki.kiAnteil.value * this.kulisseDa * (i ? this.seiteDa[i - 1] : ki.kiBlende.value) : 0;
      const anteil = da * (1 - uebergang(1.5, 7, winkel));
      ki.kiKulisse.value[i] = anteil;
      kulisse.material.uniforms.anteil.value = anteil;
      kulisse.visible = anteil > 0;
    });
  }

  private baueKulissen(): void {
    // Die Ebenen stehen mitten im Kopf, genau so groß, wie die Kamera des Bilds sie sieht.
    const breite = 2 * ABSTAND * Math.tan((FRONTAL.bildwinkel * RAD) / 2);
    const form = new PlaneGeometry(breite, breite / FORMAT);
    const kamera = new PerspectiveCamera(FRONTAL.bildwinkel, FORMAT, NAH, FERN);
    for (const blick of [FRONTAL, ...SEITEN]) {
      const kulisse = new Mesh(form, new ShaderMaterial({
        vertexShader: KULISSE_VERTEX, fragmentShader: KULISSE_FRAGMENT, transparent: true, depthTest: false, depthWrite: false,
        uniforms: { tKi: { value: null }, anteil: { value: 0 } },
      }));
      this.stelleKamera(kamera, blick);
      kulisse.position.set(0, blick.hoehe, 0);
      kulisse.quaternion.copy(kamera.quaternion);
      kulisse.renderOrder = 10;
      kulisse.visible = false;
      this.kulissen.push(kulisse);
      this.szene.add(kulisse);
    }
  }

  /** Bringt das flache Bild auf den Ausschnitt seines Porträts. */
  private stelleKulisse(i: number, form: Werte, blick: Blick): Blick {
    const b = ausschnitt(form, blick);
    this.kulissen[i].scale.setScalar(Math.tan((b.bildwinkel * RAD) / 2) / Math.tan((FRONTAL.bildwinkel * RAD) / 2));
    this.kulissen[i].position.y = b.hoehe;
    this.stelleKamera(this.hilfskamera, b);
    this.kulissen[i].quaternion.copy(this.hilfskamera.quaternion);
    return b;
  }

  /** Das 3D-Modell mit dem projizierten KI-Porträt zeigen statt mit seinen eigenen Farben. */
  zeigeProjektion(ja: boolean): void {
    if (this.kiZiel === Number(ja)) return;
    this.kiZiel = Number(ja);
    this.zeichneBald();
  }

  /**
   * Wirft ein freigestelltes KI-Porträt von vorn auf das 3D-Modell und blendet es über das vorige. Dort haftet es: Beim
   * Drehen und bei neuen Reglerwerten geht es mit, bis das nächste kommt. `form` sind die Werte, zu denen es gehört.
   * Was im Porträt nicht zu sehen war, behält die Farben des 3D-Modells, im Ton angeglichen.
   */
  projiziere(portraet: HTMLCanvasElement, form: Werte): void {
    const { width: b, height: h } = portraet;
    const { ki } = this;
    const neu = (liste: (Texture | null)[], textur: Texture) => {
      if (liste[1] !== liste[0]) liste[1]?.dispose();
      liste[1] = liste[0] ?? textur;
      liste[0] = textur;
      this.renderer.initTexture(textur); // sofort hochladen, die Fläche wird später neu bemalt
    };
    this.mitWerten(form, () => {
      this.renderer.setClearColor(0, 0);
      this.rendere(b, h, this.stelleKulisse(0, form, FRONTAL), (kamera) => {
        const modell = neueFlaeche(TON.b, TON.h);
        modell.drawImage(this.renderer.domElement, 0, 0, TON.b, TON.h);
        neu(ki.tKiTon.value, this.tonabstand(portraet, modell.canvas, kamera));
        ki.kiMatrix.value.multiplyMatrices(kamera.projectionMatrix, kamera.matrixWorldInverse);
        ki.kiOrt.value.copy(kamera.position);
        this.merkeTiefe(kamera, b, h);
      });
      for (const teil of TEILE) {
        merkeForm(this.meshes[teil].geometry);
        const farben = this.kiFarben[teil].value;
        if (farben[0] && this.kiEbenen[teil] === this.letzteEbenen[teil]) {
          if (farben[1] !== farben[0]) farben[1]?.dispose();
          farben[1] = farben[0];
          continue;
        }
        this.kiEbenen[teil] = this.letzteEbenen[teil];
        const { canvas } = this.flaechen[teil];
        const kopie = neueFlaeche(canvas.width, canvas.height);
        kopie.drawImage(canvas, 0, 0);
        neu(farben, this.alsTextur(kopie.canvas));
      }
    });
    this.seiteDa.fill(0);
    this.seiteGilt.fill(false); // die Seiten gehörten zum vorigen Bild
    this.kiStand = JSON.stringify(form);
    this.mund.kiMund.value = gewichte(form).get("mund_offen") ?? 0;
    this.kiFrisur = [trachtVon(form), this.kiFrisur[0] || trachtVon(form)];
    ki.kiGeloest.value = this.kiFrisur.map((f) => Number(f !== trachtVon(this.werte ?? form)));
    neu(ki.tKi.value, this.alsTextur(portraet));
    this.kulissen[0].material.uniforms.tKi.value = ki.tKi.value[0];
    ki.kiBlende.value = 0;
    this.zeichneBald();
  }

  /** Dasselbe für eine Seite. Sie gehört zum zuletzt projizierten Porträt und hat dieselben Werte. */
  projiziereSeite(i: number, portraet: HTMLCanvasElement, form: Werte): void {
    const { width: b, height: h } = portraet;
    const { ki } = this;
    this.mitWerten(form, () => {
      this.rendere(b, h, this.stelleKulisse(i + 1, form, SEITEN[i]), (kamera) => {
        ki.kiSeiteMatrix.value[i].multiplyMatrices(kamera.projectionMatrix, kamera.matrixWorldInverse);
        ki.kiSeiteOrt.value[i].copy(kamera.position);
        const ziel = this.seitenTiefen[i] = this.tiefenbild(kamera, b, h, this.seitenTiefen[i]);
        ki.tKiSeiteTiefe.value[i] = ziel.depthTexture;
      });
    });
    const textur = this.alsTextur(portraet);
    this.renderer.initTexture(textur);
    ki.tKiSeite.value[i]?.dispose();
    ki.tKiSeite.value[i] = this.kulissen[i + 1].material.uniforms.tKi.value = textur;
    this.seiteDa[i] = 0;
    this.seiteGilt[i] = true;
    this.zeichneBald();
  }

  /** Was die Kamera des KI-Porträts als Vorderstes sieht. Alles dahinter war verdeckt. */
  private merkeTiefe(kamera: PerspectiveCamera, b: number, h: number): void {
    const ziel = this.tiefenbild(kamera, b, h, this.kiTiefen.length === 2 ? this.kiTiefen.pop() : undefined); // die vorvorige wird frei
    this.kiTiefen.unshift(ziel);
    this.ki.tKiTiefe.value = [ziel, this.kiTiefen[1] ?? ziel].map((t) => t.depthTexture);
  }

  private tiefenbild(kamera: PerspectiveCamera, b: number, h: number, ziel?: WebGLRenderTarget): WebGLRenderTarget {
    const r = this.renderer;
    if (ziel?.width !== b || ziel.height !== h) {
      ziel?.dispose();
      const tiefe = new DepthTexture(b, h);
      tiefe.minFilter = tiefe.magFilter = NearestFilter;
      ziel = new WebGLRenderTarget(b, h, { depthTexture: tiefe });
    }
    this.szene.overrideMaterial = this.nurVerdecken;
    this.meshes.lashes.visible = false;
    r.setRenderTarget(ziel);
    r.clear();
    r.render(this.szene, kamera);
    r.setRenderTarget(null);
    this.meshes.lashes.visible = true;
    this.szene.overrideMaterial = null;
    return ziel;
  }

  /** Wo im Porträt Haare, Haut und Stoff sind, klein und in den Farben Rot, Grün und Blau. */
  private maske(kamera: PerspectiveCamera, nurHals: boolean): Uint8ClampedArray {
    this.nurHals.value = nurHals;
    const alte = TEILE.map((t) => this.meshes[t].material);
    for (const t of TEILE) this.meshes[t].material = this.masken[t];
    this.meshes.lashes.visible = false;
    this.renderer.render(this.szene, kamera);
    this.meshes.lashes.visible = true;
    TEILE.forEach((t, i) => { this.meshes[t].material = alte[i]; });
    const f = neueFlaeche(TON.b, TON.h);
    f.drawImage(this.renderer.domElement, 0, 0, TON.b, TON.h);
    return f.getImageData(0, 0, TON.b, TON.h).data;
  }

  /** Leicht verwischtes Verhältnis der Farben von KI-Porträt und 3D-Modell, je Feld übereinander. Siehe kiTon im Shader. */
  private tonabstand(portraet: HTMLCanvasElement, modell: HTMLCanvasElement, kamera: PerspectiveCamera): DataTexture {
    const { b, h } = TON;
    const punkte = (bild: HTMLCanvasElement) => {
      const f = neueFlaeche(b, h);
      f.imageSmoothingQuality = "high";
      f.drawImage(portraet, 0, 0, b, h);
      f.globalCompositeOperation = "source-in"; // beide genau im selben Umriss vergleichen
      f.drawImage(bild, 0, 0, b, h);
      return f.getImageData(0, 0, b, h).data;
    };
    const [ki, eigen] = [punkte(portraet), punkte(modell)];
    const [teile, hals] = [this.maske(kamera, false), this.maske(kamera, true)];
    const ziel = new Uint16Array(4 * b * h * 4);
    const felder: [Uint8ClampedArray, number][] = [[teile, 1], [teile, 0], [teile, 2], [hals, 1]];
    felder.forEach(([maske, kanal], feld) => {
      const anteil = (i: number) => (ki[4 * i + 3] * maske[4 * i + kanal]) / 255 ** 2;
      // Zwischen losen Haaren liegt Hintergrund und auf dem Stoff liegen Haare. Ihre Farbe kommt aus den reinen Stellen.
      const gewicht = feld === 1 || feld === 2 ? (i: number) => anteil(i) ** 3 : anteil;
      const [a, c] = [verwische(ki, gewicht, b, h), verwische(eigen, gewicht, b, h)];
      for (let y = 0; y < h; y++) for (let i = 0; i < 4 * b; i++) {
        const von = 4 * b * y + i;
        ziel[4 * b * (feld * h + h - 1 - y) + i] = DataUtils.toHalfFloat(i % 4 < 3 ? (a[von] + 6) / (c[von] + 6) : a[von]); // Texturen zählen von unten
      }
    });
    const textur = new DataTexture(ziel, b, 4 * h, RGBAFormat, HalfFloatType);
    textur.minFilter = textur.magFilter = LinearFilter;
    textur.needsUpdate = true;
    return textur;
  }

  /** Porträt und Tiefenkarte in fester Breite, als Vorlage für das Bildmodell oder zum Speichern. */
  aufnahme(breite: number, blick: Blick, hintergrund: number | null, mitTiefe: boolean, mitKi = false, art = "image/png") {
    const r = this.renderer;
    let bild = "";
    let tiefe = "";
    r.setClearColor(new Color().setHex(hintergrund ?? 0, LinearSRGBColorSpace), hintergrund === null ? 0 : 1);
    this.rendere(breite, breite / FORMAT, blick, (kamera) => {
      bild = r.domElement.toDataURL(art, 0.95);
      if (!mitTiefe) return;
      r.setClearColor(0, 1);
      this.szene.overrideMaterial = this.tiefe;
      r.render(this.szene, kamera);
      this.szene.overrideMaterial = null;
      tiefe = r.domElement.toDataURL("image/png");
    }, mitKi);
    this.zeichne();
    return { bild, tiefe };
  }

  /** Vorlage für das Bildmodell: ungeschminkt, denn das Make-up kommt erst danach darüber. */
  vorlage(breite: number, werte: Werte, blick: Blick, hintergrund: number) {
    const linien = this.linien(werte, () => this.aufnahme(breite, blick, hintergrund, false).bild);
    return this.mitWerten(ohneMakeup(werte), () => ({
      linien,
      flecken: this.fleckenbild(breite, werte, blick),
      haare: this.haarmaske(breite, blick),
      stoff: this.stoffmaske(breite, blick),
      ...this.aufnahme(breite, blick, hintergrund, true),
    }));
  }

  /** Das Bild für die Kanten, falls dafür etwas wegbleiben muss. */
  private linien(werte: Werte, aufnahme: () => string): string | undefined {
    const glatt = fuerKanten(werte);
    return JSON.stringify(glatt) === JSON.stringify(werte) ? undefined : this.mitWerten(ohneMakeup(glatt), aufnahme);
  }

  /** Wo das Porträt von vorn auch in diesem Blick gut aufliegt, weiß auf schwarz. */
  private treue(breite: number, blick: Blick): string {
    this.ki.kiTreue.value = 1;
    try {
      return this.aufnahme(breite, blick, 0, false, true).bild;
    } finally {
      this.ki.kiTreue.value = 0;
    }
  }

  private fleckenbild(breite: number, werte: Werte, blick: Blick): string | undefined {
    const flecken = hautflecken(werte).filter((e) => e.deckkraft > 0.001);
    if (!flecken.length) return undefined;
    let bild = "";
    this.renderer.setClearColor(0xffffff, 1);
    this.nurTeil("face", (f, kante) => {
      f.fillStyle = "#fff";
      f.fillRect(0, 0, kante, kante);
      this.male(f, flecken, kante);
    }, breite, breite / FORMAT, blick, () => { bild = this.renderer.domElement.toDataURL("image/png"); }, this.nurWeiss, this.nurWeiss);
    return bild;
  }

  /** Vorlage für eine Seite: der gedrehte Kopf mit dem ungeschminkten KI-Gesicht von vorn darauf. */
  vorlageSeite(breite: number, form: Werte, seite: number, hintergrund: number) {
    const blick = ausschnitt(form, SEITEN[seite]);
    const da = this.seiteDa.splice(0, 2, 0, 0);
    this.ki.kiBlende.value = 1; // in einem verdeckten Fenster steht die Überblendung still
    try {
      const linien = this.linien(form, () => this.aufnahme(breite, blick, hintergrund, false, true).bild);
      // Ohne `flecken`, denn sie liegen schon mit dem Gesicht von vorn auf dem Kopf.
      return this.mitWerten(ohneMakeup(form), () => ({
        linien,
        haare: this.haarmaske(breite, blick),
        stoff: this.stoffmaske(breite, blick),
        tiefe: this.ohneWimpern(() => this.aufnahme(breite, blick, hintergrund, true, true).tiefe),
        // So groß wie das fertige Bild, sonst würde das aufliegende Gesicht unschärfer. Als PNG wäre das zu viel zum Senden.
        bild: this.aufnahme(SCHARF, blick, hintergrund, false, true, "image/jpeg").bild,
        treue: this.treue(breite, blick),
      }));
    } finally {
      this.seiteDa.splice(0, 2, ...da);
      this.zeichneBald();
    }
  }

  /** In der Tiefenkarte sind Wimpern eine dichte Fläche. Am Rand des gedrehten Gesichts bliebe sie als grauer Fleck stehen. */
  private ohneWimpern<T>(aufnahme: () => T): T {
    this.meshes.lashes.visible = false;
    try {
      return aufnahme();
    } finally {
      this.meshes.lashes.visible = true;
    }
  }

  /** Wo Haare sind, weiß auf schwarz. Weiche Ränder bleiben weich. */
  private haarmaske(breite: number, blick: Blick): string {
    let maske = "";
    this.renderer.setClearColor(0, 1);
    this.nurTeil("face", (f, kante) => {
      this.male(f, HAARFORM, kante);
      f.globalAlpha = 1;
      f.globalCompositeOperation = "source-in";
      f.fillStyle = "#fff";
      f.fillRect(0, 0, kante, kante);
      f.globalCompositeOperation = "destination-over";
      f.fillStyle = "#000";
      f.fillRect(0, 0, kante, kante);
    }, breite, breite / FORMAT, blick, () => { maske = this.renderer.domElement.toDataURL("image/png"); }, this.nurWeiss);
    return maske;
  }

  /** Wo der Pullover zu sehen ist, weiß auf schwarz. */
  private stoffmaske(breite: number, blick: Blick): string {
    let maske = "";
    this.renderer.setClearColor(0, 1);
    this.nurTeil("shirt", (f, kante) => {
      f.fillStyle = "#fff";
      f.fillRect(0, 0, kante, kante);
    }, breite, breite / FORMAT, blick, () => { maske = this.renderer.domElement.toDataURL("image/png"); }, this.nurSchwarz, this.nurSchwarz);
    return maske;
  }

  /** Rendert einen Teil flach in selbst gemalten Farben. Die übrigen sind unsichtbar, verdecken aber, was hinter ihnen liegt. */
  private nurTeil(
    teil: Teil, bemale: (f: CanvasRenderingContext2D, kante: number) => void,
    breite: number, hoehe: number, blick: Blick, danach: () => void, haar = this.nurVerdecken, rest = this.nurVerdecken,
  ): void {
    const f = this.farbflaeche;
    f.globalAlpha = 1;
    f.globalCompositeOperation = "source-over";
    f.clearRect(0, 0, f.canvas.width, f.canvas.height);
    bemale(f, f.canvas.width);
    this.farbtextur.needsUpdate = true;
    const alte = TEILE.map((t) => this.meshes[t].material);
    for (const t of TEILE) this.meshes[t].material = t === teil ? this.nurFarbe : istHaar(t) ? haar : rest;
    this.meshes.lashes.visible = false;
    this.rendere(breite, hoehe, blick, danach);
    this.meshes.lashes.visible = true;
    TEILE.forEach((t, i) => { this.meshes[t].material = alte[i]; });
  }

  /**
   * Legt Augenfarbe und Make-up auf ein fertiges KI-Bild. Das Bildmodell schwächt beides stark ab. Weil die
   * Tiefenkarte das Gesicht an seinem Platz hält, lassen sich die Farbebenen des 3D-Modells passgenau auflegen.
   * `form` und `blick` müssen die des KI-Bildes sein, `farben` sind die aktuellen Reglerwerte.
   */
  faerbe(ziel: CanvasRenderingContext2D, form: Werte, farben: Werte, blick: Blick): void {
    const { width, height } = ziel.canvas;
    // Am weichen Umriss schiene der weiße Grund der Schminke durch. Deshalb wird das Bild so lange deckend.
    const vorher = neueFlaeche(width, height).canvas;
    vorher.getContext("2d")!.drawImage(ziel.canvas, 0, 0);
    for (let i = 0; i < 8; i++) ziel.drawImage(vorher, 0, 0);
    this.mitWerten({ ...form, eyeColor: farben.eyeColor }, () => {
      const auflegen = (teil: Teil, ebenen: Ebene[], grund: string | null, mischung: GlobalCompositeOperation, a: number) => {
        this.nurTeil(teil, (f, kante) => {
          if (grund) {
            f.fillStyle = grund;
            f.fillRect(0, 0, kante, kante);
          }
          this.male(f, ebenen, kante);
        }, width, height, blick, () => {
          ziel.save();
          ziel.globalCompositeOperation = mischung;
          ziel.globalAlpha = a;
          ziel.filter = `blur(${width / 640}px)`;
          ziel.drawImage(this.renderer.domElement, 0, 0);
          ziel.restore();
        });
      };
      auflegen("eyes", iris(farben), null, "color", 0.75);
      const schminke = makeup(farben).filter((e) => e.deckkraft > 0.001);
      if (schminke.length) auflegen("face", schminke, "#fff", "multiply", 1);
    });
    ziel.save();
    ziel.globalCompositeOperation = "destination-in";
    ziel.drawImage(vorher, 0, 0);
    ziel.restore();
    this.zeichne();
  }

  /**
   * Zieht dem KI-Bild den Pullover des 3D-Modells an, in der vollen Größe des Bilds. Der vom Server ist kleiner gerendert und
   * deshalb unscharf, und auf den Seiten malt ihn das Bildmodell jedes Mal anders.
   */
  zieheAn(ziel: CanvasRenderingContext2D, form: Werte, blick: Blick): void {
    const { width: b, height: h } = ziel.canvas;
    // Doppelt so groß gerendert, dann werden die feinen Maschen beim Verkleinern weich wie auf einem Foto.
    const [pullover, schatten, rest] = [neueFlaeche(2 * b, 2 * h), neueFlaeche(b, h), neueFlaeche(b, h)];
    const weich = (weite: number) => `blur(${(weite * b) / 1152}px)`;
    const umriss = (teil: Teil, ziel: CanvasRenderingContext2D, fach: number) => {
      this.renderer.setClearColor(0, 0);
      this.nurTeil(teil, (f, kante) => {
        f.fillStyle = "#000";
        f.fillRect(0, 0, kante, kante);
      }, fach * b, fach * h, blick, () => ziel.drawImage(this.renderer.domElement, 0, 0));
    };
    this.mitWerten(form, () => {
      umriss("shirt", pullover, 2);
      // Der Kragen steht etwas ab und wirft einen weichen Schatten auf den Hals, aber nicht auf Haare davor.
      for (const [weite, staerke] of [[3, 0.3], [14, 0.25]]) {
        schatten.filter = weich(weite);
        schatten.globalAlpha = staerke;
        schatten.drawImage(pullover.canvas, 0, 0, b, h);
      }
      schatten.filter = "none";
      schatten.globalAlpha = 1;
      schatten.globalCompositeOperation = "destination-in";
      umriss("face", schatten, 1);
      // Neben der Schulter lässt das Bildmodell manchmal einen Saum seines eigenen Pullovers stehen. Offenes Haar liegt dort zu nah.
      if (form.hairLength < 0.5) {
        rest.filter = weich(9);
        for (let i = 0; i < 8; i++) rest.drawImage(pullover.canvas, 0, 0, b, h); // so oft, bis der weiche Rand deckt
        rest.globalCompositeOperation = "destination-out";
        rest.filter = weich(1);
        this.renderer.setClearColor(0, 0);
        this.rendere(b, h, blick, () => { for (let i = 0; i < 4; i++) rest.drawImage(this.renderer.domElement, 0, 0); });
      }
      pullover.globalCompositeOperation = "source-in";
      this.renderer.setClearColor(0, 0);
      this.rendere(2 * b, 2 * h, blick, () => pullover.drawImage(this.renderer.domElement, 0, 0));
    });
    ziel.save();
    ziel.imageSmoothingQuality = "high";
    ziel.globalCompositeOperation = "destination-out";
    ziel.drawImage(rest.canvas, 0, 0);
    ziel.globalCompositeOperation = "source-atop";
    ziel.drawImage(schatten.canvas, 0, 0);
    ziel.drawImage(pullover.canvas, 0, 0, b, h);
    ziel.restore();
  }

  /** Lässt ein freigestelltes KI-Porträt zu den Rändern hin ausblenden. Dort geht der Pullover in den des 3D-Modells über. */
  blendeRandAus(ziel: CanvasRenderingContext2D, form: Werte): void {
    const { width: b, height: h } = ziel.canvas;
    ziel.save();
    ziel.globalCompositeOperation = "destination-in";
    const blende = (x: number, y: number, stufen: [number, string][]) => {
      const verlauf = ziel.createLinearGradient(0, 0, x, y);
      for (const [ort, farbe] of stufen) verlauf.addColorStop(ort, farbe);
      ziel.fillStyle = verlauf;
      ziel.fillRect(0, 0, b, h);
    };
    blende(b, 0, [[0, "#0000"], [0.05, "#000"], [0.95, "#000"], [1, "#0000"]]);
    // Haar mit viel Volumen reicht oben über das Porträt hinaus und geht dort in das des 3D-Modells über.
    if (form.hairLength > 0) blende(0, h, [[0, "#0000"], [0.05, "#000"]]);
    blende(0, h, [[0.93, "#000"], [1, "#0000"]]);
    ziel.restore();
  }

  /** Führt etwas mit anderen Werten aus und stellt danach den sichtbaren Stand wieder her. */
  private mitWerten<T>(werte: Werte, tu: () => T): T {
    const vorher = this.werte;
    if (JSON.stringify(vorher) === JSON.stringify(werte)) return tu();
    this.wendeAn(werte);
    try {
      return tu();
    } finally {
      if (vorher) this.wendeAn(vorher);
    }
  }

  private rendere(
    breite: number, hoehe: number, blick: Blick, danach: (kamera: PerspectiveCamera) => void,
    mitKi = false,
  ): void {
    const r = this.renderer;
    const alteGroesse = r.getSize(new Vector2());
    const altesVerhaeltnis = r.getPixelRatio();
    const kamera = this.kamera.clone();
    kamera.aspect = breite / hoehe;
    this.stelleKamera(kamera, blick);
    const kiAnteil = this.ki.kiAnteil.value;
    this.ki.kiAnteil.value = Number(mitKi); // Vorlagen zeigen immer das reine 3D-Modell
    this.stelleKi(blick, mitKi);
    this.weich.value = 0;
    r.setPixelRatio(1);
    r.setSize(breite, hoehe, false);
    r.render(this.szene, kamera);
    danach(kamera);
    this.weich.value = 1;
    this.ki.kiAnteil.value = kiAnteil;
    r.setClearColor(0, 0);
    r.setPixelRatio(altesVerhaeltnis);
    r.setSize(alteGroesse.x, alteGroesse.y, false);
  }

  /** Welche Reglergruppe gehört zu der Stelle im Gesicht? Koordinaten von -1 bis 1. */
  gruppeBei(x: number, y: number): Gruppe | null {
    const strahl = new Raycaster();
    strahl.setFromCamera(new Vector2(x, y), this.kamera);
    const treffer = strahl.intersectObjects(TEILE.map((t) => this.meshes[t]).filter((m) => m.visible))[0];
    if (!treffer?.face) return null;
    if (treffer.object === this.meshes.eyes || treffer.object === this.meshes.lashes) return "eyes";
    if (treffer.object === this.meshes.hair) return "hair";
    if (treffer.object === this.meshes.beard) return "beard";
    if (treffer.object !== this.meshes.face) return "general";
    if (treffer.uv && this.haardeckung(treffer.uv.x, treffer.uv.y) > 0.5) return "hair";
    const gruppen = new Map<string, Gruppe>();
    for (const r of REGLER) {
      if (r.art === "zweiseitig") for (const n of [r.unten, r.oben]) gruppen.set(n, r.gruppe);
      else if (r.art === "formfolge") for (const n of r.formen) if (n) gruppen.set(n, r.gruppe);
    }
    const morph = this.netze.face.staerksterMorph(treffer.face.a, gruppen.keys());
    return (morph && gruppen.get(morph)) || "general";
  }

  /** Das aktuelle Gesicht als GLB-Datei mit Texturen, z. B. für Blender oder Unity. */
  async alsGlb(): Promise<ArrayBuffer> {
    const { GLTFExporter } = await import("three/addons/exporters/GLTFExporter.js");
    const gruppe = new Group();
    gruppe.name = "FaceMakerAI";
    for (const teil of TEILE) {
      if (!this.meshes[teil].visible) continue;
      const textur = new CanvasTexture(this.flaechen[teil].canvas);
      textur.colorSpace = SRGBColorSpace;
      const durchsichtig = teil === "lashes";
      const geometrie = this.meshes[teil].geometry.clone();
      for (const name of Object.keys(geometrie.attributes)) if (!["position", "normal", "uv"].includes(name)) geometrie.deleteAttribute(name);
      geometrie.normalizeNormals();
      const mesh = new Mesh(geometrie, new MeshStandardMaterial({
        map: textur, metalness: 0, roughness: teil === "eyes" ? 0.1 : teil === "shirt" ? 1 : 0.55,
        transparent: durchsichtig, side: durchsichtig || istHaar(teil) ? DoubleSide : FrontSide,
      }));
      mesh.name = teil;
      gruppe.add(mesh);
      if (teil === "face") {
        // Die Zähne bekommen ein eigenes Material, in der Textur der Haut ist kein Platz für sie.
        const index = geometrie.getIndex()!.array;
        const zaehne = geometrie.clone().setIndex(new BufferAttribute(index.slice(this.netze.face.zahnanfang), 1));
        geometrie.setIndex(new BufferAttribute(index.slice(0, this.netze.face.zahnanfang), 1));
        const weiss = new Mesh(zaehne, new MeshStandardMaterial({ color: 0xe8dfd0, metalness: 0, roughness: 0.3 }));
        weiss.name = "teeth";
        if (this.mund.mundOffen.value > 0) gruppe.add(weiss);
      }
    }
    return (await new GLTFExporter().parseAsync(gruppe, { binary: true })) as ArrayBuffer;
  }

  private baueTeil(teil: Teil): void {
    const flaeche = document.createElement("canvas");
    [flaeche.width, flaeche.height] = FLAECHE[teil];
    this.flaechen[teil] = flaeche.getContext("2d")!;
    this.texturen[teil] = this.alsTextur(flaeche);

    const m = MATERIAL[teil];
    let relief = this.texturen[teil];
    if (m.relief) {
      const bild = this.bilder.get(m.relief)!;
      const f = document.createElement("canvas");
      [f.width, f.height] = [bild.width, bild.height];
      f.getContext("2d")!.drawImage(bild, 0, 0);
      relief = this.alsTextur(f);
    }
    const durchsichtig = teil === "lashes";
    const material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      defines: { ...m.defines, KI_NAH: NAH.toFixed(1), KI_FERN: FERN.toFixed(1) },
      lights: true,
      transparent: durchsichtig,
      side: durchsichtig || istHaar(teil) ? DoubleSide : FrontSide,
      uniforms: UniformsUtils.clone(UniformsLib.lights),
      ...(istHaar(teil) && {
        // Halb gedeckte Haarspitzen mischt die Kantenglättung. Der Alphawert darf dabei nicht durch das Bild scheinen.
        alphaToCoverage: true, blending: CustomBlending,
        blendSrc: OneFactor, blendDst: ZeroFactor, blendSrcAlpha: OneFactor, blendDstAlpha: OneFactor,
      }),
    });
    material.uniforms.weich = this.weich;
    material.uniforms.tFarbe = { value: this.texturen[teil] };
    material.uniforms.tRelief = { value: relief };
    Object.assign(material.uniforms, this.ki, this.mund, { tKiFarbe: this.kiFarben[teil] });
    material.uniforms.haarPruefen = teil === "beard" || teil === "face" ? this.bartPruefen : { value: 1 };
    this.masken[teil] = new ShaderMaterial({
      vertexShader: MASKE_VERTEX, fragmentShader: MASKE_FRAGMENT, side: DoubleSide, defines: m.defines, uniforms: { tHaarform: this.ki.tHaarform, nurHals: this.nurHals },
    });
    material.uniforms.hauptlicht = this.hauptlicht;
    material.uniforms.punktlicht = this.punktlicht;

    const mesh = new Mesh(teil === "hair" ? this.frisur.geometrie : teil === "beard" ? this.bart.geometrie : this.netze[teil].geometrie, material);
    mesh.scale.setScalar(GROESSE);
    mesh.castShadow = !durchsichtig;
    mesh.receiveShadow = true;
    this.meshes[teil] = mesh;
    this.szene.add(mesh);
  }

  private baueHaarform(): HTMLCanvasElement {
    const bild = this.bilder.get(HAARFORM[0].bild)!;
    const f = neueFlaeche(bild.width, bild.height);
    this.male(f, HAARFORM);
    return f.canvas;
  }

  private baueFrisur(haarform: HTMLCanvasElement): Frisur {
    const { width: b, height: h } = haarform;
    const punkte = haarform.getContext("2d")!.getImageData(0, 0, b, h).data;
    const ort = (x: number, n: number) => Math.max(0, Math.min(n - 1, Math.floor(x * n)));
    this.haardeckung = (u, v) => punkte[4 * (ort(1 - v, h) * b + ort(u, b)) + 3] / 255;
    return new Frisur(this.netze.face, this.netze.shirt, this.haardeckung);
  }

  /** Wie dicht der Bart an einer Texturstelle wächst und ab welcher Bartform, beides von 0 bis 1. */
  private liesBartform(): (u: number, v: number) => [number, number] {
    const f = neueFlaeche(this.bartflaeche.canvas.width, this.bartflaeche.canvas.height);
    f.drawImage(this.bilder.get("bartform")!, 0, 0);
    const { data, width: b, height: h } = f.getImageData(0, 0, f.canvas.width, f.canvas.height);
    this.bartpunkte = data;
    return (u, v) => {
      const i = 4 * (begrenztAuf(Math.floor((1 - v) * h), h) * b + begrenztAuf(Math.floor(u * b), b));
      return [data[i] / 255, data[i + 1] / 255];
    };
  }
  /** Der Schatten der Bartwurzeln in einer Form und Farbe. */
  private maleBart(bart: { farbe: string; form: number }): HTMLCanvasElement {
    const f = this.bartflaeche;
    const { width: b, height: h } = f.canvas;
    const schluessel = JSON.stringify(bart);
    if (this.bartbild === schluessel) return f.canvas;
    this.bartbild = schluessel;
    const bild = f.createImageData(b, h);
    const p = this.bartpunkte;
    for (let i = 0; i < p.length; i += 4) bild.data[i + 3] = p[i] * waechst(bart.form, p[i + 1] / 255);
    f.putImageData(bild, 0, 0);
    f.globalCompositeOperation = "source-in";
    f.fillStyle = bart.farbe;
    f.fillRect(0, 0, b, h);
    return f.canvas;
  }

  private alsTextur(flaeche: HTMLCanvasElement): CanvasTexture<HTMLCanvasElement> {
    const t = new CanvasTexture(flaeche);
    t.colorSpace = NoColorSpace;
    t.anisotropy = 4;
    return t;
  }

  private bemale(teil: Teil, werte: Werte): void {
    const liste = ebenen(teil, werte);
    const schluessel = JSON.stringify(liste);
    if (this.letzteEbenen[teil] === schluessel) return;
    this.letzteEbenen[teil] = schluessel;
    const f = this.flaechen[teil];
    this.male(f, liste);
    this.texturen[teil].needsUpdate = true;
  }

  /** Zeichnet Texturebenen übereinander, auf Wunsch auf eine feste Größe gebracht. */
  private male(f: CanvasRenderingContext2D, liste: Ebene[], kante?: number): void {
    for (const e of liste) {
      const bild = e.bart ? this.maleBart(e.bart) : this.bilder.get(e.bild)!;
      f.globalAlpha = Math.min(1, e.deckkraft);
      f.globalCompositeOperation = e.mischung;
      const [b, h] = [kante ?? bild.width, kante ?? bild.height];
      if (e.dehnung) {
        // Jede Braue für sich, ihr inneres Ende bleibt stehen.
        const halb = bild.width / 2;
        for (const [links, fest] of [[0, BRAUENENDE], [0.5, 1 - BRAUENENDE]]) {
          f.drawImage(bild, links * bild.width, 0, halb, bild.height, (fest + (links - fest) * e.dehnung) * b, 0, (b / 2) * e.dehnung, h);
        }
      } else f.drawImage(bild, 0, 0, b, h);
    }
  }

  private stelleKamera(kamera: PerspectiveCamera, b: Blick): void {
    const d = b.drehung * RAD;
    const n = b.neigung * RAD;
    kamera.position.set(
      ABSTAND * Math.sin(d) * Math.cos(n), ABSTAND * Math.sin(n), ABSTAND * Math.cos(d) * Math.cos(n));
    // Der Bildwinkel gilt für die Breite des Porträts. Eine breitere Bühne zeigt links und rechts mehr.
    const halb = Math.tan((b.bildwinkel * RAD) / 2) / Math.min(kamera.aspect, FORMAT);
    kamera.fov = (2 * Math.atan(halb)) / RAD;
    kamera.lookAt(0, b.hoehe, 0);
    kamera.updateProjectionMatrix();
    kamera.updateMatrixWorld();
  }

  private naehere(anteil: number): boolean {
    let unterwegs = false;
    const ki = this.ki.kiAnteil;
    const blende = this.ki.kiBlende;
    if (blende.value < 1) {
      blende.value = Math.min(1, blende.value + anteil * 0.6);
      unterwegs = true;
    }
    const passt = Number(!!this.kiStand && this.kiStand === JSON.stringify(this.werte));
    if (this.kulisseDa !== passt) {
      // Verschwinden muss das flache Bild sofort, sonst bleibt es stehen, während sich das Modell darunter bewegt.
      this.kulisseDa = passt ? Math.min(1, this.kulisseDa + anteil * 0.6) : 0;
      unterwegs = true;
    }
    this.seiteDa.forEach((da, i) => {
      const gibt = this.seiteGilt[i];
      if (!gibt || da === 1) return;
      this.seiteDa[i] = Math.min(1, da + anteil * 0.6);
      unterwegs = true;
    });
    const fehlt = this.kiZiel - ki.value;
    if (Math.abs(fehlt) < 0.01) ki.value = this.kiZiel;
    else {
      ki.value += fehlt * anteil;
      unterwegs = true;
    }
    for (const k of ["drehung", "neigung", "bildwinkel", "hoehe"] as const) {
      const rest = this.ziel[k] - this.ist[k];
      if (Math.abs(rest) < 0.01) this.ist[k] = this.ziel[k];
      else {
        this.ist[k] += rest * anteil;
        unterwegs = true;
      }
    }
    return unterwegs;
  }
}
