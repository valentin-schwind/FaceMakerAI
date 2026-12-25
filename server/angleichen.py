"""Gleicht das KI-Gesicht dort an das Rendering an, wo das Bildmodell eigene Wege geht.

Mund: Das Modell zieht sehr schmale und sehr breite Münder zum üblichen Mund zurück. Deshalb bekommt es eine
Vorlage mit üblicher Breite, und danach werden die Lippen weich auf ihren Platz im Rendering verschoben.
Haare: Neben dunkler Haut hellt das Modell Haare stark auf. Sie werden auf die Farbe des Renderings begrenzt.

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
LIPPEN = AUSSEN + [78, 308] + INNEN_OBEN + INNEN_UNTEN
NASE = 1
OVAL = [
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
    152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]
# Umriss, Nase, Augen, Wangen und Kinn bleiben beim Verschieben der Lippen an ihrem Platz.
FEST = OVAL + [1, 2, 98, 327, 129, 358, 33, 133, 362, 263, 159, 145, 386, 374, 50, 280, 199]

UEBLICH = (0.36, 0.46)  # Mundbreite zu Gesichtsbreite, die das Bildmodell noch sauber zeichnet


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


def ueblicher_mund(bilder: list[Image.Image], punkte: np.ndarray) -> list[Image.Image]:
    """Bringt in Rendering, Tiefenkarte und Kantenvorlage extrem schmale oder breite Münder vor dem Bildmodell auf eine übliche Breite."""
    if frontal(punkte) < 0.2:  # am Rand des Gesichts würde das die Wange oder das Profil ausbeulen
        return bilder

    def abstand(paar):
        return np.linalg.norm(punkte[paar[0]] - punkte[paar[1]])

    breite = abstand(MUNDWINKEL) / abstand(SCHLAEFEN)
    ziel = min(max(breite, UEBLICH[0]), UEBLICH[1])
    if abs(ziel - breite) < 0.005:
        return bilder
    mitte = punkte[MUNDWINKEL].mean(0)
    nach = punkte[LIPPEN].copy()
    nach[:, 0] = mitte[0] + (nach[:, 0] - mitte[0]) * ziel / breite
    return verzerre(bilder, punkte[LIPPEN], nach, punkte[FEST])


def mund(ki: Image.Image, punkte_ki: np.ndarray, punkte: np.ndarray, spalt: float = 0.4) -> Image.Image:
    """Setzt die Lippen des KI-Bilds auf die des Renderings. Ein geöffneter Mund wird enger, aber nicht umgestülpt."""
    if frontal(punkte) < -0.1:  # im Profil sind die Landmarken der abgewandten Seite nur geraten
        return ki
    ziel = punkte.copy()
    mitte = (punkte[INNEN_OBEN] + punkte[INNEN_UNTEN]) / 2
    halb = (punkte_ki[INNEN_UNTEN] - punkte_ki[INNEN_OBEN]) * spalt / 2
    ziel[INNEN_OBEN], ziel[INNEN_UNTEN] = mitte - halb, mitte + halb
    return verzerre([ki], punkte_ki[LIPPEN], ziel[LIPPEN], punkte_ki[FEST])[0]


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


def haare(ki: Image.Image, rendering: Image.Image, maske: Image.Image, dunkle_haut: float, farbton: float = 0) -> Image.Image:
    """Haare werden im Mittel nie heller als im Rendering.

    Je dunkler die Haut (`dunkle_haut` von 0 bis 1), desto mehr übernehmen sie auch dessen Farbton und Kontrast.
    Sonst wirken sie durch helle Strähnen blond. Bei heller Haut trifft das Bildmodell den Ton selbst besser. `farbton` ist
    der Anteil, den sie mindestens vom Farbton des Renderings übernehmen.
    """
    deckung = np.array(maske.convert("L")).astype(np.float32) / 255
    sicher = deckung > 0.9
    if sicher.sum() < 200:
        return ki
    vorher = _lab(ki)
    vorbild, eigene = _lab(rendering)[sicher], vorher[sicher]
    ist, mitte = eigene.mean(0), eigene.mean(0)
    mitte[0] = min(ist[0], vorbild[:, 0].mean())
    mitte[1:] += max(dunkle_haut, farbton) * (vorbild.mean(0) - ist)[1:]
    kontrast = np.minimum(1, vorbild.std(0) / np.maximum(eigene.std(0), 1e-3))
    kontrast = 1 + dunkle_haut * (kontrast - 1)
    kontrast[0] *= mitte[0] / max(ist[0], 1e-3)
    nachher = mitte + (vorher - ist) * kontrast
    return _uebernimm(vorher, nachher, deckung)
