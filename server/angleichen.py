"""Gleicht das KI-Gesicht dort an das Rendering an, wo das Bildmodell eigene Wege geht.

Mund: Das Modell zieht sehr schmale und sehr breite Münder zum üblichen Mund zurück. Deshalb bekommt es eine
Vorlage mit üblicher Breite, und danach werden die Lippen weich auf ihren Platz im Rendering verschoben.
Umriss: Echte Haare enden nicht dort, wo die Strähnen des 3D-Modells enden. Der Kopf wird deshalb aus dem fertigen Bild
freigestellt.

Herleitung und Messwerte: experimente/regler-test auf dem Branch des Regler-Tests.
"""

from __future__ import annotations

import hashlib
import urllib.request
from pathlib import Path

import cv2
import mediapipe as mp
import numpy as np
from mediapipe.tasks.python import BaseOptions, vision
from PIL import Image
from scipy.interpolate import RBFInterpolator

MODELL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
PRUEFSUMME = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"
ABLAGE = Path.home() / ".cache" / "facemaker" / "face_landmarker.task"

# Nummern der MediaPipe-Landmarken
MUNDWINKEL = [61, 291]
SCHLAEFEN = [234, 454]
AUSSEN = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 185, 40, 39, 37, 0, 267, 269, 270, 409]
INNEN_OBEN = [191, 80, 81, 82, 13, 312, 311, 310, 415]
INNEN_UNTEN = [95, 88, 178, 87, 14, 317, 402, 318, 324]  # jeweils gegenüber von INNEN_OBEN
MUNDHOEHLE = [78, *INNEN_OBEN, 308, *reversed(INNEN_UNTEN)]
LIPPEN = AUSSEN + [78, 308] + INNEN_OBEN + INNEN_UNTEN
NASE = 1
OVAL = [
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
    152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]
# Umriss, Nase, Augen, Wangen und Kinn bleiben beim Verschieben der Lippen an ihrem Platz.
FEST = OVAL + [1, 2, 98, 327, 129, 358, 33, 133, 362, 263, 159, 145, 386, 374, 50, 280, 199]

UEBLICH = (0.36, 0.46)  # Mundbreite zu Gesichtsbreite, die das Bildmodell noch sauber zeichnet

BRAUEN_INNEN = (55, 285)
BARTZONE = [
    132, 58, 172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397, 288, 361, 411, 327, 2, 98, 187]
BRAUEN = ([70, 63, 105, 66, 107, 55, 65, 52, 53, 46], [300, 293, 334, 296, 336, 285, 295, 282, 283, 276])

AUGEN = (
    [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
    [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466])
# Je Zone in `relief`: wie breit ihre Schatten höchstens und mindestens sind und wie viel kräftiger als im Rendering sie gelten
WEITE_UND_KRAFT = {
    "nase": (0.14, 0.02, 1.0), "augen": (0.14, 0.02, 1.3), "wangen": (0.3, 0.02, 1.6), "kinn": (0.2, 0.02, 1.6),
    "nasenfalten": (0.05, 0.004, 1.2)}
# Zonen für `relief`, je Zone eine oder zwei Flächen
RELIEF = {
    "nase": ([168, 193, 417, 245, 465, 129, 358, 98, 327, 2, 1, 49, 279],),
    "augen": ([70, 105, 107, 55, 193, 245, 121, 120, 119, 118, 117, 111, 35], [300, 334, 336, 285, 417, 465, 350, 349, 348, 347, 346, 340, 265]),
    "wangen": ([117, 118, 101, 206, 212, 214, 172, 58, 132, 123], [346, 347, 330, 426, 432, 434, 397, 288, 361, 352]),
    "nasenfalten": ([107, 336, 465, 346, 425, 410, 186, 205, 117, 245],),
    "kinn": ([204, 424, 170, 395, 152, 18],),
}


def _lade_modell() -> bytes:
    if ABLAGE.is_file():
        daten = ABLAGE.read_bytes()
        if hashlib.sha256(daten).hexdigest() == PRUEFSUMME:
            return daten
    with urllib.request.urlopen(MODELL, timeout=60) as antwort:
        daten = antwort.read()
    if hashlib.sha256(daten).hexdigest() != PRUEFSUMME:
        raise RuntimeError("Landmarkenmodell ist beschädigt")
    ABLAGE.parent.mkdir(parents=True, exist_ok=True)
    ABLAGE.write_bytes(daten)
    return daten


class Landmarken:
    """Findet 478 Punkte im Gesicht, in Bildpunkten."""

    def __init__(self):
        # Als Daten statt als Pfad, denn MediaPipe scheitert unter Windows an Umlauten im Pfad.
        basis = BaseOptions(model_asset_buffer=_lade_modell())
        self._finder = vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(base_options=basis))

    def __call__(self, bild: Image.Image) -> np.ndarray | None:
        punkte = np.ascontiguousarray(np.array(bild.convert("RGB")))
        gesichter = self._finder.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=punkte)).face_landmarks
        return np.array([[p.x * bild.width, p.y * bild.height] for p in gesichter[0]]) if gesichter else None


def verzerre(bilder: list[Image.Image], von: np.ndarray, nach: np.ndarray, fest: np.ndarray, raster: int = 8):
    """Bewegt die Punkte `von` nach `nach`, `fest` und der Bildrand bleiben stehen.

    Würde sich das Bild dabei falten, geht es nur einen Teil des Wegs.
    """
    b, h = bilder[0].size
    rand = np.array([[x, y] for x in np.linspace(0, b, 5) for y in np.linspace(0, h, 5) if x in (0, b) or y in (0, h)])
    gx, gy = np.meshgrid(np.arange(0, b + raster, raster), np.arange(0, h + raster, raster))
    gitter = np.c_[gx.ravel(), gy.ravel()]
    for anteil in (1, 0.8, 0.6, 0.4, 0.2):
        ziel = von + anteil * (nach - von)
        stuetzen = np.vstack([ziel, fest, rand])
        weg = np.vstack([von - ziel, np.zeros((len(fest) + len(rand), 2))])
        feld = RBFInterpolator(stuetzen, weg, kernel="thin_plate_spline", smoothing=1.0)(gitter).reshape(*gx.shape, 2)
        dy, dx = np.gradient(feld, raster, axis=(0, 1))
        flaeche = (1 + dx[..., 0]) * (1 + dy[..., 1]) - dx[..., 1] * dy[..., 0]
        if flaeche.min() > 0.15:
            break
    else:
        return list(bilder)
    x, y = np.meshgrid(np.arange(b, dtype=np.float32), np.arange(h, dtype=np.float32))
    feld = cv2.remap(feld.astype(np.float32), x / raster, y / raster, cv2.INTER_LINEAR)
    return [
        Image.fromarray(cv2.remap(
            np.array(bild), x + feld[..., 0], y + feld[..., 1], cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT))
        for bild in bilder]


def frontal(punkte: np.ndarray) -> float:
    """1 von vorn, 0 sobald die Nase den Rand des Gesichts erreicht (etwa 35 Grad), negativ im Profil."""
    links, rechts = punkte[NASE, 0] - punkte[SCHLAEFEN[0], 0], punkte[SCHLAEFEN[1], 0] - punkte[NASE, 0]
    return min(links, rechts) / max(links, rechts, 1)


