/**
 * Hält das KI-Gesicht auf dem Stand der Regler.
 *
 * Es ist immer höchstens ein Bild in Arbeit. Kommen währenddessen Änderungen, zählt danach nur die letzte.
 * So läuft es mit einer schnellen Grafikkarte beim Ziehen mit und staut sich auf einem langsamen Rechner nicht.
 */

export interface Vorlage {
  bild: string;
  tiefe: string;
  /** Haarmaske, weiß auf schwarz. */
  haare: string;
  /** Dasselbe für den Pullover. */
  stoff: string;
  /** Das Bild ohne Stoppeln, falls es welche gibt. Daraus entstehen die Kanten. */
  linien?: string;
  /** Sommersprossen, Muttermale und Narbe auf Weiß, falls es welche gibt. */
  flecken?: string;
  /** Der gedrehte Kopf, auf dem schon das KI-Gesicht von vorn liegt. */
  seite?: boolean;
  /** Wo dieses Gesicht in der Seite gut aufliegt, weiß auf schwarz. Dort bleibt es, wie es ist. */
  treue?: string;
  werte: Record<string, number>;
  seed: number;
}

/** Wovon das Bild gemacht wurde. */
export interface Stand {
  werte: Record<string, number>;
}

export type Zustand = "getrennt" | "laedt" | "defekt" | "rechnet" | "aktuell" | "fehler";

export interface Status {
  bereit: boolean;
  fehler: string | null;
  geraet: string | null;
  dauer: number | null;
}

interface Fertiges {
  bild: Blob;
  stand: Stand;
  seiten: Map<number, Blob>;
}

interface Umgebung {
  /** Schlüssel des gewünschten Bildes. Gleicher Schlüssel, gleiches Bild. */
  schluessel(): string;
  vorlage(): { auftrag: Vorlage; stand: Stand };
  /** `stand` gehört zu diesem Bild, auch wenn die Regler inzwischen weiter sind. */
  zeige(bild: Blob, stand: Stand): void | Promise<void>;
  /** Welche Seiten noch gebraucht werden, die wichtigste zuerst. Sie kommen erst dran, wenn die Regler ruhen. */
  seiten?(): number[];
  vorlageSeite?(seite: number, stand: Stand): Vorlage;
  zeigeSeite?(seite: number, bild: Blob): void | Promise<void>;
  melde(zustand: Zustand, status: Status | null): void;
  hole?: typeof fetch;
}

const SPEICHER = 40;
/** Millisekunden ohne Änderung, bevor die Seiten dran sind. */
const RUHE = 500;
const LANGSAM = 2.5; // Sekunden: Ab hier erst rechnen, wenn die Regler zur Ruhe kommen.

export class KiGesicht {
  private status: Status | null = null;
  private arbeitet = false;
  private gezeigt = "";
  private zeitgeber: ReturnType<typeof setTimeout> | undefined;
  private readonly fertige = new Map<string, Fertiges>();
  private readonly hole: typeof fetch;

  constructor(private readonly u: Umgebung) {
    this.hole = u.hole ?? ((...a) => fetch(...a));
  }

  get verbunden(): boolean {
    return this.status?.bereit ?? false;
  }

  /** Fragt den Server ab, bis das Modell bereit ist, und danach nur noch nach Fehlern. */
  async verbinde(): Promise<void> {
    let naechste = 5000;
    try {
      const antwort = await this.hole("api/status");
      if (!antwort.ok || !antwort.headers.get("content-type")?.includes("json")) throw new Error("kein Bildserver");
      this.status = (await antwort.json()) as Status;
      if (this.status.bereit) {
        this.geaendert();
        return;
      }
      this.u.melde(this.status.fehler ? "defekt" : "laedt", this.status);
      naechste = 2000;
    } catch {
      this.status = null;
      this.u.melde("getrennt", null);
    }
    setTimeout(() => void this.verbinde(), naechste);
  }

