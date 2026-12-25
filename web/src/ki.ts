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
  /** Das Bild ohne feine Hautdetails, falls es welche gibt. Daraus entstehen die Kanten. */
  linien?: string;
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

interface Umgebung {
  /** Schlüssel des gewünschten Bildes. Gleicher Schlüssel, gleiches Bild. */
  schluessel(): string;
  vorlage(): { auftrag: Vorlage; stand: Stand };
  /** `stand` gehört zu diesem Bild, auch wenn die Regler inzwischen weiter sind. */
  zeige(bild: Blob, stand: Stand): void;
  melde(zustand: Zustand, status: Status | null): void;
  hole?: typeof fetch;
}

const SPEICHER = 40;
const LANGSAM = 2.5; // Sekunden: Ab hier erst rechnen, wenn die Regler zur Ruhe kommen.

export class KiGesicht {
  private status: Status | null = null;
  private arbeitet = false;
  private gezeigt = "";
  private zeitgeber: ReturnType<typeof setTimeout> | undefined;
  private readonly fertige = new Map<string, { bild: Blob; stand: Stand }>();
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

  private zeige(schluessel: string, { bild, stand }: { bild: Blob; stand: Stand }): void {
    if (this.gezeigt !== schluessel) this.u.zeige(bild, stand);
    this.gezeigt = schluessel;
    this.u.melde(schluessel === this.u.schluessel() ? "aktuell" : "rechnet", this.status);
  }

  private async rechne(): Promise<void> {
    this.arbeitet = true;
    const schluessel = this.u.schluessel();
    const { auftrag, stand } = this.u.vorlage();
    let antwort: Response | null = null;
    try {
      antwort = await this.hole("api/gesicht", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(auftrag),
      });
      if (!antwort.ok) throw new Error(String(antwort.status));
      const fertig = { bild: await antwort.blob(), stand };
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