def ueblicher_mund(bilder: list[Image.Image], punkte: np.ndarray, laecheln: float = 0) -> list[Image.Image]:
    """Bringt in Rendering, Tiefenkarte und Kantenvorlage extrem schmale oder breite Münder vor dem Bildmodell auf eine übliche Breite."""
    if frontal(punkte) < 0.2:  # am Rand des Gesichts würde das die Wange oder das Profil ausbeulen
        return bilder

    def abstand(paar):
        return np.linalg.norm(punkte[paar[0]] - punkte[paar[1]])

    breite = abstand(MUNDWINKEL) / abstand(SCHLAEFEN)
    ziel = min(max(breite, UEBLICH[0]), UEBLICH[1] + 0.1 * laecheln)  # beim Lächeln ist ein breiter Mund üblich
    if abs(ziel - breite) < 0.005:
        return bilder
    mitte = punkte[MUNDWINKEL].mean(0)
    nach = punkte[LIPPEN].copy()
    nach[:, 0] = mitte[0] + (nach[:, 0] - mitte[0]) * ziel / breite
    return verzerre(bilder, punkte[LIPPEN], nach, punkte[FEST])


def mund(ki: Image.Image, punkte_ki: np.ndarray, punkte: np.ndarray, spalt: float = 0.4) -> Image.Image:
    """Setzt die Lippen des KI-Bilds auf die des Renderings.

    Ist der Mund dort geschlossen, wird ein geöffneter enger, aber nicht umgestülpt. Sonst öffnet er sich genauso weit, wenn das KI-Bild ihn offen zeigt.
    """
    if frontal(punkte) < -0.1:  # im Profil sind die Landmarken der abgewandten Seite nur geraten
        return ki
    ziel = punkte.copy()
    mitte = (punkte[INNEN_OBEN] + punkte[INNEN_UNTEN]) / 2
    offen = np.maximum(np.linalg.norm(punkte[INNEN_UNTEN] - punkte[INNEN_OBEN], axis=1) - 0.01 * np.ptp(punkte[SCHLAEFEN, 0]), 0)
    ki_offen = np.linalg.norm(punkte_ki[INNEN_UNTEN] - punkte_ki[INNEN_OBEN], axis=1)
    halb = (punkte_ki[INNEN_UNTEN] - punkte_ki[INNEN_OBEN]) * spalt / 2
    # Geschlossen gemalte Lippen ließen sich nur aufreißen, dahinter ist keine Mundhöhle.
    weit = np.minimum(offen, 3 * ki_offen) / np.maximum(offen, 1e-6)
    halb = np.where((offen > spalt * ki_offen)[:, None], (punkte[INNEN_UNTEN] - punkte[INNEN_OBEN]) / 2 * weit[:, None], halb)
    ziel[INNEN_OBEN], ziel[INNEN_UNTEN] = mitte - halb, mitte + halb
    return verzerre([ki], punkte_ki[LIPPEN], ziel[LIPPEN], punkte_ki[FEST])[0]


def vertiefe(bild: Image.Image, wo: np.ndarray, staerke: float) -> Image.Image:
    """Verstärkt Falten und Tränensäcke als weiche Schatten, `staerke` 1 ändert nichts."""
    farbe = np.array(bild.convert("RGB")).astype(np.float32)
    hell = farbe.mean(-1)
    falte = np.clip((hell - cv2.GaussianBlur(hell, (0, 0), 0.01 * bild.width)) / np.maximum(hell, 20), -0.5, 0.3)
    farbe *= (1 + (staerke - 1) * falte * wo)[..., None]
    return Image.fromarray(np.clip(farbe, 0, 255).round().astype(np.uint8))


def entspanne(ki: Image.Image, punkte: np.ndarray, anteil: float) -> Image.Image:
    """Glättet die senkrechten Falten zwischen den Brauen, sonst sieht ein altes Gesicht verärgert aus.

    Querfalten und Poren bleiben.
    """
    links, rechts, mitte = punkte[BRAUEN_INNEN[0]], punkte[BRAUEN_INNEN[1]], (punkte[8] + punkte[9]) / 2
    weite = float(np.linalg.norm(rechts - links))
    if frontal(punkte) < -0.1 or weite < 8:
        return ki
    bild = np.array(ki.convert("RGB")).astype(np.float32)
    y, x = np.mgrid[:ki.height, :ki.width].astype(np.float32)
    entfernung = ((x - mitte[0]) / (0.5 * weite)) ** 2 + ((y - mitte[1] + 0.1 * weite) / (0.62 * weite)) ** 2
    deckung = (anteil * np.clip(1.6 - entfernung, 0, 1))[..., None]
    grund = cv2.GaussianBlur(bild, (0, 0), 0.22 * weite)
    poren = bild - cv2.GaussianBlur(bild, (0, 0), 0.012 * weite)
    quer = cv2.GaussianBlur(bild - poren - grund, (0, 0), sigmaX=0.2 * weite, sigmaY=0.8)
    return Image.fromarray((bild + deckung * (grund + quer + poren - bild)).clip(0, 255).round().astype(np.uint8))


def hebe_brauen(ki: Image.Image, punkte: np.ndarray, anteil: float) -> Image.Image:
    """Hebt die inneren Enden der Brauen etwas an. Bei alten Gesichtern zieht das Bildmodell sie wie im Ärger herunter."""
    if frontal(punkte) < -0.1:
        return ki
    von = punkte[[55, 107, 285, 336, 65, 66, 295, 296]]
    weite = np.linalg.norm(punkte[BRAUEN_INNEN[1]] - punkte[BRAUEN_INNEN[0]])
    weg = np.array([0.16, 0.16, 0.16, 0.16, 0.09, 0.09, 0.09, 0.09]) * anteil * weite
    fest = [33, 133, 159, 145, 362, 263, 386, 374, 168, 6, 10, 151, 234, 454, 1, 46, 276, 70, 300, 53, 283, 63, 293]
    return verzerre([ki], von, von - np.c_[np.zeros(8), weg], punkte[fest])[0]


