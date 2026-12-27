"""Überträgt Muskelbewegungen und Zähne aus dem ICT Face Model Light auf das Gesicht des FaceMaker.

Aufruf:  python tools/mimik_uebertragen.py <ICT-FaceKit> web/public/assets

Das Vorbild (https://github.com/ICT-VGL/ICT-FaceKit, MIT-Lizenz, Stand da5f95a) beruht auf Scans echter Gesichter. Seine
Formen folgen den „Action Units“ (AU) von Ekman und Friesen. Braucht die Pakete aus server/requirements.txt.

Ergebnis:
  mimik.json   Aufbau der Binärdatei
  mimik.bin    Verschiebungen je Ausdruck für Gesicht, Wimpern und Zähne, dazu die Zähne selbst
  LIZENZ-ICT-FaceKit.txt
"""

import json
import shutil
import sys
from collections import Counter
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.interpolate import RBFInterpolator
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components, dijkstra
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).parent.parent / "server"))
import angleichen  # noqa: E402

# Je Ausdruck die Anteile der Formen des Vorbilds, meist beide Seiten zusammen. `offen_…` öffnet den Mund und gilt bei
# schwachem Ausdruck kaum, damit ein leichtes Lächeln geschlossen bleibt.
AUSDRUCK = {
    # AU 12 mit AU 6 und 7: Erst wenn die Augen mitlachen, wirkt ein Lächeln echt.
    "mimik_freude": {"mouthSmile": 0.78, "cheekSquint": 0.75, "eyeSquint": 0.45, "browDown": 0.05, "mouthDimple": 0.12},
    "offen_freude": {"mouthUpperUp": 0.42, "mouthLowerDown": 0.2, "jawOpen": 0.035},
    # AU 1, 4, 15 und 17. Innen hochgezogene und zusammengeschobene Brauen, sonst wirkt das Gesicht nur müde.
    "mimik_trauer": {"browInnerUp": 1.5, "browDown": 0.75, "mouthFrown": 0.6, "mouthShrugLower": 0.7, "mouthShrugUpper": 0.2, "mouthPucker": 0.1, "mouthRollLower": 0.1, "eyeBlink": 0.28, "eyeSquint": 0.3, "cheekSquint": 0.3},
    # AU 1, 2, 4, 5, 20 und 26
    "mimik_angst": {"browInnerUp": 1.2, "browOuterUp": 0.55, "browDown": 0.45, "eyeWide": 0.6, "mouthStretch": 0.6, "mouthFrown": 0.2},
    "offen_angst": {"jawOpen": 0.3, "mouthLowerDown": 0.08, "mouthUpperUp": 0.15},
    # AU 4, 6, 7, 9, 10 und 17. Erst die hochgezogene Oberlippe unterscheidet Ekel von Wut.
    "mimik_ekel": {"noseSneer": 1.1, "browDown": 0.45, "eyeSquint": 0.75, "cheekSquint": 0.95, "eyeBlink": 0.06, "mouthFrown": 0.5, "mouthShrugLower": 0.25},
    "offen_ekel": {"mouthUpperUp": 0.3, "jawOpen": 0.07, "mouthLowerDown": 0.25},
    # AU 4, 5, 7 und 24
    "mimik_wut": {"browDown": 1.7, "eyeSquint": 0.75, "eyeWide": 0.1, "noseSneer": 0.5, "mouthPress": 1.0, "mouthFrown": 0.4, "mouthShrugLower": 0.3, "mouthRollLower": 0.08},
    # Zusätzlich bei Männern: Ihre Brauen sitzen tiefer und sind dichter. Trauer sähe sonst nur müde aus und Ekel wütend.
    "mann_trauer": {"browInnerUp": 0.6, "browOuterUp": 0.1},
    "mann_angst": {"browInnerUp": 0.5, "browOuterUp": 0.2},
    "mann_ekel": {"browDown": -0.25, "browInnerUp": 0.1, "noseSneer": 0.15, "mouthUpperUp": 0.05},
}

GESICHT = 9409  # so viele Punkte gehören zum Gesicht, siehe README des Vorbilds
AUGEN = (21451, 24591)
ZAEHNE = [(17416, 18870), (19602, 21096)]  # oben und unten, je vom ersten bis zum ersten Backenzahn


