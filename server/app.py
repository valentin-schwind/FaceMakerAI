"""Liefert die Webseite aus und erzeugt die KI-Gesichter.

Start:  python server/app.py            (dann http://127.0.0.1:8000 öffnen)
"""

from __future__ import annotations

import argparse
import base64
import binascii
import io
import logging
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Callable

from fastapi import FastAPI, HTTPException, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel, Field

SEITE = Path(__file__).resolve().parent.parent / "web" / "dist"
MAX_BILD = 3_000_000  # Zeichen; ein Rendering mit 896 x 1120 Punkten liegt darunter, eine Seite mit 1152 x 1440 als JPEG auch
log = logging.getLogger("facemaker")


class Auftrag(BaseModel):
    bild: Annotated[str, Field(max_length=MAX_BILD)]
    tiefe: Annotated[str, Field(max_length=MAX_BILD)]
    haare: Annotated[str | None, Field(max_length=MAX_BILD)] = None  # Haarmaske, weiß auf schwarz
    stoff: Annotated[str | None, Field(max_length=MAX_BILD)] = None  # dasselbe für den Pullover
    linien: Annotated[str | None, Field(max_length=MAX_BILD)] = None  # Rendering ohne Bartstoppeln und Flecken, für die Kanten
    flecken: Annotated[str | None, Field(max_length=MAX_BILD)] = None  # Sommersprossen, Muttermale und Narbe auf Weiß
    treue: Annotated[str | None, Field(max_length=MAX_BILD)] = None  # wo das Gesicht von vorn in der Seite gut aufliegt
    seite: bool = False  # der gedrehte Kopf, auf dem schon das KI-Gesicht von vorn liegt
    werte: Annotated[dict[str, Annotated[float, Field(ge=0, le=1)]], Field(max_length=64)]
    seed: Annotated[int, Field(ge=0, le=2**32 - 1)] = 42


def lies_bild(daten: str) -> Image.Image:
    try:
        roh = base64.b64decode(daten.split(",", 1)[-1], validate=True)
        bild = Image.open(io.BytesIO(roh), formats=["PNG", "JPEG", "WEBP"])
        if max(bild.size) > 1440:
            raise ValueError("Bild zu groß")
        bild.load()
        return bild
    except (binascii.Error, ValueError, OSError, SyntaxError, Image.DecompressionBombError) as fehler:
        raise HTTPException(422, "Bild nicht lesbar") from fehler


def lade_modell():
    from bildmodell import Bildmodell

    return Bildmodell()


def baue_app(lade: Callable = lade_modell, seite: Path = SEITE) -> FastAPI:
    zustand: dict = {"modell": None, "fehler": None, "dauer": None}
    sperre = threading.Lock()

    def laden():
        try:
            zustand["modell"] = lade()
            log.info("Bildmodell bereit auf %s", zustand["modell"].name)
        except Exception as fehler:  # noqa: BLE001 - die Webseite soll auch ohne Modell laufen
            log.exception("Bildmodell konnte nicht geladen werden")
            zustand["fehler"] = type(fehler).__name__

    @asynccontextmanager
    async def lebenszeit(_: FastAPI):
        # Das Laden dauert, beim ersten Mal kommen einige GB Download dazu. Die Seite ist sofort da.
        threading.Thread(target=laden, daemon=True).start()
        yield

    app = FastAPI(title="FaceMakerAI", lifespan=lebenszeit)

    @app.get("/api/status")
    def status():
        modell = zustand["modell"]
        return {
            "bereit": modell is not None,
            "fehler": zustand["fehler"],
            "geraet": modell.name if modell else None,
            "dauer": zustand["dauer"],
        }

    @app.post("/api/gesicht")
    def gesicht(auftrag: Auftrag):
        modell = zustand["modell"]
        if modell is None:
            raise HTTPException(503, "Bildmodell noch nicht bereit")
        bild, tiefe = lies_bild(auftrag.bild), lies_bild(auftrag.tiefe)
        haare = lies_bild(auftrag.haare) if auftrag.haare else None
        stoff = lies_bild(auftrag.stoff) if auftrag.stoff else None
        linien = lies_bild(auftrag.linien) if auftrag.linien else None
        flecken = lies_bild(auftrag.flecken) if auftrag.flecken else None
        treue = lies_bild(auftrag.treue) if auftrag.treue else None
        with sperre:  # die Grafikkarte rechnet ein Bild nach dem anderen
            start = time.perf_counter()
            ergebnis = modell.erzeuge(bild, tiefe, auftrag.werte, auftrag.seed, haare, stoff, linien, flecken, auftrag.seite, treue)
            zustand["dauer"] = round(time.perf_counter() - start, 2)
        puffer = io.BytesIO()
        ergebnis.save(puffer, "WEBP", quality=92, exact=True)  # auch die Farben unter durchsichtigen Stellen
        return Response(puffer.getvalue(), media_type="image/webp", headers={"X-Dauer": str(zustand["dauer"])})

    if seite.is_dir():
        app.mount("/", StaticFiles(directory=seite, html=True))
    return app


if __name__ == "__main__":
    import uvicorn

    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", default="127.0.0.1", help="0.0.0.0 macht die Seite im ganzen Netzwerk erreichbar")
    p.add_argument("--port", type=int, default=8000)
    a = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    if not SEITE.is_dir():
        log.warning("Die Webseite ist noch nicht gebaut: cd web, dann npm install und npm run build")
    uvicorn.run(baue_app(), host=a.host, port=a.port)