def brauenfarbe(
    ki: Image.Image, punkte: np.ndarray, rendering: Image.Image, soll: np.ndarray, haare: np.ndarray | None = None,
    laenge: float = 0.5,
) -> Image.Image:
    """Bringt die Brauen auf die Farbe des Renderings, gemessen an der Haut um sie herum.

    Das Bildmodell passt sie sonst den Haaren an. Kleine Abweichungen bleiben, sie wirken natürlich.
    Kurze Brauen (`laenge` unter 0,5) zeichnet es außen zu lang, dort ersetzt Haut die Braue. Ihre Poren
    entstehen erst, wenn das Modell das Bild danach noch einmal nachzeichnet.
    """
    if frontal(punkte) < -0.1 or frontal(soll) < -0.1:
        return ki
    neu, vorlage = (np.array(b.convert("RGB")).astype(np.float32) + 1 for b in (ki, rendering))

    def messe(bild: np.ndarray, ecken: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
        """Farbe der Braue und der Haut daneben, dazu die Fläche der Braue."""
        breite = float(np.ptp(ecken[:, 0]))
        flaeche = np.zeros(bild.shape[:2], np.uint8)
        cv2.fillConvexPoly(flaeche, cv2.convexHull(ecken.round().astype(np.int32)), 1)
        rund = lambda r: np.ones((2 * max(1, round(r * breite)) + 1,) * 2, np.uint8)
        umher = cv2.dilate(flaeche, rund(0.16)) - cv2.dilate(flaeche, rund(0.06))
        umher[round(float(ecken[:, 1].mean())):] = 0  # darunter liegt das Lid
        if breite < 20 or umher.sum() < 50:
            return None
        innen, haut = bild[flaeche > 0], np.median(bild[umher > 0], 0)
        dunkel = innen.mean(-1)
        return np.median(innen[dunkel <= np.quantile(dunkel, 0.35)], 0), haut, cv2.dilate(flaeche, rund(0.1))

    for ecken in BRAUEN:
        hier, dort = messe(neu, punkte[ecken]), messe(vorlage, soll[ecken])
        if hier is None or dort is None:
            continue
        (braue, haut, flaeche), (ziel, zielhaut, _) = hier, dort
        weite = np.log(ziel / zielhaut) - np.log(braue / haut)
        weite = np.clip(np.sign(weite) * np.maximum(np.abs(weite) - 0.12, 0), -1.1, 0.7)
        haar = np.clip((haut.mean() - neu.mean(-1)) / max(haut.mean() - braue.mean(), 12), 0, 1.2)
        deckung = cv2.GaussianBlur(flaeche.astype(np.float32), (0, 0), max(1.0, 0.03 * float(np.ptp(punkte[ecken][:, 0]))))
        if haare is not None:
            deckung = deckung * (1 - haare)
        neu *= np.exp((haar * deckung)[..., None] * weite)
        if laenge < 0.5:
            aussen, innen = punkte[ecken[0]], punkte[ecken[5]]
            achse, breite = innen - aussen, float(np.ptp(punkte[ecken][:, 0]))
            y, x = np.mgrid[: neu.shape[0], : neu.shape[1]].astype(np.float32)
            von_innen = 1 - ((x - aussen[0]) * achse[0] + (y - aussen[1]) * achse[1]) / max(float(achse @ achse), 1.0)
            weg = np.clip((von_innen - 0.58 - 0.6 * laenge) / 0.2, 0, 1) * min(1.0, 3 - 6 * laenge)
            rund = cv2.dilate(flaeche, np.ones((2 * round(0.05 * breite) + 1,) * 2, np.uint8)) * (weg > 0).astype(np.uint8)
            if haare is not None:
                rund[haare > 0.05] = 0
            ersatz = cv2.inpaint((neu - 1).clip(0, 255).round().astype(np.uint8), rund, 0.06 * breite, cv2.INPAINT_TELEA)
            weg = (weg * cv2.GaussianBlur(rund.astype(np.float32), (0, 0), max(1.0, 0.02 * breite)))[..., None]
            neu = neu * (1 - weg) + (ersatz + 1.0) * weg
    return Image.fromarray((neu - 1).clip(0, 255).round().astype(np.uint8))


def relief(ki: Image.Image, punkte: np.ndarray, rendering: Image.Image, soll: np.ndarray, wo: dict[str, float]) -> Image.Image:
    """Überträgt weiche Schatten und Lichter des Renderings auf Nase, Augenhöhlen und andere Zonen.

    Nasenrücken oder tief liegende Augen sieht man von vorn nur daran, und das Bildmodell malt dort sonst das Übliche.
    `wo` nennt je Zone aus `RELIEF`, wie stark sie gilt. Lippen, Augen und Brauen bleiben, wie sie sind.
    """
    breite = float(np.ptp(punkte[SCHLAEFEN, 0]))
    if frontal(punkte) < -0.1 or breite < 50 or not any(a > 0 for a in wo.values()):
        return ki
    bild = np.array(ki.convert("RGB")).astype(np.float32) + 1

    def flaeche(ecken: list[int], p: np.ndarray, rand: float) -> np.ndarray:
        maske = np.zeros(bild.shape[:2], np.uint8)
        cv2.fillConvexPoly(maske, cv2.convexHull(p[ecken].round().astype(np.int32)), 1)
        return cv2.dilate(maske, np.ones((2 * round(rand * breite) + 1,) * 2, np.uint8))

    def frei(fein: float) -> float:
        """Abstand zu Lippen und Brauen. Feine Schatten übernähmen sonst deren Ränder als dunkle Linien."""
        return 0.012 if fein >= 0.02 else 0.045

    def form(b: np.ndarray, p: np.ndarray, weite: float, fein: float) -> np.ndarray:
        """Wie hell die Haut an jedem Punkt gegenüber ihrer weiten Umgebung ist, ohne Poren."""
        haut = flaeche(OVAL, p, 0)
        for ecken in (LIPPEN, *BRAUEN, *AUGEN):
            haut[flaeche(ecken, p, 0.012) > 0] = 0
        hell = np.repeat(np.log(b.mean(-1))[..., None], 2, -1)  # OpenCV ließe eine einzelne Farbebene weg
        haut = haut.astype(np.float32)
        return (_verwischt(hell, haut, fein * breite) - _verwischt(hell, haut, weite * breite))[..., 0]

    vorlage = np.array(rendering.convert("RGB")).astype(np.float32) + 1
    fehlt = np.zeros(bild.shape[:2], np.float32)
    for name, anteil in wo.items():
        if anteil <= 0:
            continue
        weite, fein, kraft = WEITE_UND_KRAFT[name]
        zone = np.zeros(bild.shape[:2], np.float32)
        for ecken in RELIEF[name]:
            zone = np.maximum(zone, flaeche(ecken, punkte, 0.01))
        for ecken in (LIPPEN, *BRAUEN, *AUGEN):
            zone[flaeche(ecken, punkte, frei(fein)) > 0] = 0
        zone = cv2.GaussianBlur(zone, (0, 0), 0.25 * weite * breite if weite > 0.2 else 0.015 * breite)
        fehlt += anteil * zone * (kraft * form(vorlage, soll, weite, fein) - form(bild, punkte, weite, fein))
    fehlt *= cv2.GaussianBlur(cv2.erode(flaeche(OVAL, punkte, 0), np.ones((9, 9), np.uint8)).astype(np.float32), (0, 0), 3)
    # Schatten auf Haut sind warm, Lichter fast weiß. Kräftige Lichter sähen nach Glanz aus.
    fehlt = np.where(fehlt > 0, 0.16 * np.tanh(fehlt / 0.16), np.maximum(fehlt, -0.5))[..., None]
    mehr = np.exp(fehlt * np.where(fehlt < 0, (0.9, 1.0, 1.1), (0.9, 1.0, 1.05)))
    return Image.fromarray((bild * mehr - 1).clip(0, 255).round().astype(np.uint8))


def rasiere(ki: Image.Image, punkte: np.ndarray, staerke: float) -> Image.Image:
    """Nimmt Stoppeln und Bartschatten weg, die das Bildmodell bei Männern ohne Bart erfindet.

    Dunkle Härchen bekommen die hellere Farbe der Haut daneben. Poren entstehen erst beim Nachzeichnen.
    """
    bild = np.array(ki.convert("RGB")).astype(np.float32) + 1
    breite = float(np.ptp(punkte[[234, 454], 0]))
    if frontal(punkte) < -0.1 or breite < 50:
        return ki
    zone = np.zeros(bild.shape[:2], np.float32)
    cv2.fillPoly(zone, [punkte[BARTZONE].round().astype(np.int32)], 1)
    lippen = np.zeros(bild.shape[:2], np.uint8)
    cv2.fillConvexPoly(lippen, cv2.convexHull(punkte[LIPPEN].round().astype(np.int32)), 1)
    zone[cv2.dilate(lippen, np.ones((5, 5), np.uint8)) > 0] = 0
    zone = cv2.GaussianBlur(zone, (0, 0), 0.012 * breite) * (cv2.dilate(lippen, np.ones((3, 3), np.uint8)) == 0)
    hell = bild.mean(-1)
    kern = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * round(0.014 * breite) + 1,) * 2)
    # Schließen füllt feine dunkle Härchen auf, das Glätten danach nimmt die Kanten.
    glatt = cv2.GaussianBlur(cv2.morphologyEx(hell, cv2.MORPH_CLOSE, kern), (0, 0), 0.008 * breite)
    mehr = np.clip(glatt / hell, 1, 1.8)
    return Image.fromarray((bild * (1 + (mehr - 1) * zone * staerke)[..., None] - 1).clip(0, 255).round().astype(np.uint8))


