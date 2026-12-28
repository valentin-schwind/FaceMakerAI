import "@fontsource-variable/figtree";
import { Bedienfeld } from "./bedienfeld";
import { ohneMakeup } from "./gesicht";
import { HILFE, reglerTitel } from "./hilfe";
import { KiGesicht, type Stand, type Status, type Zustand } from "./ki";
import { alsLink, ausLink, pruefeWerte, REGLER_NACH_NAME, standardwerte, zufallswerte, type Blick, type Gruppe, type Werte } from "./regler";
import { ausschnitt, begrenze, FRONTAL, Gesichtsszene, GRENZE, SEITEN, type Licht } from "./szene";
import { aktuelleSprache, istSchluessel, setzeSprache, text, type Schluessel } from "./texte";
import { Verlauf } from "./verlauf";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const HINTERGRUND = 0x383838;
/** Rechts am Regler Details steht das Gesicht vor einer hellen Wand wie im Fotostudio, bis zur Mitte vor dem dunklen Grau. */
const wandanteil = (w: Readonly<Werte>) => Math.max(0, 2 * w.skinDetails - 1);
const wandfarbe = (w: Readonly<Werte>) =>
  [149, 145, 139].reduce((farbe, hell) => 256 * farbe + Math.round(56 + (hell - 56) * wandanteil(w)), 0);

let werte: Werte = ausLink(location.hash.slice(1)) ?? standardwerte();
let seed = 42;
/** Welches Gesicht in der Mitte steht, solange nichts bewegt wird. */
let zeigtKi = true;
/** Blick, den die Person selbst eingestellt hat. Dorthin kehrt die Kamera nach jedem Regler zurück. */
let eigenerBlick: Blick = { ...FRONTAL };
let kameraFolgt = true;
let kiZustand: [Zustand, Status | null] | null = null;
/** Das zuletzt gelieferte KI-Bild, noch ohne Make-up, und die Reglerwerte dazu. */
let kiBild: { bild: ImageBitmap; stand: Stand } | null = null;
let meldungsuhr = 0;
let blickuhr = 0;

const leinwand = $<HTMLCanvasElement>("gesicht");
const verlauf = new Verlauf<Werte>(werte, (a, b) => alsLink(a) === alsLink(b));

function melde(k: Schluessel): void {
  const m = $("meldung");
  m.textContent = text(k);
  m.classList.add("sichtbar");
  clearTimeout(meldungsuhr);
  meldungsuhr = window.setTimeout(() => m.classList.remove("sichtbar"), 3500);
}

