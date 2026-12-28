"""Webt den Stoff des Pullovers: grau melierter Sweatshirtstoff mit Rippbündchen, Nähten, Fasern und Falten.

Aufruf:  python tools/pullover.py web/public/assets        (nach assets_konvertieren.py, braucht numpy, scipy, numba, opencv)

Das Netz des alten FaceMaker bleibt, bekommt aber neue Texturkoordinaten: ein gerader Streifen rund um den Hals, oben der
Kragen. So hat der sichtbare Teil vorn viel mehr Bildpunkte als vorher. Jeder Bildpunkt kennt seinen Ort auf dem Körper, deshalb
haben Maschen und Rippen überall ihre echte Größe. Die Falten sind einzeln angelegt, jede anders, und eine
Stoffsimulation lässt sie danach auf dem Körper zurechtrutschen.

Ergebnis:
  modelle.bin                   neue Texturkoordinaten des Pullovers
  texturen/shirt_grey.webp      Farbe samt der Schatten zwischen den Maschen
  texturen/shirt_relief.webp    Steigung des Reliefs nach rechts (rot) und oben (grün), Schatten in den Falten (blau)
"""

import json
import sys
from pathlib import Path

import cv2
import numpy as np
from numba import njit, prange
from scipy.ndimage import map_coordinates
from scipy.sparse import coo_matrix, diags
from scipy.sparse.linalg import splu

# Alle Längen in Einheiten des Modells, eine sind etwa 17 cm.
BREIT, HOCH = 4096, 2048
MASCHE = 0.0056, 0.0046  # Breite und Höhe einer Masche
RIPPE = 0.0125  # Abstand der Rippen im Bündchen
KANTE, NAHT = 0.835, 0.70  # Höhe im Streifen: oberer Rand des Kragens und Naht darunter
STEIGUNG = 1.5  # so steil ist das Relief bei vollem Farbwert
# So viele Bildpunkte bekommen die Teile des Streifens. Vorn und oben am meisten, dort sieht man hin.
FALTENWURF = 7  # Startzahl des Zufalls für die Falten
WARP_U = [0, 0.2, 0.8, 1], [0, 0.1, 0.9, 1]
WARP_V = [0, 0.4, 1], [0, 0.34, 1]