def schnurrbart(ki: Image.Image, punkte: np.ndarray, start: Image.Image, haare: np.ndarray, anteil: float) -> Image.Image:
    """Legt den Schnurrbart des Startbilds auf das Gesicht. Echte Haare macht der zweite Durchgang daraus."""
    links, rechts = sorted(punkte[MUNDWINKEL, 0])
    weit = 0.3 * (rechts - links)
    if frontal(punkte) < -0.1 or weit < 5:
        return ki
    zone = np.zeros(haare.shape, np.float32)
    oben, unten = round(punkte[NASE, 1]), round(punkte[MUNDWINKEL, 1].max() + weit)
    zone[max(0, oben):unten, max(0, round(links - weit)):round(rechts + weit)] = 1
    zone *= haare
    # Zwischen den dicken Strähnen des 3D-Modells wäre Haut zu sehen, etwas weichgezeichnet deckt er gleichmäßiger.
    wo = np.clip(cv2.GaussianBlur(zone, (0, 0), 0.004 * ki.width) * 1.3, 0, 1) * anteil
    return Image.composite(start.convert("RGB"), ki.convert("RGB"), Image.fromarray((wo * 255).round().astype(np.uint8)))


def _lab(bild: Image.Image) -> np.ndarray:
    return cv2.cvtColor(np.array(bild.convert("RGB")).astype(np.float32) / 255, cv2.COLOR_RGB2LAB)


def _uebernimm(vorher: np.ndarray, nachher: np.ndarray, deckung: np.ndarray) -> Image.Image:
    """Ersetzt Farben dort, wo die Maske deckt, mit weichem Rand."""
    deckung = cv2.GaussianBlur(deckung, (0, 0), 1.5)[..., None]
    rgb = cv2.cvtColor((vorher + (nachher - vorher) * deckung).astype(np.float32), cv2.COLOR_LAB2RGB)
    return Image.fromarray((np.clip(rgb, 0, 1) * 255).round().astype(np.uint8))


def stoff(ki: Image.Image, rendering: Image.Image, maske: Image.Image) -> Image.Image:
    """Der Pullover behält Ton und mittlere Helligkeit des Renderings. Sonst färbt langes Haar auf ihn ab."""
    deckung = np.array(maske.convert("L")).astype(np.float32) / 255
    sicher = deckung > 0.9
    if sicher.sum() < 200:
        return ki
    vorher = _lab(ki)
    versatz = np.median(_lab(rendering)[sicher], 0) - np.median(vorher[sicher], 0)
    return _uebernimm(vorher, vorher + versatz, deckung)


def haarfarbe(ki: Image.Image, rendering: Image.Image, haare: np.ndarray, hell: float = 0.0) -> Image.Image:
    """Offenes Haar behält den Farbton des Renderings, Helligkeit und Glanz bleiben. Sonst wird aus Dunkelblond oft Rot.

    `hell` sagt, wie weit auch die Helligkeit folgt. Halb graues Haar malt das Bildmodell sonst braun.
    """
    sicher = haare > 0.9
    if sicher.sum() < 200:
        return ki
    vorher = _lab(ki)
    versatz = np.median(_lab(rendering)[sicher], 0) - np.median(vorher[sicher], 0)
    versatz[0] = np.clip(hell * versatz[0], 0, 40)
    # Tiefe Schatten im Haar sind fast farblos, mit dem vollen Versatz würden sie bunt.
    tiefe = np.clip(vorher[..., :1] / max(float(np.median(vorher[sicher], 0)[0]), 1), 0, 1)
    # Das Modell zeichnet seinen eigenen Umriss. Haut, Pullover und Hintergrund neben den Haaren behalten ihre Farbe.
    fremd = np.linalg.norm(vorher[..., 1:] - np.median(vorher[sicher], 0)[1:], axis=-1)
    if ki.mode == "RGBA":
        haare = haare * np.array(ki.getchannel("A")).astype(np.float32) / 255
    neu = _uebernimm(vorher, vorher + versatz * tiefe, haare * np.clip(2 - fremd / 10, 0, 1))
    if ki.mode == "RGBA":
        neu.putalpha(ki.getchannel("A"))
    return neu


def ton(ki: Image.Image, start: Image.Image, haut: np.ndarray, anteil: float = 0.7, weite: float = 0.07) -> Image.Image:
    """Bringt die Haut im Großen auf Helligkeit und Farbe des Startbilds. Einzelheiten bleiben, wie sie sind.

    So passt die Seite zum Bild von vorn, das im Startbild auf dem Kopf liegt.
    """
    neu, alt = (np.array(b.convert("RGB")).astype(np.float32) for b in (ki, start))
    versatz = _verwischt(alt - neu, haut, weite * ki.width) * cv2.GaussianBlur(haut, (0, 0), 2)[..., None]
    return Image.fromarray(np.clip(neu + anteil * versatz, 0, 255).round().astype(np.uint8))


def auflegen(ki: Image.Image, front: Image.Image, treu: np.ndarray, umriss: Image.Image) -> Image.Image:
    """Legt auf einer Seite das Gesicht von vorn (`front`) dorthin zurück, wo es unverzerrt aufliegt, mit weichem Rand.

    Am Umriss des Kopfs endet es etwas früher, sonst käme der dunkle Hintergrund des Renderings als Saum mit.
    """
    r = ki.width / 896
    wo = cv2.GaussianBlur(cv2.resize(treu, ki.size, interpolation=cv2.INTER_LINEAR), (0, 0), 7 * r)
    kopf = (np.array(umriss.convert("L").resize(ki.size, Image.Resampling.BILINEAR)) > 2).astype(np.uint8)
    wo = wo * np.clip((cv2.distanceTransform(kopf, cv2.DIST_L2, 5) - 3 * r) / (6 * r), 0, 1)
    return Image.composite(front.convert("RGB"), ki.convert("RGB"), Image.fromarray((255 * wo).round().astype(np.uint8)))


