import base64
import io
import time

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import baue_app
from bildmodell import AUGEN, GESCHLECHT, HAARE, HAUT, beschreibungen, zwischen


class Attrappe:
    name = "Attrappe"

    def erzeuge(self, bild, tiefe, werte, seed):
        self.letzte = (bild.size, tiefe.size, werte, seed)
        return bild


def als_text(kante=64):
    puffer = io.BytesIO()
    Image.new("RGB", (kante, kante), "red").save(puffer, "PNG")
    return "data:image/png;base64," + base64.b64encode(puffer.getvalue()).decode()


def warte(kunde, feld):
    for _ in range(100):
        s = kunde.get("/api/status").json()
        if s[feld]:
            return s
        time.sleep(0.01)
    raise AssertionError(feld)


@pytest.fixture
def aufbau(tmp_path):
    (tmp_path / "index.html").write_text("Seite")
    modell = Attrappe()
    with TestClient(baue_app(lambda: modell, tmp_path)) as kunde:
        warte(kunde, "bereit")
        yield kunde, modell


def test_erzeugt_ein_bild_und_liefert_die_seite(aufbau):
    kunde, modell = aufbau
    a = kunde.post("/api/gesicht", json={"bild": als_text(), "tiefe": als_text(), "werte": {"noseWidth": 0.2}, "seed": 3})
    assert a.status_code == 200 and Image.open(io.BytesIO(a.content)).format == "WEBP"
    assert modell.letzte == ((64, 64), (64, 64), {"noseWidth": 0.2}, 3)
    assert kunde.get("/").text == "Seite"


@pytest.mark.parametrize("aenderung", [
    {"bild": "kein Bild"}, {"tiefe": als_text(1025)}, {"werte": {"noseWidth": 2}}, {"seed": -1},
])
def test_weist_unbrauchbares_ab(aufbau, aenderung):
    auftrag = {"bild": als_text(), "tiefe": als_text(), "werte": {}, "seed": 1} | aenderung
    assert aufbau[0].post("/api/gesicht", json=auftrag).status_code == 422


def test_seite_laeuft_auch_wenn_das_modell_nicht_laedt(tmp_path):
    def kaputt():
        raise RuntimeError("geheimer Pfad")

    with TestClient(baue_app(kaputt, tmp_path)) as kunde:
        assert warte(kunde, "fehler")["fehler"] == "RuntimeError"
        auftrag = {"bild": als_text(), "tiefe": als_text(), "werte": {}}
        assert kunde.post("/api/gesicht", json=auftrag).status_code == 503


def test_beschreibungen_sind_stetig():
    assert zwischen(0.5, HAUT) == [(HAUT[1], 1.0)]
    assert zwischen(1, HAARE) == [(HAARE[-1], 1.0)]
    for werte in ({}, {"faceGender": 0.3, "skinColor": 0.1, "hairColor": 0.6, "eyeColor": 0.9}):
        liste = beschreibungen(werte)
        assert sum(g for _, g in liste) == pytest.approx(1)
        assert all("adult" in p and "30 years old" in p for p, _ in liste)
    assert len(GESCHLECHT) == 2 and len(AUGEN) == 7