  geaendert(): void {
    if (!this.verbunden) return;
    clearTimeout(this.zeitgeber);
    const schluessel = this.u.schluessel();
    const fertig = this.fertige.get(schluessel);
    if (fertig) {
      this.fertige.delete(schluessel); // wieder nach hinten, damit es zuletzt verdrängt wird
      this.fertige.set(schluessel, fertig);
      this.zeige(schluessel, fertig);
      return;
    }
    this.u.melde("rechnet", this.status);
    if (this.arbeitet) return;
    const warten = (this.status?.dauer ?? 0) > LANGSAM ? 700 : 40;
    this.zeitgeber = setTimeout(() => void this.rechne(), warten);
  }

  private zeige(schluessel: string, fertig: Fertiges): void {
    const neu = this.gezeigt !== schluessel;
    this.gezeigt = schluessel;
    const gezeigt = neu ? this.u.zeige(fertig.bild, fertig.stand) : undefined;
    const aktuell = schluessel === this.u.schluessel();
    this.u.melde(aktuell ? "aktuell" : "rechnet", this.status);
    if (!aktuell || !this.u.seiten) return;
    clearTimeout(this.zeitgeber);
    this.zeitgeber = setTimeout(async () => {
      await gezeigt; // die Seiten bauen auf dem Bild von vorn auf
      void this.rechneSeiten(schluessel, fertig, neu);
    }, fertig.seiten.size ? 0 : RUHE);
  }

  /** Rechnet die Seiten zum gezeigten Bild und hört auf, sobald sich etwas ändert. */
  private async rechneSeiten(schluessel: string, fertig: Fertiges, neu: boolean): Promise<void> {
    const gilt = () => schluessel === this.u.schluessel() && schluessel === this.gezeigt;
    if (neu) for (const [seite, bild] of fertig.seiten) if (gilt()) await this.u.zeigeSeite!(seite, bild);
    while (gilt() && !this.arbeitet) {
      const seite = this.u.seiten!().find((s) => !fertig.seiten.has(s));
      if (seite === undefined) return;
      this.arbeitet = true;
      let bild: Blob | null = null;
      try {
        const antwort = await this.sende(this.u.vorlageSeite!(seite, fertig.stand));
        if (antwort.ok) bild = await antwort.blob();
      } catch { /* dann bleibt das Bild von vorn, beim nächsten Gesicht meldet sich der Fehler */ }
      this.arbeitet = false;
      if (bild) fertig.seiten.set(seite, bild);
      if (!gilt()) this.geaendert();
      else if (!bild) return;
      else await this.u.zeigeSeite!(seite, bild);
    }
  }

  private sende(auftrag: Vorlage): Promise<Response> {
    return this.hole("api/gesicht", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(auftrag),
    });
  }

  private async rechne(): Promise<void> {
    this.arbeitet = true;
    const schluessel = this.u.schluessel();
    const { auftrag, stand } = this.u.vorlage();
    let antwort: Response | null = null;
    try {
      antwort = await this.sende(auftrag);
      if (!antwort.ok) throw new Error(String(antwort.status));
      const fertig: Fertiges = { bild: await antwort.blob(), stand, seiten: new Map() };
      const dauer = Number(antwort.headers.get("X-Dauer"));
      if (this.status && dauer) this.status.dauer = dauer;
      this.fertige.set(schluessel, fertig);
      if (this.fertige.size > SPEICHER) this.fertige.delete(this.fertige.keys().next().value!);
      this.arbeitet = false;
      this.zeige(schluessel, fertig);
      if (schluessel !== this.u.schluessel()) this.geaendert();
    } catch {
      this.arbeitet = false;
      if (antwort && antwort.status !== 503) {
        this.u.melde("fehler", this.status);
      } else {
        this.status = null; // Server weg oder neu gestartet
        void this.verbinde();
      }
    }
  }
}