def lies_obj(pfad: Path) -> tuple[np.ndarray, np.ndarray]:
    punkte, flaechen = [], []
    for zeile in pfad.read_text().splitlines():
        if zeile.startswith("v "):
            punkte.append([float(x) for x in zeile.split()[1:4]])
        elif zeile.startswith("f "):
            e = [int(t.split("/")[0]) - 1 for t in zeile.split()[1:]]
            flaechen += [[e[0], e[k], e[k + 1]] for k in range(1, len(e) - 1)]
    return np.array(punkte), np.array(flaechen)


class FaceMaker:
    def __init__(self, ordner: Path):
        self.ordner = ordner
        self.angaben = json.loads((ordner / "modelle.json").read_text())
        self.daten = (ordner / "modelle.bin").read_bytes()

    def lies(self, teil: str, was: str, typ: str, anzahl: str, breite: int) -> np.ndarray:
        a = self.angaben[teil]
        return np.frombuffer(self.daten, typ, a[anzahl] * breite, a[was]).reshape(-1, breite)

    def netz(self, teil: str):
        """Punkte, Dreiecke dazu und die UVs jeder Dreiecksecke"""
        punkte = self.lies(teil, "position", "<f4", "punkte", 3).astype(float)
        ecke = self.lies(teil, "eckpunkt", "<u2", "ecken", 1)[:, 0].astype(int)
        index = self.lies(teil, "index", "<u2", "indizes", 1)[:, 0].reshape(-1, 3)
        return punkte, ecke[index], self.lies(teil, "uv", "<f4", "ecken", 2)[index]

    def textur(self, name: str) -> np.ndarray:
        return np.array(Image.open(self.ordner / "texturen" / f"{name}.webp").convert("RGBA")).astype(float)


def zeichne(punkte, dreiecke, farbe, feld, breite=900):
    """Einfaches Bild von vorn ohne Perspektive. `farbe(Dreieck, Anteile der Ecken)` liefert Farben von 0 bis 255."""
    x0, x1, y0, y1 = feld
    s = breite / (x1 - x0)
    hoehe = int((y1 - y0) * s)
    ort = np.stack([(punkte[:, 0] - x0) * s, (y1 - punkte[:, 1]) * s], 1)
    n = np.cross(punkte[dreiecke[:, 1]] - punkte[dreiecke[:, 0]], punkte[dreiecke[:, 2]] - punkte[dreiecke[:, 0]])
    n /= np.linalg.norm(n, axis=1)[:, None] + 1e-12
    normalen = np.zeros_like(punkte)
    for k in range(3):
        np.add.at(normalen, dreiecke[:, k], n)
    normalen /= np.linalg.norm(normalen, axis=1)[:, None] + 1e-12
    licht = 0.35 + 0.65 * np.clip(normalen @ (np.array([0.35, 0.5, 0.8]) / 1.006), 0, 1)
    tiefe, welches, anteile = np.full((hoehe, breite), -np.inf), np.full((hoehe, breite), -1), np.zeros((hoehe, breite, 3))
    for t in np.flatnonzero(n[:, 2] > 0):
        a, b, c = ort[dreiecke[t]]
        (i0, j0), (i1, j1) = np.ceil(np.min([a, b, c], 0)).astype(int), np.max([a, b, c], 0).astype(int)
        i0, j0, i1, j1 = max(i0, 0), max(j0, 0), min(i1, breite - 1), min(j1, hoehe - 1)
        d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if i1 < i0 or j1 < j0 or abs(d) < 1e-9:
            continue
        x, y = np.meshgrid(np.arange(i0, i1 + 1), np.arange(j0, j1 + 1))
        u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d
        v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d
        w = np.stack([u, v, 1 - u - v], -1)
        z = w @ punkte[dreiecke[t], 2]
        davor = (w >= -1e-6).all(-1) & (z > tiefe[y, x])
        tiefe[y[davor], x[davor]], welches[y[davor], x[davor]], anteile[y[davor], x[davor]] = z[davor], t, w[davor]
    bild = np.full((hoehe, breite, 3), 120.0)
    da = welches >= 0
    bild[da] = farbe(welches[da], anteile[da]) * (licht[dreiecke[welches[da]]] * anteile[da]).sum(1)[:, None]
    return Image.fromarray(bild.clip(0, 255).astype(np.uint8)), tiefe, s