def hautton(
    ki: Image.Image, punkte: np.ndarray, rendering: Image.Image, soll: np.ndarray, haut: np.ndarray, anteil: float = 0.85,
) -> Image.Image:
    """Bringt die Haut auf die Farbe des Renderings, gemessen an den Wangen.

    Das Bildmodell malt fast jede Haut hell und rosig, auch mit der passenden Beschreibung. Die Lichter und Schatten bleiben,
    nur der Ton ändert sich. Im Foto ist Haut heller als im Rendering, das gleicht die Kurve aus.
    """
    breite = float(np.ptp(punkte[SCHLAEFEN, 0]))
    if frontal(punkte) < -0.1 or frontal(soll) < -0.1 or breite < 50:
        return ki
    bild = np.array(ki.convert("RGB")).astype(np.float32) + 1

    def wangen(b: np.ndarray, p: np.ndarray) -> np.ndarray:
        r = max(2, round(0.06 * breite))
        orte = (p[[50, 280, 117, 346]].round().astype(int)).clip(r, None)
        return np.median(np.concatenate([b[y - r:y + r, x - r:x + r].reshape(-1, 3) for x, y in orte]), 0)

    ziel = cv2.cvtColor((wangen(np.array(rendering.convert("RGB")), soll) / 255).astype(np.float32)[None, None], cv2.COLOR_RGB2LAB)
    vorher = ziel[..., 0].copy()
    ziel[..., 0] = np.interp(ziel[..., 0], (0, 18, 33, 47, 53, 59, 100), (20, 36, 47, 60.5, 67, 72, 100))
    # Aufgehellt braucht Haut auch mehr Farbe, sonst wird sie grau. Ganz helle ist im Rendering fast farblos.
    ziel[..., 1:] *= np.minimum(ziel[..., 0] / np.maximum(vorher, 1), 1.65)[..., None] * (0.8, 0.77)
    ziel[..., 1:] = np.maximum(ziel[..., 1:], (7.5, 9.5))
    faktor = np.clip(255 * cv2.cvtColor(ziel, cv2.COLOR_LAB2RGB)[0, 0] / wangen(bild, punkte), 0.5, 1.3) ** anteil
    frei = np.zeros(bild.shape[:2], np.uint8)
    for ecken in (*AUGEN, MUNDHOEHLE):
        cv2.fillPoly(frei, [punkte[ecken].round().astype(np.int32)], 1)
    deckung = cv2.GaussianBlur(haut * (1 - frei).astype(np.float32), (0, 0), 2)[..., None]
    return Image.fromarray((bild * faktor ** deckung - 1).clip(0, 255).round().astype(np.uint8))


def ohne_gesicht(punkte: np.ndarray, haut: np.ndarray, rand: float = 0) -> np.ndarray:
    """Der Teil der Maske `haut` neben und unter dem Gesicht, also Hals und Ohren. `rand` lässt am Kiefer Platz für den Bart."""
    gesicht = np.zeros(haut.shape[:2], np.uint8)
    cv2.fillConvexPoly(gesicht, cv2.convexHull(punkte.round().astype(np.int32)), 1)
    r = round(rand * float(np.ptp(punkte[SCHLAEFEN, 0])))
    gesicht = cv2.dilate(gesicht, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1)))
    return haut * (1 - gesicht).astype(np.float32)


def hals(ki: Image.Image, punkte: np.ndarray, haut: np.ndarray, vorher: Image.Image | None = None, anteil: float = 0) -> Image.Image:
    """Nimmt Hals und Ohren den Orangestich, sie werden höchstens wenig bunter als die Wangen.

    Vom Bild `vorher` behalten sie zu diesem `anteil` Licht und Farbe im Großen, sonst wird ein alter Hals unter dem Kinn hart.
    """
    breite = float(np.ptp(punkte[SCHLAEFEN, 0]))
    if frontal(punkte) < -0.1 or breite < 50:
        return ki
    haut = ohne_gesicht(punkte, haut)
    if vorher is not None and anteil > 0:
        ki = ton(ki, vorher, haut, anteil)
    alt = _lab(ki)
    r = max(2, round(0.06 * breite))
    orte = punkte[[50, 280, 117, 346]].round().astype(int).clip(r, None)
    wange = np.median(np.concatenate([alt[y - r:y + r, x - r:x + r].reshape(-1, 3) for x, y in orte]), 0)
    wo = cv2.GaussianBlur(haut, (0, 0), 0.02 * breite) * haut
    farbe = _verwischt(alt[..., 1:], np.maximum(haut, 1e-4), 0.03 * breite)
    nachher = alt.copy()
    nachher[..., 1:] += np.minimum(1.2 * np.maximum(wange[1:], 0) - farbe, 0)
    return _uebernimm(alt, nachher, wo)


def ohne_leuchten(ki: Image.Image, vorher: Image.Image, punkte: np.ndarray) -> Image.Image:
    """Nase, Stirn und Lippen werden höchstens wenig bunter als im Bild `vorher`, die Lippen auch kaum heller.

    Das Fotomodell malt sie auf dunklerer Haut gern orange und grell, als leuchteten sie. Es zählt der Unterschied zu den
    Wangen, und nur der grobe Ton ändert sich. Das gilt auch für die Haut im Bart, die Haare selbst haben kaum Farbe.
    """
    breite = float(np.ptp(punkte[SCHLAEFEN, 0]))
    if frontal(punkte) < -0.1 or breite < 50:
        return ki
    neu, alt = _lab(ki), _lab(vorher)
    gesicht, lippen = (np.zeros(neu.shape[:2], np.uint8) for _ in range(2))
    cv2.fillConvexPoly(gesicht, cv2.convexHull(punkte[OVAL].round().astype(np.int32)), 1)
    cv2.fillPoly(lippen, [punkte[AUSSEN].round().astype(np.int32)], 1)
    offen = augen_und_zaehne(punkte, neu.shape[:2])
    lippen = lippen * (1 - offen)
    rest = gesicht * (1 - lippen) * (1 - offen)
    r = max(2, round(0.06 * breite))
    orte = punkte[[50, 280, 117, 346]].round().astype(int).clip(r, None)

    def wangen(lab: np.ndarray) -> np.ndarray:
        return np.median(np.concatenate([lab[y - r:y + r, x - r:x + r].reshape(-1, 3) for x, y in orte]), 0)

    def bunt(lab: np.ndarray) -> np.ndarray:
        return np.linalg.norm(lab[..., 1:], axis=-1)

    wange_neu, wange_alt = wangen(neu), wangen(alt)
    farbe_neu, farbe_alt = (float(bunt(w[None])[0]) for w in (wange_neu, wange_alt))
    for wo, mehr, auch_hell in ((rest, 3, False), (lippen, 7, True)):
        wo = wo.astype(np.float32)
        grob_neu, grob_alt = (_verwischt(np.dstack([b[..., 0], bunt(b)]), wo, 0.025 * breite) for b in (neu, alt))
        erlaubt = grob_alt + (4 + wange_neu[0] - wange_alt[0], mehr + farbe_neu - farbe_alt)
        erlaubt[..., 1] = np.maximum(erlaubt[..., 1], 0.6 * farbe_neu)  # sonst wird Haut im Bart grau
        faktor = np.clip(erlaubt / np.maximum(grob_neu, 1), 0.4, 1)
        deckung = (cv2.GaussianBlur(wo, (0, 0), 0.006 * breite) * (wo > 0))[..., None]
        neu[..., 1:] *= 1 + (faktor[..., 1:] - 1) * deckung
        if auch_hell:
            neu[..., :1] *= 1 + (faktor[..., :1] - 1) * deckung
    rgb = cv2.cvtColor(neu.astype(np.float32), cv2.COLOR_LAB2RGB)
    return Image.fromarray((np.clip(rgb, 0, 1) * 255).round().astype(np.uint8))