def lies_netz(ordner: Path):
    angaben = json.loads((ordner / "modelle.json").read_text())["shirt"]
    roh = (ordner / "modelle.bin").read_bytes()

    def feld(name, typ, anzahl, spalten=1):
        return np.frombuffer(roh, typ, anzahl * spalten, angaben[name]).reshape(-1, spalten)

    punkte = feld("position", "<f4", angaben["punkte"], 3).astype(float)
    ecken = feld("eckpunkt", "<u2", angaben["ecken"]).ravel()
    normalen = feld("normale", "<f4", angaben["ecken"], 3).astype(float)
    dreiecke = feld("index", "<u2", angaben["indizes"] // 3, 3).astype(int)
    return punkte[ecken], ecken, normalen, dreiecke, angaben["uv"]


def laplace(orte: np.ndarray, dreiecke: np.ndarray):
    """Kotangens-Gewichte der Kanten, als Laplace-Matrix und als Liste je Dreiecksecke."""
    zeilen, spalten, gewichte = [], [], []
    for k in range(3):
        i, j, o = (dreiecke[:, (k + s) % 3] for s in range(3))
        a, b = orte[i] - orte[o], orte[j] - orte[o]
        w = np.maximum((a * b).sum(1) / np.linalg.norm(np.cross(a, b), axis=1), 0.05)
        zeilen.append(i), spalten.append(j), gewichte.append(w)
    i, j, w = map(np.concatenate, (zeilen, spalten, gewichte))
    n = len(orte)
    a = coo_matrix((np.r_[w, w], (np.r_[i, j], np.r_[j, i])), (n, n)).tocsr()
    return (diags(np.asarray(a.sum(1)).ravel()) - a).tocsc(), (i, j, w)


def streifen(orte: np.ndarray, ecken: np.ndarray, dreiecke: np.ndarray) -> np.ndarray:
    """Rollt das Netz auf: u läuft einmal um den Hals (0,5 ist vorn), v vom Saum zum Innenrand des Kragens."""
    n = len(orte)
    matrix, _ = laplace(orte, dreiecke)
    kanten = np.sort(np.r_[dreiecke[:, :2], dreiecke[:, 1:], dreiecke[:, [2, 0]]], axis=1)
    kanten, anzahl = np.unique(kanten, axis=0, return_counts=True)
    rand = kanten[anzahl == 1]
    punkt, oft = np.unique(ecken, return_counts=True)
    naht = np.isin(ecken, punkt[oft > 1])  # hinten in der Mitte ist das Netz aufgeschnitten
    unten = orte[:, 1].min() + 0.02
    saum = np.unique(rand[(orte[rand][:, :, 1] < unten).all(1)])
    kragen = np.setdiff1d(rand[~naht[rand].all(1)], saum)
    # Auf welcher Seite des Schnitts eine Ecke liegt, sagen ihre Dreiecke.
    mitte = np.zeros(n)
    for k in range(3):
        np.add.at(mitte, dreiecke[:, k], orte[dreiecke].mean(1)[:, 0])

    def loese(fest, werte):
        x = np.zeros(n)
        x[fest] = werte
        frei = np.setdiff1d(np.arange(n), fest)
        x[frei] = splu(matrix[frei][:, frei].tocsc()).solve(-matrix[frei][:, fest] @ werte)
        return x

    schnitt = np.flatnonzero(naht)
    u = loese(schnitt, (mitte[schnitt] > 0).astype(float))
    fest = np.r_[kragen, saum]
    v = loese(fest, np.r_[np.ones(len(kragen)), np.zeros(len(saum))])
    return np.c_[u, v]


def karte(uv: np.ndarray, dreiecke: np.ndarray, werte: np.ndarray, breit: int, hoch: int) -> np.ndarray:
    """Verteilt Werte der Ecken auf die Bildpunkte. Die erste Zeile ist unten (v = 0)."""
    ziel = np.zeros((hoch, breit, werte.shape[1]), np.float32)
    ort = uv * (breit, hoch) - 0.5
    for d in dreiecke:
        p, w = ort[d], werte[d]
        x0, y0 = np.maximum(np.floor(p.min(0)).astype(int) - 1, 0)
        x1, y1 = np.minimum(np.ceil(p.max(0)).astype(int) + 2, (breit, hoch))
        if x1 <= x0 or y1 <= y0:
            continue
        x, y = np.meshgrid(np.arange(x0, x1), np.arange(y0, y1))
        t = np.linalg.inv(np.c_[p[1] - p[0], p[2] - p[0]])
        b, c = t[0, 0] * (x - p[0, 0]) + t[0, 1] * (y - p[0, 1]), t[1, 0] * (x - p[0, 0]) + t[1, 1] * (y - p[0, 1])
        innen = (b > -1e-3) & (c > -1e-3) & (b + c < 1 + 1e-3)
        ziel[y0:y1, x0:x1][innen] = ((1 - b - c)[..., None] * w[0] + b[..., None] * w[1] + c[..., None] * w[2])[innen]
    return ziel


def flach(orte: np.ndarray, dreiecke: np.ndarray, richtung: np.ndarray) -> np.ndarray:
    """Legt ein Schnittteil möglichst unverzerrt flach hin (as rigid as possible). Die Maschen laufen entlang `richtung`."""
    matrix, (i, j, w) = laplace(orte, dreiecke)
    benutzt = np.unique(dreiecke)
    p = orte[dreiecke]
    n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    y = -(richtung - (n @ richtung)[:, None] * n)
    y /= np.linalg.norm(y, axis=1, keepdims=True)
    x = np.cross(y, n)
    lokal = np.stack([((p - p[:, :1]) * x[:, None]).sum(-1), ((p - p[:, :1]) * y[:, None]).sum(-1)], -1)
    m, frei = len(dreiecke), benutzt[1:]
    loeser = splu(matrix[frei][:, frei].tocsc())
    drehung = np.tile(np.eye(2), (m, 1, 1))
    k = np.arange(3 * m) % m
    von, nach = np.repeat(np.arange(3), m), np.repeat((np.arange(3) + 1) % 3, m)
    kante = lokal[k, von] - lokal[k, nach]
    for _ in range(60):
        soll = np.einsum("kij,kj->ki", drehung[k], kante) * w[:, None]
        rechts = np.zeros((len(orte), 2))
        np.add.at(rechts, i, soll)
        np.add.at(rechts, j, -soll)
        q = np.zeros((len(orte), 2))
        q[frei] = loeser.solve(rechts[frei])
        s = np.zeros((m, 2, 2))
        np.add.at(s, k, np.einsum("ki,kj->kij", (q[i] - q[j]) * w[:, None], kante))
        a, _, b = np.linalg.svd(s)
        a[np.linalg.det(a @ b) < 0, :, 1] *= -1
        drehung = a @ b
    q[benutzt] -= q[benutzt].mean(0)
    return q


@njit(parallel=True, fastmath=True, cache=True)
def _falle(x, grund, normale, laengen, fest, schwer, runden, biegung):
    """Verschiebt die Punkte des Stoffs, bis er liegt: Fäden behalten ihre Länge, nichts dringt in den Körper."""
    h, b, _ = x.shape
    wege = np.array([(0, 1), (1, 0), (1, 1), (1, -1), (0, 2), (2, 0)])
    kraefte = np.array([1.0, 1.0, 0.35, 0.35])
    alt = x.copy()
    for runde in range(runden):
        v = x - alt
        alt = x.copy()
        neu = np.zeros_like(x)
        for zeile in prange(h):
            i = np.int64(zeile)  # der Zähler von prange ist vorzeichenlos
            for j in range(b):
                if fest[i, j] >= 1:
                    neu[i, j] = x[i, j]
                    continue
                w = 0.0
                s0 = s1 = s2 = 0.0
                for z in range(6):
                    di, dj, kraft = wege[z, 0], wege[z, 1], kraefte[z] if z < 4 else biegung[i, j]
                    for vorz in (1, -1):
                        a, c = i + vorz * di, (j + vorz * dj) % b
                        if a < 0 or a >= h:
                            continue
                        l = laengen[z, i, j] if vorz == 1 else laengen[z, a, c]
                        d0, d1, d2 = x[a, c, 0] - x[i, j, 0], x[a, c, 1] - x[i, j, 1], x[a, c, 2] - x[i, j, 2]
                        d = np.sqrt(d0 * d0 + d1 * d1 + d2 * d2) + 1e-9
                        zug = 0.5 * kraft * (d - l) / d
                        if d < l and z < 2:
                            zug *= 0.8
                        s0 += zug * d0
                        s1 += zug * d1
                        s2 += zug * d2
                        w += kraft
                f = 1.3 * (1 - fest[i, j]) / w * 1.6
                n0, n1, n2 = x[i, j, 0] + 0.9 * v[i, j, 0] + f * s0, x[i, j, 1] + 0.9 * v[i, j, 1] + f * s1 - schwer, x[i, j, 2] + 0.9 * v[i, j, 2] + f * s2
                # Der nächste Punkt des Körpers liegt in der Nähe, der Stoff rutscht nur wenig.
                bi, bj, best = i, j, 1e9
                for a in range(max(0, i - 3), min(h, i + 4)):
                    for c in range(j - 3, j + 4):
                        c %= b
                        d = (n0 - grund[a, c, 0]) ** 2 + (n1 - grund[a, c, 1]) ** 2 + (n2 - grund[a, c, 2]) ** 2
                        if d < best:
                            bi, bj, best = a, c, d
                m0, m1, m2 = normale[bi, bj, 0], normale[bi, bj, 1], normale[bi, bj, 2]
                tief = (n0 - grund[bi, bj, 0]) * m0 + (n1 - grund[bi, bj, 1]) * m1 + (n2 - grund[bi, bj, 2]) * m2
                if tief < 0:
                    n0, n1, n2 = n0 - tief * m0, n1 - tief * m1, n2 - tief * m2
                    # Reibung: Wo er aufliegt, rutscht er kaum.
                    n0, n1, n2 = n0 - 0.5 * 0.9 * v[i, j, 0], n1 - 0.5 * 0.9 * v[i, j, 1], n2 - 0.5 * 0.9 * v[i, j, 2]
                neu[i, j, 0], neu[i, j, 1], neu[i, j, 2] = n0, n1, n2
        x = neu
    return x


def rundum_weich(feld: np.ndarray, weite: float) -> np.ndarray:
    """Zeichnet weich, links und rechts schließt der Streifen aneinander an."""
    rand = int(4 * weite) + 1
    breiter = np.concatenate([feld[:, -rand:], feld, feld[:, :rand]], 1)
    return cv2.GaussianBlur(breiter, (0, 0), weite, borderType=cv2.BORDER_REPLICATE)[:, rand:-rand]


def faltenwurf(zufall, grund: np.ndarray, normale: np.ndarray, v: np.ndarray, anzahl: int = 60) -> np.ndarray:
    """Höhe einzelner Falten, die der Stoff schon mitbringt, jede mit eigener Länge, Breite, Richtung und Tiefe.

    Sie laufen ungefähr dorthin, wohin das Gewicht der Ärmel zieht, aber keine genau so wie ihre Nachbarin.
    """
    hoehe = np.zeros(v.shape)
    orte = np.argwhere((v > 0.15) & (v < NAHT - 0.02))
    # Etwa die Hälfte beginnt am Kragen oder auf der Schulter, wo man sie sieht. Manche liegen dicht beieinander, andere allein.
    oben = np.argwhere((v > 0.52) & (v < NAHT - 0.01) & (grund[..., 2] > -0.75))
    for nummer in range(anzahl):
        i, j = (oben if nummer % 2 else orte)[zufall.integers(len(oben if nummer % 2 else orte))]
        p = grund[i, j].copy()
        seite = np.sign(p[0]) or 1
        achsel = np.array([0.86 * seite, -1.30, -0.32 if p[2] > -0.66 else -0.95]) - p
        zug = achsel / np.linalg.norm(achsel) + zufall.uniform(0, 1.6) * np.array([0, -1.0, 0]) + zufall.normal(0, 0.45, 3)
        lang, breit = zufall.uniform(0.10, 0.55), np.clip(np.exp(zufall.normal(np.log(0.028), 0.55)), 0.013, 0.085)
        tief = breit * zufall.uniform(0.16, 0.42)
        biegung, schief = zufall.normal(0, 1.6), zufall.uniform(-0.6, 0.6)
        schritte = 24
        weg, breiten = [], []
        for k in range(schritte + 1):
            i, j = np.unravel_index(np.argmin(((grund - p) ** 2).sum(-1)), v.shape)
            if v[i, j] > NAHT - 0.005 or v[i, j] < 0.02:
                break
            p, n = grund[i, j] * 0.5 + p * 0.5, normale[i, j]
            zug = zug - (zug @ n) * n
            zug /= np.linalg.norm(zug)
            weg.append((p.copy(), zug.copy(), n))
            zug = zug + np.cross(n, zug) * (biegung + 2.0 * np.sin(5 * k / schritte + nummer)) * lang / schritte
            p = p + zug * lang / schritte
        if len(weg) < 6:
            continue
        beste, anteil, quer = np.full(v.shape, 1e9), np.zeros(v.shape), np.zeros(v.shape)
        for k, (q, richtung, n) in enumerate(weg):
            d = grund - q
            laengs, zur_seite = d @ richtung, d @ np.cross(n, richtung)
            weite = (d**2).sum(-1)
            naeher = weite < beste
            beste[naeher], quer[naeher] = weite[naeher], zur_seite[naeher]
            anteil[naeher] = (k + laengs[naeher] / (lang / schritte)) / (len(weg) - 1)
        # Zu den Enden hin läuft sie flach und breit aus, an einem Ende früher als am anderen.
        gipfel = zufall.uniform(0.2, 0.6)
        kraft = np.clip(np.where(anteil < gipfel, anteil / gipfel, (1 - anteil) / (1 - gipfel)), 0, 1)
        kraft = kraft * kraft * (3 - 2 * kraft)
        b = breit * (1.5 - 0.6 * kraft)
        x = quer / b
        x = x / np.where(x > 0, 1 + schief, 1 - schief)  # eine Flanke ist steiler
        neu = tief * kraft * (np.exp(-(x**2)) - 0.25 * np.exp(-((np.abs(x) - 1.9) ** 2)))
        hoehe += neu * (beste < (6 * breit) ** 2)
    return hoehe


def falten(ort: np.ndarray, normale: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Lässt einen zu weiten Pullover auf den Körper fallen. Ergebnis: seine Höhe über dem Netz je Bildpunkt."""
    zufall = np.random.default_rng(FALTENWURF)

    def feld(quer, hoch):
        """Zufallsfeld mit Flecken dieser Größe, in Teilen des Umfangs und der Höhe. Mittel 0, Streuung 1."""
        w = zufall.normal(size=(192, 3 * 384)).astype(np.float32)
        w[:, :384] = w[:, 768:] = w[:, 384:768]
        w = cv2.GaussianBlur(w, (0, 0), quer * 384, sigmaY=hoch * 192)[:, 384:768]
        return (w - w.mean()) / w.std()

    # Meist liegt der Stoff glatt an, nur an wenigen Stellen ist er zu weit, mal schmal, mal breit. Wäre er überall gleich weit,
    # fiele er in gleichmäßige Wellen wie ein Vorhang.
    weit = 0.03 * np.clip(feld(0.035, 0.10) - 0.8, 0, 1.5) + 0.03 * np.clip(feld(0.016, 0.07) - 1.0, 0, 1.5) + 0.002
    lang = 0.03 * np.clip(feld(0.04, 0.05) - 0.8, 0, 1.5)
    # Der Pullover sitzt nie ganz gerade: Hier und da ist er verzogen, dann laufen die Falten schräg.
    schief = 0.010 * feld(0.05, 0.14)
    steif = np.exp(0.7 * feld(0.03, 0.08))
    hohl = np.clip(1 + 0.7 * feld(0.04, 0.10), 0, 2.5)
    verrutscht = 0.006 * np.stack([feld(0.045, 0.12), feld(0.045, 0.12)], -1)

    x = None
    for stufe, (b, runden) in enumerate(((384, 500), (768, 250))):
        h = b // 2

        def gross(f, b=b, h=h):
            return cv2.resize(f, (b, h), interpolation=cv2.INTER_LINEAR)

        # Weichgezeichnet, sonst drückten sich die Dreiecke des Netzes durch.
        grund, n = (rundum_weich(cv2.resize(f, (b, h), interpolation=cv2.INTER_AREA), b / 100).astype(np.float64) for f in (ort, normale))
        n /= np.linalg.norm(n, axis=-1, keepdims=True)
        hoehe = cv2.resize(v, (b, h), interpolation=cv2.INTER_AREA)
        # Der Kragen sitzt fest. Quer ist der Stoff weiter als der Körper, das Bündchen zieht ihn an der Naht zusammen.
        fest = np.clip((hoehe - NAHT + 0.012) / 0.012, 0, 1).astype(np.float64)
        frei = np.clip((NAHT - hoehe) / 0.06, 0, 1)
        if x is None:
            wurf = faltenwurf(zufall, grund, n, hoehe)
        # In den eigenen Falten liegt der Stoff ohne Spannung.
        genaeht = grund + (cv2.resize(wurf, (b, h), interpolation=cv2.INTER_CUBIC) * frei)[..., None] * n
        laengen = np.zeros((6, h, b))
        unten = np.clip((NAHT - 0.05 - hoehe) / 0.15, 0, 1)  # gleich unter der Naht hält das Bündchen den Stoff glatt
        for z, (di, dj) in enumerate(((0, 1), (1, 0), (1, 1), (1, -1), (0, 2), (2, 0))):
            weg = np.roll(genaeht, (-di, -dj), (0, 1)) - genaeht
            quer, laengs = 1 + unten * gross(weit), 1 + frei * gross(lang)
            schraeg = (quer + laengs) / 2 + dj * frei * gross(schief)
            laengen[z] = np.linalg.norm(weg, axis=-1) * (quer if di == 0 else laengs if dj == 0 else schraeg)
        # Unter dem Schlüsselbein ist der Körper hohl, der Stoff spannt darüber. Das Gewicht der Ärmel zieht ihn zu den Achseln.
        koerper = grund - 0.004 * (unten * gross(hohl))[..., None] * n
        zug = np.zeros_like(grund)
        for seite, kraft in ((-1, 1.0), (1, 0.8)):
            achsel = np.exp(-((grund - (0.86 * seite, -1.30, -0.32)) ** 2).sum(-1) / (2 * 0.07**2))
            zug += kraft * achsel[..., None] * (0.075 * seite, -0.075, -0.02)
            fest = np.maximum(fest, np.clip(2 * achsel - 0.6, 0, 1))
        if x is None:
            rauh = cv2.GaussianBlur(zufall.normal(size=(h, b)), (0, 0), 2.5)
            abstand = 0.001 * rauh / rauh.std() * frei + wurf * frei
            um_hals = np.roll(grund, -1, 1) - np.roll(grund, 1, 1)
            um_hals /= np.linalg.norm(um_hals, axis=-1, keepdims=True)
            zug += (gross(verrutscht)[..., :1] * um_hals + gross(verrutscht)[..., 1:] * np.cross(n, um_hals)) * frei[..., None]
        else:
            abstand = cv2.resize(((x - vorher) * vorher_n).sum(-1), (b, h), interpolation=cv2.INTER_CUBIC)
            seitlich = cv2.resize(x - vorher - ((x - vorher) * vorher_n).sum(-1, keepdims=True) * vorher_n, (b, h), interpolation=cv2.INTER_CUBIC)
        start = grund + abstand[..., None] * n + (zug if x is None else seitlich)
        x = _falle(start, koerper, n, laengen, fest, 2e-6 / 4 ** stufe, runden, 2.0 * gross(steif).astype(np.float64))
        vorher, vorher_n = grund, n
    # Höhe über dem Netz dort, wo der Stoff jetzt liegt
    hoehe = ((x - grund) * n).sum(-1)
    return cv2.resize(cv2.GaussianBlur(hoehe.astype(np.float32), (0, 0), 1.0), (BREIT, HOCH), interpolation=cv2.INTER_CUBIC)


def rauschen(rng, a: np.ndarray, b: np.ndarray, breite: float, hoehe: float) -> np.ndarray:
    """Glattes Zufallsfeld mit Flecken der gegebenen Größe, Mittel 0, Streuung 1."""
    feld = rng.normal(size=(1024, 1024)).astype(np.float32)
    w = map_coordinates(feld, [b / hoehe % 1024, a / breite % 1024], order=2, mode="grid-wrap")
    return w / w.std()


def masche(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Höhe einer glatten Rechtsmasche: zwei schräge Schenkel, die ein V bilden. x und y zählen Maschen."""
    s = np.abs((x % 1) - 0.5)  # 0 in der Mitte der Masche, 0,5 am Rand
    quer = (s - 0.25) / 0.25
    laengs = (y - 1.1 * s) % 1  # die Schenkel laufen nach oben auseinander
    faden = np.sqrt(np.clip(1 - quer**2, 0, 1))
    return faden * (0.62 + 0.38 * np.sin(np.pi * laengs) ** 0.7)


def weich(von: float, bis: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - von) / (bis - von), 0, 1)
    return t * t * (3 - 2 * t)


def fasern(rng, form, ab, gewicht, anzahl: int, lang: tuple[float, float], wirr: float) -> np.ndarray:
    """Kurze, leicht gebogene Härchen, dicht wie `gewicht`. `ab` sind die Koordinaten im Stoff."""
    h, b = form
    x, y = rng.integers(2, b - 2, anzahl), rng.integers(2, h - 2, anzahl)
    da = np.stack([(ab[y, x + 1] - ab[y, x - 1]) / 2, (ab[y + 1, x] - ab[y - 1, x]) / 2], -1)  # Stoffweg je Bildpunkt
    det = np.linalg.det(da)
    flaeche = np.abs(det)
    gut = (flaeche > 1e-9) & (flaeche < 4e-5) & (rng.random(anzahl) < gewicht[y, x] * np.minimum(1, flaeche / 1.2e-5))
    x, y, um = x[gut], y[gut], np.linalg.inv(da[gut])
    n = len(x)
    winkel = rng.normal(0, wirr, n) + rng.choice([0, np.pi], n)
    biegung = rng.normal(0, 1.4, n)
    laenge = rng.uniform(*lang, n)
    bahn = np.zeros((n, 6, 2))
    for k in range(1, 6):
        w = winkel + biegung * k / 5
        bahn[:, k] = bahn[:, k - 1] + (laenge / 5)[:, None] * np.c_[np.cos(w), np.sin(w)]
    nah = np.abs(um).sum((1, 2)) * lang[1] < 60  # an den Nähten springt der Schnitt
    bahn, um, x, y = bahn[nah], um[nah], x[nah], y[nah]
    punkte = np.einsum("nij,nkj->nki", um, bahn) + np.c_[x, y][:, None]
    ebene = np.zeros((h, b), np.uint8)
    for art in range(3):  # drei Helligkeiten
        teil = np.zeros((h, b), np.uint8)
        cv2.polylines(teil, list(np.round(punkte[art::3] * 16).astype(np.int32)), False, 110 + 70 * art, 1, cv2.LINE_AA, 4)
        ebene = np.maximum(ebene, teil)
    return ebene.astype(np.float32) / 255


def main(ordner: Path) -> None:
    orte, ecken, normalen, dreiecke, stelle = lies_netz(ordner)
    uv = streifen(orte, ecken, dreiecke)
    v_ecke = uv[:, 1].copy()
    uv = np.c_[np.interp(uv[:, 0], *WARP_U), np.interp(uv[:, 1], *WARP_V)]

    # Vorderteil, Rückenteil und Ärmel, jedes flach zugeschnitten. Die Schulternaht liegt oben auf der Schulter.
    koerper = v_ecke[dreiecke].min(1) < 0.8
    z = orte[dreiecke][:, :, 2]
    vorn = flach(orte, dreiecke[koerper & (z.max(1) > -0.74)], np.array([0, -1.0, 0.9]))
    hinten = flach(orte, dreiecke[koerper & (z.min(1) < -0.56)], np.array([0, -1.0, -0.9]))
    felder = karte(uv, dreiecke, np.c_[orte, normalen, v_ecke, vorn, hinten], BREIT, HOCH)
    ort, normale, v = felder[..., :3], felder[..., 3:6], felder[..., 6]
    leer = np.linalg.norm(normale, axis=-1) < 0.1
    for _ in range(3):  # Bildpunkte neben dem Netz bekommen den Wert daneben
        felder[leer] = cv2.dilate(felder, np.ones((3, 3)))[leer]
    rng = np.random.default_rng(1)

    schulter = ort[..., 2] + 0.66
    aermel = np.abs(ort[..., 0]) - (0.93 + 0.05 * (ort[..., 1] + 1.0))
    ist_aermel = aermel > 0
    ab = np.where((schulter > 0)[..., None], felder[..., 7:9], felder[..., 9:11])
    seite = np.sign(ort[..., 0])
    w = 0.35 * seite  # Ärmel fallen schräg zur Seite
    gedreht = np.stack([np.cos(w) * ab[..., 0] - np.sin(w) * ab[..., 1], np.sin(w) * ab[..., 0] + np.cos(w) * ab[..., 1]], -1)
    ab = np.where(ist_aermel[..., None], gedreht + 7, ab).astype(np.float32)
    a, b = ab[..., 0], ab[..., 1]

    # Bündchen: Rippen quer zum Rand, ihr Abstand ist rundum gleich und ihre Zahl ganz.
    zeile = int(np.interp(0.78, *WARP_V) * HOCH)
    ring = np.r_[0, np.cumsum(np.linalg.norm(np.diff(ort[zeile], axis=0), axis=1))]
    rippen = round(ring[-1] / RIPPE)
    quer = np.tile((ring / ring[-1] * rippen).astype(np.float32), (HOCH, 1))
    laengs = (v * 0.84).astype(np.float32)
    quer += 0.07 * rauschen(rng, quer * RIPPE, laengs, 0.05, 0.06)  # keine Rippe ist ganz gerade

    # Glatte Maschen, leicht ungleichmäßig
    ma = a / MASCHE[0] + 0.16 * rauschen(rng, a, b, 0.018, 0.03) + 0.07 * rauschen(rng, a, b, 0.005, 0.005)
    mb = b / MASCHE[1] + 0.16 * rauschen(rng, a, b, 0.03, 0.018) + 0.07 * rauschen(rng, a, b, 0.005, 0.005)
    hoch_glatt = masche(ma, mb) * 0.0011 * (1 + 0.18 * rauschen(rng, a, b, 0.006, 0.0046))
    # Jede Rippe ist eine Säule aus Maschen, dazwischen liegt eine tiefe Rinne.
    rq = quer % 1
    saeule = np.clip(1 - np.abs((rq - 0.5) / 0.5) ** 2.6, 0, 1) ** 0.8
    saeule *= 1 + 0.10 * rauschen(rng, np.floor(quer), laengs, 0.7, 0.03)  # manche Rippe liegt tiefer
    rm = laengs / (MASCHE[1] * 1.05) + 0.2 * rauschen(rng, quer, laengs, 1, 0.02)
    hoch_rippe = 0.0021 * saeule + 0.0010 * masche((rq - 0.5) / 0.8 + 0.5, rm) * saeule

    band = weich(NAHT - 0.004, NAHT + 0.004, v)
    hoehe = hoch_glatt * (1 - band) + hoch_rippe * band
    farbig = masche(ma, mb) * (1 - band) + (0.58 + 0.42 * saeule) * (0.7 + 0.3 * masche((rq - 0.5) / 0.8 + 0.5, rm)) * band

    # Nähte: eine Rinne, daneben wölbt sich die Nahtzugabe. Unter dem Bündchen liegen zwei Steppnähte.
    unter = (NAHT - v) * 0.98  # Abstand von der Naht nach unten
    schulter_ab = np.where(v < NAHT, schulter, 1.0)
    schatten = np.ones_like(hoehe)
    wellig = 1 + 0.35 * rauschen(rng, quer * RIPPE, laengs, 0.02, 1)
    hoehe += 0.0035 * wellig * np.exp(-(((unter - 0.013) / 0.012) ** 2)) - 0.003 * np.exp(-((unter / 0.0035) ** 2))
    schatten *= 1 - 0.26 * np.exp(-(((unter + 0.0005) / 0.0036) ** 2)) - 0.12 * np.exp(-((unter / 0.012) ** 2))
    # Das Bündchen ist doppelt gelegt und deshalb rund wie ein flaches Polster.
    hoehe += 0.011 * band * np.clip(1 - np.abs((v - 0.775) / 0.078) ** 3, 0, 1)
    for d in (schulter_ab, np.where(v < NAHT, aermel, 1.0)):
        hoehe += 0.0022 * np.exp(-(((d - 0.012) / 0.009) ** 2)) - 0.0028 * np.exp(-((d / 0.003) ** 2))
        schatten *= 1 - 0.28 * np.exp(-((d / 0.0035) ** 2))
    stich = 0.0165
    faden = np.zeros_like(hoehe)
    for abstand in (0.0085, 0.0235):
        lauf = (quer * RIPPE / stich + 0.03 * rauschen(rng, quer, laengs, 3, 1)) % 1
        im = np.clip(1 - ((lauf - 0.5) / 0.42) ** 2, 0, 1)
        dick = np.sqrt(np.clip(1 - ((unter - abstand) / 0.0019) ** 2, 0, 1)) * np.sqrt(im)
        faden = np.maximum(faden, dick)
        # Der Faden drückt sich ein, an den Einstichen am tiefsten.
        mulde = np.exp(-(((unter - abstand) / 0.0042) ** 2))
        hoehe -= mulde * (0.0014 + 0.0012 * (1 - im))
        schatten *= 1 - mulde * (0.14 + 0.24 * (1 - im)) * (1 - dick)
    hoehe += 0.0016 * faden

    print("Falten …")
    fall = falten(ort, normale, v)
    grob = cv2.GaussianBlur(fall, (0, 0), 24)
    mulden = np.clip((grob - fall) / 0.012, -0.5, 1)
    falten_schatten = np.clip(1 - 0.35 * mulden, 0.55, 1.08)

    # Meliert: Jeder Faden ist aus hellen und dunklen Fasern gesponnen, seine Farbe wechselt entlang der Reihe.
    reihe = np.floor(mb) + 0.5
    faden_a = rauschen(rng, ma, reihe, 2.2, 0.7) * 0.55 + rauschen(rng, ma, reihe, 0.7, 0.7) * 0.65 + rauschen(rng, ma, mb, 0.35, 0.35) * 0.5
    faden_r = rauschen(rng, quer * 2, laengs / 0.007, 1, 1) * 0.5 + rauschen(rng, quer * 5, laengs / 0.0035, 1, 1) * 0.6
    ton = faden_a * (1 - band) + faden_r * band
    ton = np.where(ton < 0, 1.25 * ton, 0.8 * ton) * (1 - 0.25 * band)  # die dunklen Fasern fallen stärker auf
    wolke = rauschen(rng, a, b, 0.05, 0.05) * 0.5 + rauschen(rng, a, b, 0.15, 0.12) * 0.5
    stoff_ab = np.where((v > NAHT)[..., None], np.stack([quer * RIPPE, laengs], -1), ab).astype(np.float32)
    ueberall = np.ones_like(hoehe)
    hell = fasern(rng, (HOCH, BREIT), stoff_ab, ueberall, 1_800_000, (0.004, 0.014), 0.8)
    dunkel = fasern(rng, (HOCH, BREIT), stoff_ab, ueberall, 1_600_000, (0.004, 0.013), 0.6)

    albedo = 0.345 * np.exp(0.17 * ton + 0.035 * wolke)
    albedo *= 0.52 + 0.48 * np.clip(farbig, 0, 1) ** 0.8
    albedo = albedo * (1 - 0.5 * dunkel) + (0.66 - albedo) * 0.42 * hell * (0.4 + 0.6 * np.clip(farbig, 0, 1))
    albedo = albedo * (1 - faden * 0.85) + 0.43 * faden * 0.85 * (0.85 + 0.15 * np.cos(2 * np.pi * (quer * RIPPE / 0.0028 + unter / 0.003)))
    albedo *= schatten
    # Innen im Kragen kommt kaum Licht an.
    albedo *= 1 - 0.55 * weich(KANTE + 0.02, 0.97, v)
    hoehe += 0.0005 * hell

    gesamt = (hoehe + fall).astype(np.float32)
    # Steigung je Länge auf dem Stoff, in Richtung der Textur. Der Shader rechnet mit denselben Achsen.
    def steigung(feld, achse):
        weg = np.linalg.norm(np.gradient(ort, axis=achse), axis=-1)
        weg = cv2.GaussianBlur(np.maximum(weg, 1e-5), (0, 0), 3)
        return np.gradient(feld, axis=achse) / weg

    relief = np.stack([steigung(gesamt, achse) for achse in (1, 0)], -1)
    farbe = np.sqrt(albedo.clip(0, 1))[..., None] * np.array([1.006, 1.0, 0.992])
    farbe = (farbe.clip(0, 1) * 255).round().astype(np.uint8)
    rot_gruen = (relief / STEIGUNG * 0.5 + 0.5).clip(0, 1)
    blau = (falten_schatten / 1.1).clip(0, 1)[..., None]
    relief = (np.concatenate([rot_gruen, blau], -1) * 255).round().astype(np.uint8)
    for name, bild, guete in (("shirt_grey", farbe, 88), ("shirt_relief", relief, 90)):
        cv2.imwrite(str(ordner / "texturen" / f"{name}.webp"), bild[::-1, :, ::-1], [cv2.IMWRITE_WEBP_QUALITY, guete])

    roh = bytearray((ordner / "modelle.bin").read_bytes())
    neu = uv.astype("<f4").tobytes()
    roh[stelle:stelle + len(neu)] = neu
    (ordner / "modelle.bin").write_bytes(roh)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