def landmarken(finder, punkte, dreiecke, farbe, feld) -> np.ndarray:
    bild, tiefe, s = zeichne(punkte, dreiecke, farbe, feld)
    l = finder(bild)
    if l is None:
        raise SystemExit("Kein Gesicht gefunden")
    l = np.array(l)[:468, :2]
    x, y = l.round().astype(int).T
    return np.stack([l[:, 0] / s + feld[0], feld[3] - l[:, 1] / s, tiefe[y, x]], 1)


def raender(dreiecke) -> list[np.ndarray]:
    """Zusammenhängende offene Ränder eines Netzes"""
    kanten = Counter(tuple(sorted((t[i], t[(i + 1) % 3]))) for t in dreiecke for i in range(3))
    nachbarn: dict[int, list[int]] = {}
    for (a, b), zahl in kanten.items():
        if zahl == 1:
            nachbarn.setdefault(a, []).append(b)
            nachbarn.setdefault(b, []).append(a)
    ergebnis, offen = [], set(nachbarn)
    while offen:
        stapel, gruppe = [offen.pop()], []
        while stapel:
            gruppe.append(p := stapel.pop())
            for q in nachbarn[p]:
                if q in offen:
                    offen.remove(q)
                    stapel.append(q)
        ergebnis.append(np.array(gruppe))
    return ergebnis


def lidrand(punkte, dreiecke, seite: int, hoehe: tuple[float, float]) -> np.ndarray:
    """Der Rand der Augenöffnung, an 9 Stellen je Lid zwischen den Augenwinkeln"""
    for rand in raender(dreiecke):
        p = punkte[rand]
        if (p[:, 0] * seite > 0).all() and hoehe[0] < p[:, 1].mean() < hoehe[1]:
            break
    else:
        raise SystemExit("Augenöffnung nicht gefunden")
    innen, aussen = p[np.argmin(np.abs(p[:, 0]))], p[np.argmax(np.abs(p[:, 0]))]
    t = (p[:, 0] - innen[0]) / (aussen[0] - innen[0])
    ueber = p[:, 1] - (innen[1] + t * (aussen[1] - innen[1]))
    stellen = np.linspace(0, 1, 11)[1:-1]
    linien = [innen[None], aussen[None]]
    for lid in (ueber >= -1e-9, ueber <= 1e-9):
        i = np.flatnonzero(lid)[np.argsort(t[lid])]
        linien.append(np.stack([np.interp(stellen, t[i], p[i, k]) for k in range(3)], 1))
    return np.concatenate(linien)