def hellerer_hals(ki: Image.Image, punkte: np.ndarray, haut: np.ndarray) -> Image.Image:
    """Bei dunkler Haut malt das erste Modell den Hals fast schwarz und grau, das Fotomodell hielte ihn für einen Rollkragen.

    Er wird nicht viel dunkler und fast so bunt wie die Wangen. Nur der grobe Ton ändert sich, sonst träte Rauschen hervor.
    """
    breite = float(np.ptp(punkte[SCHLAEFEN, 0]))
    haut = ohne_gesicht(punkte, haut)
    mund, kinn = punkte[17, 1], punkte[152, 1]
    zeile = np.arange(len(haut))[:, None]
    unten = (haut > 0.5) & (zeile > kinn)
    if frontal(punkte) < -0.1 or breite < 50 or unten.sum() < 200:
        return ki
    alt = _lab(ki)
    r = max(2, round(0.06 * breite))
    orte = punkte[[50, 280, 117, 346]].round().astype(int).clip(r, None)
    wange = np.median(np.concatenate([alt[y - r:y + r, x - r:x + r].reshape(-1, 3) for x, y in orte]), 0)
    heller = np.clip((wange[0] - 18) / max(float(np.median(alt[unten, 0])), 1), 1, 2.2)
    if heller < 1.05:
        return ki
    grob = _verwischt(alt, np.maximum(haut, 1e-4), 0.03 * breite)
    dazu = np.dstack([(heller - 1) * grob[..., 0], np.maximum(0.85 * wange[1:] - grob[..., 1:], 0)])
    wo = np.clip((zeile - mund) / max(kinn - mund, 1), 0, 1) * cv2.GaussianBlur(haut, (0, 0), 0.02 * breite) * haut
    return _uebernimm(alt, alt + dazu, wo.astype(np.float32))


def _freie_haut(punkte: np.ndarray, haut: np.ndarray) -> np.ndarray:
    """Maske der Haut ohne Augen, Brauen und Lippen."""
    breite = max(float(np.ptp(punkte[SCHLAEFEN, 0])), 1.0)
    frei = np.zeros(haut.shape[:2], np.uint8)
    for ecken in (LIPPEN, *BRAUEN, *AUGEN):
        cv2.fillConvexPoly(frei, cv2.convexHull(punkte[ecken].round().astype(np.int32)), 1)
    frei = cv2.dilate(frei, np.ones((2 * round(0.03 * breite) + 1,) * 2, np.uint8)).astype(np.float32)
    # Am Rand der Haut liegen einzelne Haare, die sollen nicht mit verschwinden.
    innen = cv2.erode(haut, np.ones((2 * round(0.015 * breite) + 1,) * 2, np.uint8))
    return cv2.GaussianBlur(innen * (1 - frei), (0, 0), max(0.01 * breite, 0.5))


def augen_und_zaehne(punkte: np.ndarray, form: tuple[int, int]) -> np.ndarray:
    """Maske der Augen zwischen den Lidern und des offenen Mundes, `punkte` in der Größe `form`."""
    wo = np.zeros(form, np.float32)
    for ecken in (*AUGEN, MUNDHOEHLE):
        cv2.fillPoly(wo, [punkte[ecken].round().astype(np.int32)], 1)
    return wo


def poren(ki: Image.Image, punkte: np.ndarray, haut: np.ndarray, staerke: float) -> Image.Image:
    """Glättet Poren und kleine Unebenheiten (`staerke` unter 1) oder hebt sie hervor. Augen, Brauen und Lippen bleiben."""
    breite = float(np.ptp(punkte[SCHLAEFEN, 0]))
    if abs(staerke - 1) < 0.01 or frontal(punkte) < -0.1 or breite < 50:
        return ki
    bild = np.array(ki.convert("RGB")).astype(np.float32) + 1
    wo = _freie_haut(punkte, haut)[..., None]
    fein = np.log(bild) - np.log(cv2.bilateralFilter(bild, 0, 30, 0.012 * breite))
    if staerke > 1:  # Poren sind Schatten und etwas größer als das Korn, das sonst bunt mitwüchse
        fein = cv2.GaussianBlur(fein.mean(-1), (0, 0), 0.0025 * breite)[..., None]
    fein = np.clip(fein, -0.2, 0.12)  # Muttermale und Glanzlichter sind keine Poren
    return Image.fromarray((bild * np.exp((staerke - 1) * fein * wo) - 1).clip(0, 255).round().astype(np.uint8))


def flecken(ki: Image.Image, start: Image.Image, haut: np.ndarray, anteil: float = 0.7) -> Image.Image:
    """Holt Sommersprossen, Muttermale und Narbe des Startbilds zurück, die das Bildmodell geglättet hat."""
    kern = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * round(0.012 * ki.width) + 1,) * 2)

    def dunkler(b: Image.Image) -> tuple[np.ndarray, np.ndarray]:
        """Das Bild und wie viel dunkler jeder Punkt ist als die Haut um ihn herum."""
        punkte = np.array(b.convert("RGB")).astype(np.float32) + 1
        return punkte, punkte / cv2.morphologyEx(punkte, cv2.MORPH_CLOSE, kern)

    (neu, da), (_, soll) = dunkler(ki), dunkler(start)
    fehlt = np.maximum(0.96 - soll / da, 0)  # Poren sind nur wenig dunkler
    # Am Rand der Maske liegen Haare, die sind keine Flecken.
    deckung = cv2.GaussianBlur(cv2.erode(haut, np.ones((9, 9))), (0, 0), 2)[..., None]
    return Image.fromarray((neu * (1 - anteil * fehlt * deckung) - 1).clip(0, 255).round().astype(np.uint8))


def _verwischt(bild: np.ndarray, gewicht: np.ndarray, radius: float) -> np.ndarray:
    """Mittel der Umgebung, nur aus den Punkten mit Gewicht."""
    summe = cv2.GaussianBlur(bild * gewicht[..., None], (0, 0), radius)
    return summe / np.maximum(cv2.GaussianBlur(gewicht, (0, 0), radius), 1e-5)[..., None]


def korn(ki: Image.Image, wo: np.ndarray | None = None, staerke: float = 2.2) -> Image.Image:
    """Feines Korn wie bei einem echten Foto. Das Bildmodell zeichnet vor allem junge Haut zu glatt."""
    bild = np.array(ki).astype(np.float32)
    zufall = np.random.default_rng(0).normal(size=bild.shape[:2]).astype(np.float32)
    fein, grob = (w / w.std() for w in (cv2.GaussianBlur(zufall, (0, 0), weite) for weite in (0.8, 2.2)))
    hell = bild[..., :3].mean(-1)
    dazu = (0.8 * fein + 0.3 * grob) * staerke * (0.4 + 0.6 * np.clip(hell / 150, 0, 1))
    bild[..., :3] += (dazu if wo is None else dazu * wo)[..., None]
    return Image.fromarray(np.clip(bild, 0, 255).round().astype(np.uint8), ki.mode)