function speichere(inhalt: Blob | string, name: string): void {
  const a = document.createElement("a");
  a.href = typeof inhalt === "string" ? inhalt : URL.createObjectURL(inhalt);
  a.download = name;
  a.click();
  if (typeof inhalt !== "string") setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

function beschrifte(): void {
  document.documentElement.lang = aktuelleSprache();
  for (const e of document.querySelectorAll<HTMLElement>("[data-text]")) {
    if (istSchluessel(e.dataset.text)) e.textContent = text(e.dataset.text);
  }
  for (const e of document.querySelectorAll<HTMLElement>("[data-tipp]")) {
    if (istSchluessel(e.dataset.tipp)) {
      e.title = text(e.dataset.tipp);
      e.setAttribute("aria-label", e.title);
    }
  }
  leinwand.setAttribute("aria-label", text("ansicht"));
  leinwand.title = text("ansicht");
  const andere = aktuelleSprache() === "de" ? "en" : "de";
  $("sprache").textContent = andere === "en" ? "English" : "Deutsch";
  $("sprache").lang = andere;
  zeigeKiZustand();
}

function erklaere(titel: string, absaetze: (string | Node)[][]): void {
  $("kasten-titel").textContent = titel;
  $("kasten-text").replaceChildren(...absaetze.map((teile) => {
    const p = document.createElement("p");
    p.append(...teile);
    return p;
  }));
  $<HTMLDialogElement>("kasten").showModal();
}

function erklaereGruppe(gruppe: Gruppe): void {
  const s = aktuelleSprache();
  const { titel, einleitung, regler } = HILFE[gruppe];
  erklaere(titel[s], [
    ...(einleitung ? [[einleitung[s]]] : []),
    ...Object.entries(regler).map(([name, was]) => {
      const fett = document.createElement("b");
      fett.textContent = reglerTitel(name)[s];
      return [fett, ` ${was[s]}`];
    }),
  ]);
}

function zeigeKiZustand(): void {
  $("zeige-ki").setAttribute("aria-pressed", String(zeigtKi));
  $("zeige-modell").setAttribute("aria-pressed", String(!zeigtKi));
  if (!kiZustand) return;
  const [zustand] = kiZustand;
  const ohneModell = zustand === "getrennt" || zustand === "laedt" || zustand === "defekt";
  const meldung = {
    getrennt: "kiFehlt", laedt: "kiLaedt", defekt: "kiDefekt", fehler: "kiFehler", rechnet: "kiRechnet", aktuell: null,
  } as const;
  const k = meldung[zustand];
  $("ki-status").textContent = zeigtKi && k ? text(k) : "";
  $("buehne").dataset.ki = zustand;
  $<HTMLButtonElement>("person").disabled = ohneModell;
  $<HTMLButtonElement>("als-ki-bild").disabled = zustand !== "aktuell";
}

async function starte(): Promise<void> {
  if (navigator.language && !navigator.language.startsWith("de")) setzeSprache("en");
  try {
    const gemerkt = localStorage.getItem("sprache");
    if (gemerkt === "de" || gemerkt === "en") setzeSprache(gemerkt);
  } catch { /* ohne Speicher gilt die Sprache des Browsers */ }
  beschrifte();

  const balken = $("ladebalken");
  let szene: Gesichtsszene;
  try {
    szene = await Gesichtsszene.lade(leinwand, (anteil) => {
      balken.style.setProperty("--anteil", `${anteil * 100}%`);
      balken.setAttribute("aria-valuenow", String(Math.round(anteil * 100)));
    });
  } catch (fehler) {
    console.error(fehler);
    balken.classList.add("fehler");
    balken.querySelector("p")!.textContent = text("ladeFehler");
    return;
  }

  let kiNummer = 0;
  const kiSeiten: (ImageBitmap | undefined)[] = [];
  /** Das ganze KI-Porträt mit Hintergrund, zum Sichern. Auf dem 3D-Modell liegt eine freigestellte Kopie. */
  const kiFlaeche = document.createElement("canvas").getContext("2d")!;
  const schminke = (w: Werte) => ({
    eyeColor: w.eyeColor, eyeShadow: w.eyeShadow, lipStick: w.lipStick, rouge: w.rouge,
  });
  let geschminkt = "";
  /** Das KI-Bild mit den jetzigen Farben von Augen und Make-up. */
  const geschminktes = (bild: ImageBitmap, form: Werte, blick: Blick) => {
    const f = document.createElement("canvas").getContext("2d")!;
    [f.canvas.width, f.canvas.height] = [bild.width, bild.height];
    f.drawImage(bild, 0, 0);
    szene.zieheAn(f, form, blick);
    szene.faerbe(f, form, werte, blick);
    return f;
  };
  const zeichneSeite = (seite: number) => {
    const bild = kiSeiten[seite];
    if (!bild || !kiBild) return;
    const form = kiBild.stand.werte;
    const f = geschminktes(bild, form, ausschnitt(form, SEITEN[seite]));
    szene.blendeRandAus(f, form);
    szene.projiziereSeite(seite, f.canvas, { ...form, ...schminke(werte) });
  };
  const zeichneKi = () => {
    if (!kiBild) return;
    const { bild, stand } = kiBild;
    const f = geschminktes(bild, stand.werte, ausschnitt(stand.werte));
    const { canvas } = kiFlaeche;
    [canvas.width, canvas.height] = [bild.width, bild.height];
    kiFlaeche.fillStyle = `#${wandfarbe(stand.werte).toString(16)}`;
    kiFlaeche.fillRect(0, 0, bild.width, bild.height);
    kiFlaeche.drawImage(f.canvas, 0, 0);
    szene.blendeRandAus(f, stand.werte);
    szene.projiziere(f.canvas, { ...stand.werte, ...schminke(werte) });
    SEITEN.forEach((_, seite) => zeichneSeite(seite));
    szene.zeigeProjektion(zeigtKi);
    geschminkt = JSON.stringify(schminke(werte));
  };
  const vonVorn = (b: Readonly<Blick>) => Math.abs(b.drehung) < 0.6 && Math.abs(b.neigung) < 0.6;

  const ki = new KiGesicht({
    schluessel: () => `${alsLink(ohneMakeup(werte))} ${seed}`,
    vorlage: () => ({
      auftrag: { ...szene.vorlage(896, werte, ausschnitt(werte), HINTERGRUND), werte, seed },
      stand: { werte },
    }),
    zeige: async (blob, stand) => {
      const nummer = ++kiNummer;
      const bild = await createImageBitmap(blob);
      if (nummer !== kiNummer) return; // inzwischen kam ein neueres
      kiBild?.bild.close();
      kiBild = { bild, stand };
      for (const seite of kiSeiten.splice(0)) seite?.close();
      zeichneKi();
    },
    // Zuerst die Seite, zu der die Kamera schon schaut.
    seiten: () => (eigenerBlick.drehung < 0 ? [0, 1] : [1, 0]),
    vorlageSeite: (seite, stand) => ({
      ...szene.vorlageSeite(896, stand.werte as Werte, seite, HINTERGRUND), werte: stand.werte, seed, seite: true,
    }),
    zeigeSeite: async (seite, blob) => {
      const nummer = kiNummer;
      const bild = await createImageBitmap(blob);
      if (nummer !== kiNummer) return bild.close();
      kiSeiten[seite]?.close();
      kiSeiten[seite] = bild;
      zeichneSeite(seite);
    },
    melde: (zustand, status) => {
      kiZustand = [zustand, status];
      zeigeKiZustand();
    },
  });

  /** Ein großer Afro braucht mehr Platz. Wer selbst gezoomt hat, behält den eigenen Ausschnitt. */
  let rahmen: Blick = FRONTAL;
  const rahme = () => {
    const neu = ausschnitt(werte);
    if (neu.bildwinkel === rahmen.bildwinkel && neu.hoehe === rahmen.hoehe) return;
    const { bildwinkel, hoehe } = eigenerBlick;
    if (bildwinkel === rahmen.bildwinkel && hoehe === rahmen.hoehe) {
      eigenerBlick = { ...eigenerBlick, bildwinkel: neu.bildwinkel, hoehe: neu.hoehe };
      szene.blicke(eigenerBlick);
    }
    rahmen = neu;
  };

  const stelleDar = () => {
    szene.setzeWerte(werte);
    $("buehne").style.setProperty("--wand", String(wandanteil(werte)));
  };
  let geplant = false;
  const anwenden = () => {
    if (geplant) return;
    geplant = true;
    requestAnimationFrame(() => {
      geplant = false;
      stelleDar();
      rahme();
      ki.geaendert();
    });
  };

  const merke = () => {
    verlauf.merke(werte);
    // Beim Ziehen färbt die Szene das KI-Gesicht selbst um. Danach kommt die Schminke richtig ins Bild, auch zum Sichern.
    if (kiBild && geschminkt !== JSON.stringify(schminke(werte))) zeichneKi();
    $<HTMLButtonElement>("zurueck").disabled = !verlauf.kannZurueck;
    $<HTMLButtonElement>("vor").disabled = !verlauf.kannVor;
    try {
      const neu = alsLink(werte) === alsLink(standardwerte()) ? location.pathname + location.search : `#${alsLink(werte)}`;
      history.replaceState(null, "", neu);
    } catch { /* in manchen Rahmen gesperrt, dann bleibt die Adresse, wie sie ist */ }
  };

  const zurueckZumBlick = (nach: number) => {
    clearTimeout(blickuhr);
    blickuhr = window.setTimeout(() => szene.blicke(eigenerBlick), nach);
  };

  let zieht = false;
  const feld = new Bedienfeld($("felder"), $("gruppen"), {
    bewegt: (name, wert) => {
      werte = { ...werte, [name]: wert };
      anwenden();
    },
    fertig: () => {
      zieht = false;
      merke();
      zurueckZumBlick(900);
    },
    angefasst: (regler) => {
      zieht = true;
      clearTimeout(blickuhr);
      if (kameraFolgt) szene.blicke(regler.gruppe === "hair" ? ausschnitt(werte, regler.blick) : regler.blick);
    },
    // Wie im alten FaceMaker schaut die Kamera schon beim Darüberfahren hin. Beim KI-Gesicht erst beim Anfassen, das ist ruhiger.
    ueber: (regler) => {
      if (zieht || !kameraFolgt || (zeigtKi && kiZustand?.[1]?.bereit)) return;
      if (!regler) return zurueckZumBlick(600);
      clearTimeout(blickuhr);
      szene.blicke(regler.blick);
    },
    hilfe: erklaereGruppe,
  });

  const setze = (neu: Werte) => {
    werte = neu;
    feld.setze(werte);
    anwenden();
  };
  const uebernimm = (neu: Werte) => {
    setze(neu);
    merke();
  };

  // Werkzeuge
  $("zurueck").onclick = () => { setze(verlauf.zurueck()); merke(); };
  $("vor").onclick = () => { setze(verlauf.vor()); merke(); };
  $("zufall").onclick = () => uebernimm(zufallswerte());
  $("neu").onclick = () => uebernimm(standardwerte());
  $("sprache").onclick = () => {
    setzeSprache(aktuelleSprache() === "de" ? "en" : "de");
    try { localStorage.setItem("sprache", aktuelleSprache()); } catch { /* dann nur für diesen Besuch */ }
    beschrifte();
    feld.beschrifte();
  };
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const taste = e.key.toLowerCase();
    if (taste !== "z" && taste !== "y") return;
    e.preventDefault();
    $(taste === "y" || e.shiftKey ? "vor" : "zurueck").click();
  });

  $("ordnen").onclick = () => feld.ordne();
  $("hilfe").onclick = () => erklaere(text("hilfe"), [[text("anleitung1")], [text("anleitung2")], [text("anleitung3")]]);
  const zeige = (ki: boolean) => {
    zeigtKi = ki;
    zeigeKiZustand();
    szene.zeigeProjektion(ki && !!kiBild);
  };
  $("zeige-ki").onclick = () => zeige(true);
  $("zeige-modell").onclick = () => zeige(false);

  // Sichern und laden
  const menue = $("sichern-menue");
  menue.addEventListener("beforetoggle", (e) => {
    if ((e as ToggleEvent).newState !== "open") return;
    const r = $("sichern").getBoundingClientRect();
    menue.style.right = `${innerWidth - r.right}px`;
    menue.style.bottom = `${innerHeight - r.top + 6}px`;
  });
  menue.addEventListener("click", (e) => { if (e.target instanceof HTMLButtonElement) menue.hidePopover(); });
  $("als-bild").onclick = () => speichere(szene.aufnahme(2048, eigenerBlick, null, false).bild, "gesicht.png");
  $("als-ki-bild").onclick = () => speichere(vonVorn(eigenerBlick)
    ? kiFlaeche.canvas.toDataURL("image/png")
    : szene.aufnahme(1024, { ...eigenerBlick, bildwinkel: ausschnitt(werte).bildwinkel }, wandfarbe(werte), false, true).bild, "ki-gesicht.png");
  $("als-glb").onclick = async () =>
    speichere(new Blob([await szene.alsGlb()], { type: "model/gltf-binary" }), "gesicht.glb");
  $("als-werte").onclick = () =>
    speichere(new Blob([JSON.stringify(werte, null, 2)], { type: "application/json" }), "gesicht.json");
  $("als-link").onclick = async () => {
    const link = new URL(location.href);
    link.hash = alsLink(werte);
    try {
      await navigator.clipboard.writeText(link.href);
      melde("linkKopiert");
    } catch {
      history.replaceState(null, "", link);
      melde("linkManuell");
    }
  };
  const datei = $<HTMLInputElement>("datei");
  $("laden").onclick = () => datei.click();
  const lade = async (f: File | undefined) => {
    if (!f) return;
    try {
      const roh: unknown = JSON.parse(await f.text());
      if (typeof roh !== "object" || !roh || !Object.keys(roh).some((k) => REGLER_NACH_NAME.has(k))) throw new Error("leer");
      uebernimm(pruefeWerte(roh));
    } catch {
      melde("dateiFalsch");
    }
  };
  datei.onchange = async () => {
    await lade(datei.files?.[0]);
    datei.value = "";
  };
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => {
    e.preventDefault();
    void lade(e.dataTransfer?.files[0]);
  });
  window.addEventListener("hashchange", () => {
    const neu = ausLink(location.hash.slice(1));
    if (neu) uebernimm(neu);
  });

  // Ansicht
  let licht: Licht = "rechts";
  $("licht").onclick = () => {
    licht = licht === "rechts" ? "links" : licht === "links" ? "mitte" : "rechts";
    szene.setzeLicht(licht);
  };
  $("kamera").onclick = () => {
    kameraFolgt = !kameraFolgt;
    $("kamera").setAttribute("aria-pressed", String(kameraFolgt));
    if (!kameraFolgt) szene.blicke(eigenerBlick);
  };
  const stelleBlick = (b: Partial<Blick>) => {
    clearTimeout(blickuhr);
    eigenerBlick = { ...eigenerBlick, ...b };
    szene.blicke(eigenerBlick);
  };
  $("frontal").onclick = () => stelleBlick(ausschnitt(werte));
  $("person").onclick = () => {
    seed = Math.floor(Math.random() * 2 ** 31);
    ki.geaendert();
  };

  let griff: { x: number; y: number; blick: Blick; gezogen: boolean } | null = null;
  leinwand.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    leinwand.setPointerCapture(e.pointerId);
    griff = { x: e.clientX, y: e.clientY, blick: { ...eigenerBlick }, gezogen: false };
  });
  leinwand.addEventListener("pointermove", (e) => {
    if (!griff) return;
    const dx = e.clientX - griff.x;
    const dy = e.clientY - griff.y;
    if (!griff.gezogen && Math.hypot(dx, dy) < 5) return;
    griff.gezogen = true;
    stelleBlick({
      drehung: begrenze(griff.blick.drehung - dx * 0.35, GRENZE.drehung),
      neigung: begrenze(griff.blick.neigung + dy * 0.2, GRENZE.neigung),
    });
  });
  leinwand.addEventListener("pointerup", (e) => {
    if (griff && !griff.gezogen) {
      const r = leinwand.getBoundingClientRect();
      const gruppe = szene.gruppeBei(
        ((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
      if (gruppe) feld.springe(gruppe);
    }
    griff = null;
  });
  leinwand.addEventListener("pointercancel", () => { griff = null; });
  leinwand.addEventListener("wheel", (e) => {
    e.preventDefault();
    stelleBlick({ bildwinkel: Math.max(2.5, Math.min(14, eigenerBlick.bildwinkel * Math.exp(e.deltaY * 0.001))) });
  }, { passive: false });
  leinwand.addEventListener("keydown", (e) => {
    const schritt: Record<string, Partial<Blick>> = {
      ArrowLeft: { drehung: begrenze(eigenerBlick.drehung - 5, GRENZE.drehung) },
      ArrowRight: { drehung: begrenze(eigenerBlick.drehung + 5, GRENZE.drehung) },
      ArrowUp: { neigung: begrenze(eigenerBlick.neigung + 5, GRENZE.neigung) },
      ArrowDown: { neigung: begrenze(eigenerBlick.neigung - 5, GRENZE.neigung) },
    };
    if (!schritt[e.key]) return;
    e.preventDefault();
    stelleBlick(schritt[e.key]);
  });

  new ResizeObserver(() => {
    const r = leinwand.getBoundingClientRect();
    if (r.width && r.height) szene.groesse(Math.round(r.width), Math.round(r.height));
  }).observe(leinwand);

  feld.setze(werte);
  rahme();
  stelleDar();
  merke();
  balken.remove();
  document.body.classList.add("bereit");
  void ki.verbinde();
}

void starte();