def main(vorbild: Path, ziel: Path) -> None:
    fm, formen = FaceMaker(ziel), vorbild / "FaceXModel"
    kopf, kopf_dreiecke, kopf_uv = fm.netz("face")
    auge, auge_dreiecke, auge_uv = fm.netz("eyes")
    ict, ict_dreiecke = lies_obj(formen / "generic_neutral_mesh.obj")

    # Gleiche Stellen auf beiden Gesichtern: Landmarken von vorn, dazu die Lidränder, dort zählt jeder Millimeter.
    haut, weiss = fm.textur("skin_base")[..., :3], fm.textur("eye_white")[..., :3]
    for bild, name in ((haut, "eyebrows_brunette_normal"), (weiss, "eye_brown")):
        oben = np.array(Image.fromarray(fm.textur(name).astype(np.uint8)).resize(bild.shape[1::-1])).astype(float)
        bild += (oben[..., :3] - bild) * oben[..., 3:] / 255
    uvs = np.concatenate([kopf_uv, auge_uv])

    def farbe_fm(t, anteile):
        uv = (uvs[t] * anteile[..., None]).sum(1)
        return np.where((t < len(kopf_dreiecke))[:, None], *(
            b[((1 - uv[:, 1]) * b.shape[0]).astype(int) % b.shape[0], (uv[:, 0] * b.shape[1]).astype(int) % b.shape[1]]
            for b in (haut, weiss)))

    finder = angleichen.Landmarken()
    ziele = landmarken(
        finder, np.concatenate([kopf, auge]), np.concatenate([kopf_dreiecke, auge_dreiecke + len(kopf)]), farbe_fm, (-0.62, 0.62, -0.8, 0.75))
    vorn = ict_dreiecke[(ict_dreiecke < 11248).all(1) | ((ict_dreiecke >= AUGEN[0]) & (ict_dreiecke < AUGEN[1])).all(1)]
    quellen = landmarken(
        finder, ict, vorn, lambda t, _: np.where((vorn[t, 0] >= AUGEN[0])[:, None], 240.0, [225.0, 180.0, 155.0]), (-10, 10, -14, 13))
    gesicht_dreiecke = ict_dreiecke[(ict_dreiecke < GESICHT).all(1)]
    lider = {i for paar in angleichen.AUGEN for i in paar}
    gut = np.isfinite(ziele[:, 2]) & np.isfinite(quellen[:, 2]) & [i not in lider for i in range(468)]
    von = np.concatenate([quellen[gut], *(lidrand(ict, gesicht_dreiecke, s, (2, 5)) for s in (1, -1))])
    nach = np.concatenate([ziele[gut], *(lidrand(kopf, kopf_dreiecke, s, (0, 0.1)) for s in (1, -1))])
    _, einmal = np.unique(von.round(3), axis=0, return_index=True)
    biege = RBFInterpolator(von[einmal], nach[einmal], smoothing=0.02, kernel="linear", degree=1)

    # Verschiebung je Ausdruck an den Punkten des Vorbilds, schon im Maß des FaceMaker
    grund = biege(ict[:GESICHT])
    weg = {}
    for name, anteile in AUSDRUCK.items():
        summe = np.zeros_like(ict)
        for form, anteil in anteile.items():
            dateien = [p for p in (formen / f"{form}{s}.obj" for s in ("", "_L", "_R")) if p.exists()]
            assert dateien, form
            for datei in dateien:
                summe += anteil * (lies_obj(datei)[0] - ict)
        weg[name] = summe
    unterkiefer = lies_obj(formen / "jawOpen.obj")[0] - ict

    # Wo die Lippen aufeinander liegen, darf ein Punkt der Oberlippe nichts von der Unterlippe übernehmen.
    am_mund = (np.abs(ict[:GESICHT, 0]) < 3) & (np.abs(ict[:GESICHT, 1] + 3.4) < 1.6)
    ict_unten = unterkiefer[:GESICHT, 1] < -1.2

    def uebertrage(punkte: np.ndarray, unten: np.ndarray | None) -> dict[str, np.ndarray]:
        ergebnis = {name: np.zeros_like(punkte) for name in weg}
        gruppen = [(np.ones(len(punkte), bool), np.ones(GESICHT, bool))] if unten is None else [
            (unten == u, ~am_mund | (ict_unten == u)) for u in (False, True)]
        for hier, dort in gruppen:
            baum = cKDTree(grund[dort])
            d, i = baum.query(punkte[hier], k=8)
            w = 1 / (d + 0.003) ** 2
            w /= w.sum(1, keepdims=True)
            fern = np.clip(1 - (d[:, 0] - 0.05) / 0.1, 0, 1)[:, None]  # Schultern und Hinterkopf bleiben stehen
            for name in weg:
                bewegt = biege((ict[:GESICHT] + weg[name][:GESICHT])[dort]) - grund[dort]
                ergebnis[name][hier] = (bewegt[i] * w[..., None]).sum(1) * fern
        return ergebnis

    def beidseitig(punkte: np.ndarray, unten: np.ndarray | None) -> dict[str, np.ndarray]:
        """Mittel aus dem Gesicht und seinem Spiegelbild, dann sind beide Hälften gleich."""
        spiegel = np.array([-1, 1, 1])
        a, b = uebertrage(punkte, unten), uebertrage(punkte * spiegel, unten)
        return {n: (a[n] + b[n] * spiegel) / 2 for n in a}

    # Zwischen den Lippen liegt das Netz in engen Falten. Zu welcher Lippe ein Punkt gehört, sagt der kürzere Weg über das Netz.
    kanten = np.concatenate([kopf_dreiecke[:, [0, 1]], kopf_dreiecke[:, [1, 2]], kopf_dreiecke[:, [2, 0]]])
    kanten = np.unique(np.sort(kanten, axis=1), axis=0)
    netz = coo_matrix((np.linalg.norm(kopf[kanten[:, 0]] - kopf[kanten[:, 1]], axis=1), kanten.T), shape=(len(kopf),) * 2).tocsr()
    vorn = (np.abs(kopf[:, 0]) < 0.1) & (kopf[:, 2] > 0)
    zur_oberlippe, zur_unterlippe = (
        dijkstra(netz, directed=False, indices=np.flatnonzero(vorn & rand), min_only=True)
        for rand in (np.abs(kopf[:, 1] + 0.31) < 0.01, np.abs(kopf[:, 1] + 0.4) < 0.01))
    unten = zur_unterlippe < zur_oberlippe

    # Die Zähne behalten ihre Form und sitzen im gleichen Verhältnis hinter den Lippen wie im Vorbild.
    mund = angleichen.AUSSEN
    mitte_von, mitte_nach = quellen[mund].mean(0), ziele[mund].mean(0)
    mass = np.ptp(ziele[mund, 0]) / np.ptp(quellen[mund, 0])
    zahn_punkte, zahn_dreiecke, zahn_unten = [], [], []
    for u, (a, b) in enumerate(ZAEHNE):
        d = ict_dreiecke[((ict_dreiecke >= a) & (ict_dreiecke < b)).all(1)]
        zahn_dreiecke.append(d - a + sum(map(len, zahn_punkte)))
        zahn_punkte.append(np.arange(a, b))
        zahn_unten += [u] * (b - a)
    zahn = np.concatenate(zahn_punkte)
    d = np.concatenate(zahn_dreiecke)
    # Rückseiten sieht man nie.
    p = ict[zahn]
    n = np.cross(p[d[:, 1]] - p[d[:, 0]], p[d[:, 2]] - p[d[:, 0]])
    n /= np.linalg.norm(n, axis=1)[:, None] + 1e-12
    innen = np.array([0, 0, p[:, 2].min()])
    aussen = p[d].mean(1) - innen
    aussen[:, 1] = 0
    aussen /= np.linalg.norm(aussen, axis=1)[:, None]
    d = d[(n * aussen).sum(1) > -0.35]
    behalten, d = np.unique(d, return_inverse=True)
    d, zahn, zahn_unten = d.reshape(-1, 3), zahn[behalten], np.array(zahn_unten)[behalten]
    form = ict[zahn].copy()
    _, welcher = connected_components(coo_matrix((np.ones(d.size), (d.ravel(), np.roll(d, 1, 1).ravel())), shape=(len(zahn),) * 2), directed=False)
    for z in range(welcher.max() + 1):  # etwas breiter, sonst scheint zwischen ihnen die dunkle Mundhöhle durch
        hier = welcher == z
        achse = form[hier].mean(0) * [1, 0, 1]
        form[hier] = (form[hier] - achse) * [1.13, 1, 1.13] + achse
    zaehne = (form - mitte_von) * mass + mitte_nach

    puffer, laenge = [], 0

    def ablegen(werte, typ) -> int:
        nonlocal laenge
        roh = np.ascontiguousarray(werte, dtype=typ).tobytes()
        roh += b"\0" * (-len(roh) % 4)
        puffer.append(roh)
        laenge += len(roh)
        return laenge - len(roh)

    teile = {"face": beidseitig(kopf, unten), "lashes": beidseitig(fm.netz("lashes")[0], None),
             "zaehne": {n: w[zahn] * mass for n, w in weg.items()}}
    morphs = {}
    for teil, formen_ in teile.items():
        morphs[teil] = []
        for name, delta in formen_.items():
            bewegt = np.flatnonzero(np.abs(delta).max(1) > 5e-5)
            if not len(bewegt):
                continue
            skala = float(np.abs(delta).max()) / 32767
            morphs[teil].append({
                "name": name, "anzahl": len(bewegt), "skala": skala, "punkte": ablegen(bewegt, "<u2"),
                "deltas": ablegen(np.round(delta[bewegt] / skala), "<i2")})
            print(teil, name, len(bewegt), np.abs(delta).max(0).round(3))
    beschreibung = {
        "morphs": morphs,
        "zaehne": {"punkte": len(zaehne), "indizes": d.size, "position": ablegen(zaehne, "<f4"), "index": ablegen(d, "<u2")}}
    (ziel / "mimik.bin").write_bytes(b"".join(puffer))
    (ziel / "mimik.json").write_text(json.dumps(beschreibung, separators=(",", ":")))
    shutil.copy(vorbild / "LICENSE", ziel / "LIZENZ-ICT-FaceKit.txt")
    print("Zähne", len(zaehne), len(d), zaehne.min(0).round(3), zaehne.max(0).round(3), "Byte", laenge)


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