def ohne_borsten(ki: Image.Image, haut: np.ndarray, anteil: float) -> Image.Image:
    """Hellt einzelne dunkle Barthaare auf der Haut auf, der Bartschatten dazwischen bleibt."""
    bild = np.array(ki.convert("RGB")).astype(np.float32)
    r = max(1, round(0.004 * ki.width))
    gefuellt = cv2.morphologyEx(bild, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1)))
    ziel = cv2.GaussianBlur(gefuellt, (0, 0), r) - 6
    innen = cv2.GaussianBlur(cv2.erode(haut, np.ones((2 * r + 1,) * 2, np.uint8)), (0, 0), 2)[..., None]
    return Image.fromarray((bild + anteil * innen * np.maximum(ziel - bild, 0)).clip(0, 255).round().astype(np.uint8))


def glatte_wange(
    ki: Image.Image, start: Image.Image, haut: np.ndarray, haar: np.ndarray, tiefe: Image.Image, anteil: float,
) -> Image.Image:
    """Hellt auf einer Seite dunkle Flecken vor dem Ohr auf, sonst stehen dort halbe Koteletten oder ein grauer Schatten.

    Gilt nur dicht unter dem Haar und nur auf der glatten Wange. Das Ohr mit seinen Schatten erkennt man an der Tiefenkarte.
    """
    bild, soll = (np.array(b.convert("RGB")).astype(np.float32) for b in (ki, start))
    r = ki.width / 896

    def scheibe(radius: float) -> np.ndarray:
        return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * round(radius * r) + 1,) * 2)

    form = cv2.GaussianBlur(np.array(tiefe.convert("L").resize(ki.size, Image.Resampling.BILINEAR)).astype(np.float32), (0, 0), 2 * r)
    glatt = (np.abs(cv2.Laplacian(cv2.GaussianBlur(form, (0, 0), 3 * r), cv2.CV_32F, ksize=5)) * r * r < 1.5).astype(np.float32)
    glatt = cv2.morphologyEx(glatt, cv2.MORPH_OPEN, scheibe(14))
    nah = cv2.dilate((haar > 0.5).astype(np.float32), scheibe(130))
    nah[:round(0.45 * ki.height)] = 0  # darüber liegen Augen, Brauen und der Haaransatz
    wo = cv2.GaussianBlur(glatt * nah * cv2.erode((haar < 0.1).astype(np.float32), scheibe(4)) * haut, (0, 0), 6 * r) * haut
    ziel = _verwischt(cv2.morphologyEx(bild, cv2.MORPH_CLOSE, scheibe(12)), haut, 8 * r)
    ziel = np.minimum(np.maximum(ziel, _verwischt(soll, haut, 8 * r)), _verwischt(soll, haut, 8 * r) + 12)
    fehlt = np.maximum(ziel - 4 - cv2.GaussianBlur(bild, (0, 0), 2.5 * r), 0)  # Poren bleiben
    return Image.fromarray((bild + anteil * wo[..., None] * fehlt).clip(0, 255).round().astype(np.uint8))


def nur_feines(ki: Image.Image, vorher: Image.Image, punkte: np.ndarray | None, haut: np.ndarray) -> Image.Image:
    """Nimmt aus `ki` nur feine Einzelheiten. Licht, Farbe und Bartschatten bleiben wie in `vorher`, sonst wird das Bild hart.

    Muttermale, die das Bildmodell dabei auf freier Haut erfindet, verschwinden bis auf einen Hauch.
    """
    neu, alt = (np.array(b.convert("RGB")).astype(np.float32) for b in (ki, vorher))
    weite = 5 * neu.shape[1] / 1152
    grob = cv2.GaussianBlur(alt, (0, 0), weite) - cv2.GaussianBlur(neu, (0, 0), weite)
    neu += grob
    if punkte is not None:
        wo = _freie_haut(punkte, haut)[..., None]
        neu += (np.clip(neu, alt - 14, alt + 14) - neu) * wo
    return Image.fromarray(neu.clip(0, 255).round().astype(np.uint8))


