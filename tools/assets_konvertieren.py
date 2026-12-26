"""Wandelt die Modelle und Texturen des alten FaceMaker in ein kompaktes Format um.

Aufruf:  python tools/assets_konvertieren.py <altes Repo> web/public/assets

Ergebnis:
  modelle.json   Aufbau der Binärdatei (Teile, Morphziele, Offsets)
  modelle.bin    Eckpunkte, Normalen, UVs, Dreiecke, Morphziele (nur bewegte Punkte)
  texturen/      alle Texturebenen als WebP
"""

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

# Je Teil: Grundform und Morphziele. Die Namen sind die Dateinamen ohne Präfix.
TEILE = {
    "face": ("face_female", "face_", """
        male cartoon forehead_up forehead_down
        eyebrows_hooked eyebrows_pointed eyebrows_round eyebrows_straight
        nose_short nose_long nose_thin nose_thick nose_snub nose_hooked nose_bridgethick nose_bridgethin
        nose_cartilage_small nose_cartilage_big cheeks_scraggy cheeks_fat
        lips_upbig lips_downbig lips_full lips_thin lips_up lips_down lips_forward lips_backward
        lips_wide lips_narrow lips_upturned lips_downturned
        chin_cleft chin_pointed chin_short chin_long chin_square chin_round
        throat_thick throat_thin ears_big ears_small
        eyes_up eyes_down eyes_asian eyes_almond eyes_cavernous eyes_bulgy eyes_big eyes_small
        eyes_narrow eyes_wide eyes_downturned eyes_droopy eyes_round eyes_upturned
        eyes_slim eyes_open eyes_rotation_out eyes_rotation_in"""),
    "lashes": ("face_lashes_normal", "face_lashes_", """
        male cartoon almond asian cavernous bulgy small big down up wide narrow
        droopy downturned round upturned slim open rotation_out rotation_in"""),
    "eyes": ("eyes_normal", "eyes_", "cartoon big small up down narrow wide bulgy cavernous"),
    "shirt": ("shirt_female", "shirt_", "male cartoon"),
}

HAARE = "black brunette mediumblonde red brightblonde".split()
TEXTUREN = (
    ["skin_base", "skin_noDetails_dark", "skin_noDetails_bright", "skin_details", "skin_male"]
    + [f"hair_{f}" for f in HAARE]
    + [f"eyebrows_{f}_{s}" for f in HAARE for s in ("thin", "normal", "thick")]
    + ["skin_eyeshadow", "skin_lipstick", "skin_rouge", "lashes_female", "lashes_male", "shirt_grey"]
    + [f"eye_{f}" for f in "white details black brown amber green blue brightblue grey".split()]
)

SCHWELLE = 1e-5  # kleinere Verschiebungen sind Rundungsfehler des Exports


def iris(name: str, bild: Image.Image, braun: Image.Image) -> Image.Image:
    """Helle Augen hatten eine graue Pupille, schwarze waren eine Scheibe ohne Zeichnung."""
    if name == "eye_black":  # auch fast schwarze Augen sind ein sehr dunkles Braun
        bild = braun
    feld = np.array(bild.convert("RGBA")).astype(float)
    farbe = feld[..., :3]
    if name == "eye_black":
        farbe *= 0.45
    elif name in ("eye_brightblue", "eye_grey"):
        pupille = farbe[feld.shape[0] // 2, feld.shape[1] // 2].copy()
        farbe[:] = (farbe - pupille) * (1.25 if name == "eye_grey" else 1.05) * 255 / (255 - pupille)
    return Image.fromarray(feld.clip(0, 255).round().astype(np.uint8), "RGBA")


def lies(pfad: Path) -> dict:
    return json.loads(pfad.read_text(encoding="latin-1"))


def dreiecke(modell: dict):
    """Zerlegt das alte three.js-Format (Version 3.1) in Punkt-, UV- und Normalenindizes."""
    f, i, punkte, uvs, normalen = modell["faces"], 0, [], [], []
    while i < len(f):
        art = f[i]
        i += 1
        if art & 1:
            raise ValueError("Vierecke kommen in den FaceMaker-Modellen nicht vor")
        punkte.append(f[i:i + 3])
        i += 3
        i += bool(art & 2)  # Material
        i += bool(art & 4)  # UV je Fläche
        if art & 8:
            uvs.append(f[i:i + 3])
            i += 3
        i += bool(art & 16)  # Normale je Fläche
        if art & 32:
            normalen.append(f[i:i + 3])
            i += 3
        i += bool(art & 64)
        i += 3 * bool(art & 128)
    return np.array(punkte), np.array(uvs), np.array(normalen)


def main(alt: Path, ziel: Path) -> None:
    modelle = alt / "web" / "models"
    puffer, laenge = [], 0

    def ablegen(werte, typ):
        nonlocal laenge
        roh = np.ascontiguousarray(werte, dtype=typ).tobytes()
        roh += b"\0" * (-len(roh) % 4)
        start = laenge
        puffer.append(roh)
        laenge += len(roh)
        return start

    beschreibung = {}
    for teil, (grund, praefix, namen) in TEILE.items():
        m = lies(modelle / f"{grund}.js")
        p = np.array(m["vertices"], dtype=np.float64).reshape(-1, 3)
        n = np.array(m["normals"], dtype=np.float64).reshape(-1, 3)
        uv = np.array(m["uvs"][0], dtype=np.float64).reshape(-1, 2)
        fp, fu, fn = dreiecke(m)

        # Ein WebGL-Eckpunkt braucht genau eine Kombination aus Punkt, UV und Normale.
        ecken = np.stack([fp.ravel(), fu.ravel(), fn.ravel()], axis=1)
        eindeutig, index = np.unique(ecken, axis=0, return_inverse=True)
        index = index.ravel()

        morphs = []
        for name in namen.split():
            q = np.array(lies(modelle / f"{praefix}{name}.js")["vertices"], dtype=np.float64).reshape(-1, 3)
            assert q.shape == p.shape, name
            d = q - p
            bewegt = np.flatnonzero(np.abs(d).max(axis=1) > SCHWELLE)
            skala = float(np.abs(d).max()) / 32767
            morphs.append({
                "name": name,
                "anzahl": len(bewegt),
                "skala": skala,
                "punkte": ablegen(bewegt, "<u2"),
                "deltas": ablegen(np.round(d[bewegt] / skala), "<i2"),
            })

        beschreibung[teil] = {
            "punkte": len(p),
            "ecken": len(eindeutig),
            "indizes": len(index),
            "position": ablegen(p, "<f4"),
            "eckpunkt": ablegen(eindeutig[:, 0], "<u2"),
            "normale": ablegen(n[eindeutig[:, 2]], "<f4"),
            "uv": ablegen(uv[eindeutig[:, 1]], "<f4"),
            "index": ablegen(index, "<u2"),
            "morphs": morphs,
        }

    ziel.mkdir(parents=True, exist_ok=True)
    (ziel / "modelle.bin").write_bytes(b"".join(puffer))
    (ziel / "modelle.json").write_text(json.dumps(beschreibung, separators=(",", ":")))

    (ziel / "texturen").mkdir(exist_ok=True)
    for name in TEXTUREN:
        bild = Image.open(modelle / f"{name}.png")
        if name.startswith("eye_"):
            bild = iris(name, bild, Image.open(modelle / "eye_brown.png"))
        bild.save(ziel / "texturen" / f"{name}.webp", quality=92, method=6)


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
