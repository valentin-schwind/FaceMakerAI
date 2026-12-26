import { describe, expect, it, vi } from "vitest";
import { KiGesicht, type Zustand } from "../src/ki";
import { Verlauf } from "../src/verlauf";

function aufbau(dauer = 0.3, seiten?: number[]) {
  const offen: ((r: Response) => void)[] = [];
  const zustaende: Zustand[] = [];
  const gezeigt: string[] = [];
  const u = { wert: "a", gesendet: [] as string[] };
  const ki = new KiGesicht({
    schluessel: () => u.wert,
    vorlage: () => {
      u.gesendet.push(u.wert);
      return { auftrag: { bild: u.wert, tiefe: "", haare: "", stoff: "", werte: {}, seed: 1 }, stand: { werte: {} } };
    },
    zeige: (b) => void gezeigt.push(b.type),
    seiten: seiten && (() => seiten),
    vorlageSeite: (seite) => {
      u.gesendet.push(`${u.wert}${seite}`);
      return { bild: "", tiefe: "", haare: "", stoff: "", seite: true, werte: {}, seed: 1 };
    },
    zeigeSeite: (seite, b) => void gezeigt.push(`${seite}:${b.type}`),
    melde: (z) => zustaende.push(z),
    hole: (async (pfad: string) =>
      pfad === "api/status"
        ? Response.json({ bereit: true, fehler: null, geraet: "Test", dauer })
        : new Promise<Response>((r) => offen.push(r))) as unknown as typeof fetch,
  });
  const antworte = async (name: string) => {
    // Keine echte Response: Deren blob() braucht je nach Rechner echte Zeit, die angehaltene Uhr wartet darauf nicht.
    const blob = new Blob([name], { type: `bild/${name}` });
    const antwort = { ok: true, status: 200, headers: new Headers({ "X-Dauer": String(dauer) }), blob: async () => blob };
    offen.shift()!(antwort as unknown as Response);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { ki, u, offen, zustaende, gezeigt, antworte };
}

describe("KI-Gesicht", () => {
  it("rechnet nur ein Bild zugleich und danach nur den letzten Stand", async () => {
    vi.useFakeTimers();
    const { ki, u, offen, zustaende, antworte } = aufbau();
    await ki.verbinde();
    await vi.advanceTimersByTimeAsync(100);
    expect(u.gesendet).toEqual(["a"]);
    for (const w of ["b", "c", "d"]) {
      u.wert = w;
      ki.geaendert();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(offen).toHaveLength(1);
    await antworte("a");
    expect(zustaende.at(-1)).toBe("rechnet");
    await vi.advanceTimersByTimeAsync(100);
    expect(u.gesendet).toEqual(["a", "d"]);
    await antworte("d");
    expect(zustaende.at(-1)).toBe("aktuell");
  });

  it("holt schon berechnete Bilder aus dem Speicher", async () => {
    vi.useFakeTimers();
    const { ki, u, antworte, gezeigt } = aufbau();
    await ki.verbinde();
    await vi.advanceTimersByTimeAsync(100);
    await antworte("a");
    u.wert = "b";
    ki.geaendert();
    await vi.advanceTimersByTimeAsync(100);
    await antworte("b");
    u.wert = "a";
    ki.geaendert();
    await vi.advanceTimersByTimeAsync(100);
    expect(u.gesendet).toEqual(["a", "b"]);
    expect(gezeigt).toEqual(["bild/a", "bild/b", "bild/a"]);
  });

  it("rechnet die Seiten erst, wenn die Regler ruhen, und behält sie", async () => {
    vi.useFakeTimers();
    const { ki, u, antworte, gezeigt } = aufbau(0.3, [0, 1]);
    await ki.verbinde();
    await vi.advanceTimersByTimeAsync(100);
    await antworte("a");
    await vi.advanceTimersByTimeAsync(400);
    expect(u.gesendet).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(200);
    expect(u.gesendet).toEqual(["a", "a0"]);
    await antworte("links");
    expect(u.gesendet).toEqual(["a", "a0", "a1"]);

    // Eine Änderung geht vor, die Seite des alten Gesichts erscheint nicht mehr.
    u.wert = "b";
    ki.geaendert();
    await antworte("rechts");
    await vi.advanceTimersByTimeAsync(100);
    expect(u.gesendet).toEqual(["a", "a0", "a1", "b"]);
    await antworte("b");
    u.wert = "a";
    ki.geaendert();
    await vi.advanceTimersByTimeAsync(700);
    expect(u.gesendet).toHaveLength(4);
    expect(gezeigt).toEqual(["bild/a", "0:bild/links", "bild/b", "bild/a", "0:bild/links", "1:bild/rechts"]);
  });

  it("wartet auf langsamen Rechnern, bis die Regler ruhen", async () => {
    vi.useFakeTimers();
    const { ki, u } = aufbau(40);
    await ki.verbinde();
    await vi.advanceTimersByTimeAsync(400);
    u.wert = "b";
    ki.geaendert();
    await vi.advanceTimersByTimeAsync(400);
    expect(u.gesendet).toEqual([]);
    await vi.advanceTimersByTimeAsync(400);
    expect(u.gesendet).toEqual(["b"]);
  });
});

describe("Verlauf", () => {
  it("geht zurück und vor und verwirft nach einer Änderung den alten Zweig", () => {
    const v = new Verlauf(1, (a, b) => a === b);
    v.merke(2);
    v.merke(2);
    v.merke(3);
    expect(v.zurueck()).toBe(2);
    v.merke(4);
    expect(v.kannVor).toBe(false);
    expect(v.zurueck()).toBe(2);
    expect(v.zurueck()).toBe(1);
    expect(v.zurueck()).toBe(1);
    expect(v.vor()).toBe(2);
  });
});