def ohne_saum(
    ki: Image.Image, kopf: np.ndarray, haut: np.ndarray, wand: tuple[int, int, int], fertig: np.ndarray | None = None,
) -> Image.Image:
    """Vor heller Wand setzt das Fotomodell um dunkle Haut einen feinen hellen Saum, er bekommt hier die Farbe der Wand.

    `kopf` ist der ganze Umriss mit Haaren und Pullover. Außerhalb wird die Wand gleich mit eingeebnet. Lücken in der Maske, etwa
    an den Zähnen, zählen nicht. Wo die Maske `fertig` deckt, liegt schon das Gesicht von vorn, das keinen Saum mehr hat.
    """
    bild = np.array(ki.convert("RGB")).astype(np.float32)
    kern = np.ones((2 * round(0.012 * ki.width) + 1,) * 2, np.uint8)
    # Auf heller Haut fällt der Saum nicht auf, dort sind so helle Stellen Glanzlichter. Gemessen an den hellsten Stellen,
    # von der Seite liegt auch bei heller Haut viel im Schatten.
    dunkel = 1.0 if haut.sum() < 1 else np.interp(float(np.percentile(bild.mean(-1)[haut > 0.5], 90)), (138, 148), (1, 0))
    umrisse, _ = cv2.findContours((kopf > 0.5).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    aussen = 1 - cv2.drawContours(np.zeros(kopf.shape, np.uint8), umrisse, -1, 1, cv2.FILLED)
    rand = np.maximum(cv2.erode(aussen, kern), cv2.dilate(aussen, kern) * cv2.dilate(haut, kern) * dunkel)
    if fertig is not None:
        rand = rand * (1 - cv2.dilate(fertig, kern) * (1 - aussen))
    heller = np.clip((bild.min(-1) - np.mean(wand) + 4) / 8, 0, 1)  # so hell und zugleich farblos ist dort keine Haut
    hell = (rand > 0.5) * heller
    # Nur was außen anhängt, ein Glanzlicht auf der Nase nicht.
    _, teile = cv2.connectedComponents(np.maximum(hell > 0.1, aussen > 0).astype(np.uint8))
    hell *= np.isin(teile, np.setdiff1d(np.unique(teile[aussen > 0]), 0))
    wo = cv2.GaussianBlur(hell.astype(np.float32), (0, 0), 0.7)[..., None]
    return Image.fromarray((bild + (np.array(wand) - bild) * wo).round().astype(np.uint8))


def freistellen(
    ki: Image.Image, tiefe: Image.Image, haare: np.ndarray | None = None, anliegend: np.ndarray | None = None,
    stoff: np.ndarray | None = None, dicht_bis: float = 0, vorher: Image.Image | None = None,
) -> Image.Image:
    """Trennt den Kopf vom einfarbigen Hintergrund, mit weichen Rändern für einzelne Haare.

    Die Tiefenkarte sagt ungefähr, wo der Kopf ist. Am Umriss entscheidet das Bild selbst: Jeder Punkt ist dort eine
    Mischung aus dem Hintergrund und der Farbe des Kopfs daneben. Weiter draußen darf nur neben `haare` etwas stehen.
    Wo sie `anliegend` sind, gibt es keine Lücken. Graues Haar hätte sonst Löcher, es sieht aus wie der Hintergrund. Ebenso der graue Pullover,
    für ihn gilt `stoff`, und bis zum Anteil `dicht_bis` der Bildhöhe Haar, das dicht am Kopf liegt. Ab 1 ist der ganze Umriss dicht.
    Was schon im Bild `vorher` zum Kopf gehört, bleibt auch dabei. Graue Lichter im Haar gälten sonst als Hintergrund.
    """
    if vorher is not None:
        schon = np.array(freistellen(vorher, tiefe, haare, anliegend, stoff, dicht_bis).getchannel("A")).astype(np.float32) / 255
    bild = np.array(ki.convert("RGB")).astype(np.float32) / 255
    h, b = bild.shape[:2]
    kopf = (np.array(tiefe.convert("L")) > 2).astype(np.uint8)

    def scheibe(radius: float) -> np.ndarray:
        r = max(1, round(radius * b / 896))
        return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))

    innen = cv2.erode(kopf, scheibe(12), borderValue=1)
    kern = innen.astype(np.float32)
    if haare is not None:  # das Haar im Bild ist oft schmaler als im 3D-Modell
        innen[(cv2.dilate(haare, scheibe(6)) > 0.3) & (cv2.erode(kopf, scheibe(80), borderValue=1) == 0)] = 0
        if anliegend is not None:
            innen[(kern > 0) & (anliegend > 0.3)] = 1
    if stoff is not None:
        # Auch wo einzelne Haarspitzen auf ihm liegen, sonst entsteht an der Schulter ein Loch.
        innen[cv2.erode(cv2.morphologyEx(stoff, cv2.MORPH_CLOSE, scheibe(12)), scheibe(2), borderValue=1) > 0.5] = 1
    band = cv2.dilate(kopf, scheibe(8))
    if haare is not None:
        band = np.maximum(band, cv2.dilate((haare > 0.5).astype(np.uint8), scheibe(45)))
    # Der Hintergrund ist nie ganz gleichmäßig, ein sanfter Verlauf je Farbe genügt aber.
    y, x = np.mgrid[-1:1:h * 1j, -1:1:b * 1j].astype(np.float32)
    formen = np.stack([np.ones_like(x), x, y, x * y, x * x, y * y], -1)
    frei = next((f for f in (cv2.dilate(kopf, scheibe(r)) == 0 for r in (45, 15)) if f.mean() > 0.02), None)
    if frei is None:
        return Image.merge("RGBA", (*ki.convert("RGB").split(), Image.fromarray(kopf * 255)))
    verlauf, *_ = np.linalg.lstsq(formen[frei][::7], bild[frei][::7], rcond=None)
    grund = (formen @ verlauf).astype(np.float32)
    # Dicht am Kopf ist er oft etwas heller oder dunkler. Ohne das bliebe dort ein schwacher Hof stehen.
    dort = frei.astype(np.float32)
    grund += _verwischt(bild - grund, dort, 40) * np.clip(cv2.GaussianBlur(dort, (0, 0), 40) * 10, 0, 1)[..., None]
    grund = np.clip(grund, 0, 1)

    kern *= np.clip(np.linalg.norm(bild - grund, axis=-1) / 0.1 - 0.8, 0.001, 1)  # was wie Hintergrund aussieht, zählt nicht als Kopf
    nah = np.clip(cv2.GaussianBlur(kern, (0, 0), 10) * 20, 0, 1)[..., None]
    farbe = _verwischt(bild, kern, 10) * nah + _verwischt(bild, kern, 45) * (1 - nah)
    if haare is not None:  # neben den Haaren stehen nur Haare, sonst zählte unter den Spitzen die Farbe des Halses mit
        strang = kern * (haare > 0.5)
        dabei = np.clip(cv2.GaussianBlur(strang, (0, 0), 45) * 20, 0, 1)[..., None] * np.maximum(haare > 0.3, kopf == 0)[..., None]
        farbe += (_verwischt(bild, strang, 45) - farbe) * dabei
    abstand = farbe - grund
    laenge = (abstand ** 2).sum(-1)
    deckung = np.clip(((bild - grund) * abstand).sum(-1) / np.maximum(laenge, 1e-4), 0, 1)
    # Sind Kopf und Hintergrund fast gleich hell, hilft nur der Umriss der Tiefenkarte.
    sicher = np.clip((np.sqrt(laenge) - 0.04) / 0.08, 0, 1)
    deckung = deckung * sicher + cv2.GaussianBlur(kopf.astype(np.float32), (0, 0), 1.5) * (1 - sicher)
    deckung = np.clip((deckung - 0.2) / 0.65, 0, 1)
    if haare is not None:  # dunkle Stellen mitten im Haar sind Schatten, nur von außen her ist es Hintergrund
        # Neben schwarzem und grauem Haar zählt der Farbton mehr, sonst gilt dunkle Haut am Hals als grauer Hintergrund.
        # Rotes und braunes Haar färbt dagegen den Hintergrund daneben etwas ein.
        bunt = float(np.median(np.ptp(bild[strang > 0.5], axis=-1))) if (strang > 0.5).any() else 0.0
        anders = bild - grund
        grau = anders.mean(-1, keepdims=True)
        gewicht = np.interp(bunt, (0.05, 0.12), (2.5, 1))
        aehnlich = (np.linalg.norm(grau + gewicht * (anders - grau), axis=-1) < 0.12).astype(np.uint8)
        # Der schmale Übergang von schwarzem Haar zu Haut hat auch die Farbe des Hintergrunds, führt aber ins Gesicht.
        breit = cv2.morphologyEx(aehnlich, cv2.MORPH_OPEN, scheibe(3))
        _, teile = cv2.connectedComponents(aehnlich * cv2.dilate(breit, scheibe(8)), connectivity=4)
        aussen = np.isin(teile, np.setdiff1d(np.unique(teile[frei]), 0)).astype(np.float32)
        aussen = cv2.GaussianBlur(cv2.dilate(cv2.morphologyEx(aussen, cv2.MORPH_CLOSE, scheibe(7)), scheibe(2)), (0, 0), 1.5)
        deckung = np.where(kopf > 0, np.maximum(deckung, 1 - aussen), deckung)
    if dicht_bis:  # weiter unten hängt das Haar frei, dort muss der Punkt immer tiefer im Kopf liegen
        rand = np.interp(np.arange(h) / h, (0.75 * dicht_bis, 1.1 * dicht_bis), (14, 90))[:, None] * b / 896
        if dicht_bis >= 1:  # Haar in der Farbe des Hintergrunds, dort hilft nur der Umriss
            rand[:] = 2 * b / 896
        tief = cv2.distanceTransform(cv2.copyMakeBorder(kopf, 1, 1, 1, 1, cv2.BORDER_REPLICATE), cv2.DIST_L2, 5)[1:-1, 1:-1]
        deckung = np.maximum(deckung, np.clip((tief - rand) / (12 * b / 896), 0, 1))
    deckung = np.where(innen > 0, 1, deckung * cv2.GaussianBlur(band.astype(np.float32), (0, 0), 3))
    if vorher is not None:
        if haare is not None and anliegend is not None:  # am Rand eines Barts zählt nur das neue Bild, er endet dort oft früher
            schon = schon * (1 - cv2.dilate((haare - anliegend > 0.3).astype(np.float32), scheibe(6)))
        deckung = np.where(kopf > 0, np.maximum(deckung, schon), deckung)
    rein = np.clip((bild - (1 - deckung[..., None]) * grund) / np.maximum(deckung, 0.2)[..., None], 0, 1)
    anteil = np.clip(deckung * 2, 0, 1)[..., None]  # wo kaum etwas ist, gilt die Farbe daneben
    rein = rein * anteil + farbe * (1 - anteil)
    return Image.fromarray((np.dstack([rein, deckung]) * 255).round().astype(np.uint8), "RGBA")
