"""Erzeugt die Texturebenen für Alter, Sommersprossen, Muttermale, Narbe, Bart und graues Haar.

Aufruf:  python tools/haut_ebenen.py web/public/assets        (braucht numpy, pillow, opencv, scipy und mediapipe)

Die Falten stammen aus zwei Bildern des Bildmodells (tools/vorlagen), einer alten Frau und einem alten Mann. Sie werden an
den Landmarken auf das 3D-Gesicht gezogen, auf seine Textur zurückgeworfen und auf den Unterschied zur glatten Haut
reduziert. Alles andere entsteht hier aus festen Zufallszahlen.

  skin_age_female, skin_age_male               für die Mischung "hard-light", mittleres Grau ändert nichts
  skin_freckles, skin_moles, skin_scar         zum Multiplizieren
  bartform                                     rot: wie dicht der Bart wächst, grün: ab welcher Bartform
  hair_grey                                    graues Haar
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

HIER = Path(__file__).resolve().parent
sys.path.insert(0, str(HIER.parent / "server"))
KANTE = 1000
PORTRAET = (512, 640)


def weich(von, bis, x):
    t = np.clip((x - von) / (bis - von), 0, 1)
    return t * t * (3 - 2 * t)


class Gesicht:
    """Das Gesichtsnetz aus modelle.json und modelle.bin."""

    def __init__(self, assets: Path):
        a = json.loads((assets / "modelle.json").read_text())["face"]
        daten = (assets / "modelle.bin").read_bytes()

        def lies(typ, ort, anzahl):
            return np.frombuffer(daten, typ, anzahl, ort)

        self.punkte = lies("<f4", a["position"], a["punkte"] * 3).reshape(-1, 3).astype(float)
        self.ecken = lies("<u2", a["eckpunkt"], a["ecken"])
        self.uv = lies("<f4", a["uv"], a["ecken"] * 2).reshape(-1, 2)
        self.dreiecke = lies("<u2", a["index"], a["indizes"]).reshape(-1, 3)
        m = next(m for m in a["morphs"] if m["name"] == "male")
        self.mann = np.zeros_like(self.punkte)
        self.mann[lies("<u2", m["punkte"], m["anzahl"])] = lies("<i2", m["deltas"], m["anzahl"] * 3).reshape(-1, 3) * m["skala"]

    def karte(self, werte: np.ndarray) -> np.ndarray:
        """Verteilt Werte der Ecken auf die Punkte der Textur. Wo kein Gesicht ist, steht NaN."""
        bild = np.full((KANTE, KANTE, werte.shape[1]), np.nan, np.float32)
        orte = np.c_[self.uv[:, 0], 1 - self.uv[:, 1]] * KANTE
        for d in self.dreiecke:
            a, b, c = orte[d]
            x0, y0 = np.maximum(0, np.floor(np.min([a, b, c], 0))).astype(int)
            x1, y1 = np.minimum(KANTE - 1, np.ceil(np.max([a, b, c], 0))).astype(int)
            det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
            if x1 < x0 or y1 < y0 or abs(det) < 1e-9:
                continue
            x, y = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
            s = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / det
            t = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / det
            anteile = np.stack([1 - s - t, s, t], -1)
            innen = anteile.min(-1) > -0.02
            bild[y0:y1 + 1, x0:x1 + 1][innen] = (anteile @ werte[d])[innen]
        return bild

    def im_portraet(self, punkte: np.ndarray) -> np.ndarray:
        """Ort jeder Ecke im Porträt von vorn und wie frontal die Haut dort ist, siehe FRONTAL in szene.ts."""
        p = punkte[self.ecken] * 100
        b, h = PORTRAET
        vorn = np.array([0, -8, -1000]) / np.hypot(8, 1000)
        rechts = np.array([1, 0, 0])
        oben = np.cross(rechts, vorn)
        d = p - [0, 0, 1000]
        weite = (d @ vorn) * np.tan(np.radians(7.4 / 2))
        normale = np.zeros_like(p)
        a, e, f = (p[self.dreiecke[:, k]] for k in range(3))
        for k in range(3):
            np.add.at(normale, self.dreiecke[:, k], np.cross(e - a, f - a))
        frontal = normale[:, 2] / np.maximum(np.linalg.norm(normale, axis=1), 1e-9)
        return np.c_[(d @ rechts / weite + 1) / 2 * b, (1 - d @ oben / weite * b / h) / 2 * h, frontal]


def form(assets: Path, name: str) -> np.ndarray:
    """Deckung einer vorhandenen Texturebene."""
    return np.array(Image.open(assets / "texturen" / f"{name}.webp").convert("RGBA").resize((KANTE, KANTE)))[..., 3] / 255


def verschwimme(bild: np.ndarray, weite: float) -> np.ndarray:
    return cv2.GaussianBlur(bild.astype(np.float32), (0, 0), weite)


def falten(gesicht: Gesicht, assets: Path, geschlecht: str, ort: np.ndarray) -> np.ndarray:
    import angleichen

    punkte = gesicht.punkte + (gesicht.mann if geschlecht == "male" else 0)
    ki = Image.open(HIER / "vorlagen" / f"alt_{geschlecht}.webp").convert("RGB").resize(PORTRAET)
    rendering = Image.open(HIER / "vorlagen" / f"rendering_{geschlecht}.webp").convert("RGB").resize(PORTRAET)
    finde = angleichen.Landmarken()
    von, nach = finde(ki), finde(rendering)
    auswahl = np.arange(0, 468, 3)  # genug für eine weiche Verzerrung
    ki, = angleichen.verzerre([ki], von[auswahl], nach[auswahl], np.zeros((0, 2)))
    hell = np.array(ki).astype(np.float32).mean(-1) + 4

    karte = gesicht.karte(gesicht.im_portraet(punkte))
    x, y, frontal = np.moveaxis(np.nan_to_num(karte, nan=-1), -1, 0)
    # Augen, Brauen und Lippen des 3D-Modells behalten ihre eigene Farbe.
    maske = np.ones((KANTE, KANTE), np.float32)
    px, py, pz = np.moveaxis(np.nan_to_num(ort, nan=9), -1, 0)
    lippen = verschwimme(form(assets, "skin_lipstick") > 0.15, 5)
    brauen = verschwimme(form(assets, "eyebrows_black_thick") > 0.1, 7)
    haare = verschwimme(form(assets, "hair_black") > 0.05, 14)
    auge = np.hypot((np.abs(px) - 0.19) / 0.095, (py - 0.045) / 0.045)
    nasenloch = np.hypot((np.abs(px) - 0.045) / 0.05, (py + 0.23) / 0.03)
    maske *= (1 - weich(0.02, 0.5, lippen)) * (1 - 0.85 * weich(0.05, 0.6, brauen)) * (1 - weich(0.02, 0.35, haare))
    maske *= weich(0.95, 1.35, auge) * weich(0.9, 1.6, nasenloch) * weich(0.25, 0.6, frontal) * weich(-0.8, -0.68, py)
    maske *= np.where(py > -0.45, 1 - weich(0.34, 0.37, np.abs(px)), 1)  # ohne Ohren
    # Zu den Schläfen hin und mitten auf der Wange zeigen die Bilder Schatten und Dellen statt Falten.
    maske *= np.where(py > 0.06, 1 - weich(0.26, 0.33, np.abs(px)), 1)
    maske *= 1 - 0.85 * np.exp(-(((np.abs(px) - 0.235) / 0.07) ** 2 + ((py + 0.115) / 0.055) ** 2) ** 2)

    # Falten zwischen den Brauen sähen nach Stirnrunzeln aus, das Gesicht soll aber entspannt sein.
    maske *= 1 - np.exp(-((px / 0.12) ** 2 + ((py - 0.14) / 0.12) ** 2) ** 2)

    # Verhältnis zur geglätteten Helligkeit: übrig bleiben Falten und Tränensäcke, nicht die Beleuchtung des Bildes.
    grob = verschwimme(hell, 20)
    verhaeltnis = np.clip(hell / grob, 0.25, 1.8)
    bild = cv2.remap(verhaeltnis, x.astype(np.float32) - 0.5, y.astype(np.float32) - 0.5, cv2.INTER_CUBIC)
    # Die im Bild linke Hälfte zählt auf beiden Seiten am meisten, die rechte liegt im Schatten und hat Flecken statt Falten.
    gespiegelt = bild[:, ::-1]
    links = np.arange(KANTE) < KANTE / 2
    anteil = np.where(links, 0.8, 0.2)
    bild = bild * anteil + gespiegelt * (1 - anteil)
    # Gedämpft, denn das Bildmodell verstärkt dunkle Falten noch.
    bild = 1 + (np.clip(bild, 0.01, None) ** 0.62 - 1) * maske
    # hard-light: unter der Hälfte wird multipliziert, darüber aufgehellt
    return np.clip(np.where(bild < 1, bild / 2, 0.5 + (bild - 1) * 0.45), 0, 1)


def flecken(ort: np.ndarray, zufall: np.random.Generator, anzahl: int, groesse, dichte, staerke) -> np.ndarray:
    """Runde Flecken auf der Haut. `dichte` sagt je Ort, wie wahrscheinlich einer ist. Ergebnis: Deckung von 0 bis 1."""
    x, y, z = np.moveaxis(ort, -1, 0)
    chance = np.where(np.isnan(x), 0, dichte(np.nan_to_num(x), np.nan_to_num(y), np.nan_to_num(z)))
    stellen = zufall.choice(KANTE * KANTE, anzahl, p=chance.ravel() / chance.sum())
    bild = np.zeros((KANTE, KANTE), np.float32)
    for s in stellen:
        zeile, spalte = divmod(int(s), KANTE)
        r = groesse(zufall)
        n = int(4 * r + 2)
        a, b = max(0, zeile - n), max(0, spalte - n)
        jj, ii = np.mgrid[a:min(KANTE, zeile + n + 1), b:min(KANTE, spalte + n + 1)].astype(np.float32)
        winkel, lang = zufall.uniform(0, np.pi), zufall.uniform(1, 1.35)
        u = (ii - spalte) * np.cos(winkel) + (jj - zeile) * np.sin(winkel)
        v = (jj - zeile) * np.cos(winkel) - (ii - spalte) * np.sin(winkel)
        fleck = staerke(zufall) * (1 - weich(0.6, 1.3, np.hypot(u / lang, v * lang) / r))
        teil = bild[a:a + jj.shape[0], b:b + jj.shape[1]]
        np.maximum(teil, fleck, out=teil)
    return bild


def getoent(deckung: np.ndarray, farbe) -> np.ndarray:
    """Weiß, wo nichts ist, sonst die Farbe zum Multiplizieren."""
    return 1 - deckung[..., None] * (1 - np.array(farbe, np.float32))


def im_gesicht(x, y, z):
    return weich(-0.62, -0.5, y) * weich(-0.35, -0.15, z) * (1 - weich(0.4, 0.55, y))


def ohne_augen_und_mund(x, y):
    auge = weich(0.9, 1.3, np.hypot((np.abs(x) - 0.19) / 0.1, (y - 0.045) / 0.05))
    return auge * weich(0.9, 1.2, np.hypot(x / 0.18, (y + 0.355) / 0.075))


def sommersprossen(ort):
    def dichte(x, y, z):
        wange = np.exp(-(((np.abs(x) - 0.17) / 0.12) ** 2 + ((y + 0.1) / 0.1) ** 2))
        nase = np.exp(-((x / 0.09) ** 2 + ((y + 0.06) / 0.09) ** 2))
        stirn = 0.22 * np.exp(-((x / 0.25) ** 2 + ((y - 0.28) / 0.12) ** 2))
        return (wange + 0.9 * nase + stirn + 0.07) * im_gesicht(x, y, z) * ohne_augen_und_mund(x, y)

    zufall = np.random.default_rng(5)
    viele = flecken(ort, zufall, 1100, lambda r: r.uniform(0.9, 1.6) * r.uniform(0.9, 1.3), dichte, lambda r: r.uniform(0.2, 0.75))
    return getoent(verschwimme(viele, 0.5), (0.76, 0.46, 0.27))


def muttermale(ort):
    def dichte(x, y, z):
        return im_gesicht(x, y, z) * ohne_augen_und_mund(x, y) * weich(0.07, 0.12, np.abs(x))

    bild = flecken(ort, np.random.default_rng(21), 11, lambda r: r.uniform(2.2, 4.6), dichte, lambda r: r.uniform(0.75, 1))
    return getoent(verschwimme(bild, 0.6), (0.30, 0.17, 0.12))


def narbe(ort):
    """Eine lange Narbe über die im Bild rechte Wange, schmal und leicht gerötet."""
    x, y, z = np.moveaxis(np.nan_to_num(ort, nan=9), -1, 0)
    a, b = np.array([0.215, -0.06]), np.array([0.255, -0.36])
    richtung = (b - a) / np.linalg.norm(b - a)
    entlang = ((x - a[0]) * richtung[0] + (y - a[1]) * richtung[1]) / np.linalg.norm(b - a)
    quer = (x - a[0]) * richtung[1] - (y - a[1]) * richtung[0]
    quer = quer + 0.007 * np.sin(entlang * 4) + 0.0025 * np.sin(entlang * 13 + 1) + 0.0012 * np.sin(entlang * 31)
    lang = weich(0, 0.25, entlang) * (1 - weich(0.75, 1, entlang)) * ((z > -0.3) & (z < 1))
    dick = (0.7 + 0.2 * np.sin(entlang * 9 + 1) + 0.12 * np.sin(entlang * 23)) * (0.45 + 0.55 * lang)
    strich = np.exp(-(quer / (0.0058 * dick)) ** 2) * lang
    # Zum Multiplizieren: ein schmaler, unregelmäßiger Strich. Nach außen läuft die Rötung aus.
    rot = np.clip((0.7 + 0.15 * np.sin(entlang * 17)) * strich + 0.2 * np.exp(-(quer / 0.015) ** 2) * lang, 0, 1)
    return getoent(verschwimme(rot, 0.5), (0.74, 0.5, 0.47))


def bartform(ort, assets):
    x, y, z = np.moveaxis(np.nan_to_num(ort, nan=9), -1, 0)
    ax = np.abs(x)
    lippen = verschwimme(form(assets, "skin_lipstick") > 0.1, 3)
    # Obere Grenze: von den Koteletten vor dem Ohr in einem Bogen über die Wange zum Mundwinkel, unter der Nase bis zu ihr.
    wange = np.interp(ax, [0, 0.10, 0.15, 0.20, 0.27, 0.33, 0.36, 0.40], [-0.245, -0.25, -0.275, -0.26, -0.215, -0.13, 0.06, 0.08])
    dicht = weich(0, 0.035, wange - y) * (1 - weich(0.05, 0.4, lippen)) * weich(-0.73, -0.59, y)
    dicht *= weich(-0.42, -0.30, z)  # vor dem Ohr ist Schluss, am Hals weiter hinten auch
    dicht *= 1 - 0.75 * np.exp(-((ax / 0.018) ** 2 + ((y + 0.265) / 0.03) ** 2))  # Rinne unter der Nase
    dicht *= 1 - 0.8 * weich(0.035, 0.07, ax) * (1 - weich(0.075, 0.12, ax)) * weich(-0.47, -0.45, y) * (1 - weich(-0.43, -0.42, y))
    oben = y > -0.335 - 0.15 * np.maximum(0, ax - 0.13)
    kinn = np.clip(0.2 + 0.32 * np.hypot(ax / 0.17, np.minimum(0, y + 0.6) / 0.1), 0.2, 1)
    ab = np.where(oben & (ax < 0.165), 0.0, np.where(ax < 0.17, kinn, np.clip(0.55 + 2.0 * (ax - 0.17), 0.55, 0.92)))
    ab = np.where(oben & (ax >= 0.165), np.clip(0.6 + 3 * (ax - 0.165), 0.6, 0.92), ab)
    ab = np.where(y < -0.62, np.maximum(ab, 0.7), ab)
    return np.stack([dicht, verschwimme(ab, 3), np.zeros_like(ab)], -1)


def speichere(bild: np.ndarray, pfad: Path, **mehr) -> None:
    rgb = (np.clip(bild, 0, 1) * 255).round().astype(np.uint8)
    if rgb.ndim == 2:
        rgb = np.repeat(rgb[..., None], 3, -1)
    Image.fromarray(rgb).save(pfad, **({"quality": 88, "method": 6} | mehr))


def main(assets: Path) -> None:
    ziel = assets / "texturen"
    gesicht = Gesicht(assets)
    ort = gesicht.karte(gesicht.punkte[gesicht.ecken])
    for geschlecht in ("female", "male"):
        speichere(falten(gesicht, assets, geschlecht, ort), ziel / f"skin_age_{geschlecht}.webp")
    speichere(sommersprossen(ort), ziel / "skin_freckles.webp")
    speichere(muttermale(ort), ziel / "skin_moles.webp")
    speichere(narbe(ort), ziel / "skin_scar.webp")
    bart = cv2.resize(bartform(ort, assets).astype(np.float32), (KANTE // 2, KANTE // 2), interpolation=cv2.INTER_AREA)
    speichere(bart, ziel / "bartform.webp", lossless=True)

    haar = np.array(Image.open(ziel / "hair_brightblonde.webp").convert("RGBA")).astype(np.float32) / 255
    grau = haar[..., :3].mean(-1, keepdims=True)
    haar[..., :3] = np.clip((grau - 0.5) * 1.1 + 0.5, 0, 1) * np.array([1.0, 0.99, 0.97])
    speichere(haar, ziel / "hair_grey.webp")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
