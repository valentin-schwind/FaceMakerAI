import base64
import io
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

import angleichen
from app import baue_app
from bildmodell import AUGEN, GESCHLECHT, HAARE, HAUT, LAENGEN, abschnitte, beschreibungen, zwischen


class Attrappe:
    name = "Attrappe"

    def erzeuge(self, bild, tiefe, werte, seed, haare, stoff, linien, flecken, seite):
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
    {"bild": "kein Bild"}, {"tiefe": als_text(1409)}, {"haare": "kein Bild"}, {"stoff": "kein Bild"}, {"linien": "kein Bild"}, {"werte": {"noseWidth": 2}}, {"seed": -1},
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
    assert len(GESCHLECHT) == 2 and len(AUGEN) == 7 and len(LAENGEN) == 5


def test_beschreibungen_nennen_die_frisur():
    def einzige(**werte):
        (prompt, anteil), = beschreibungen({"faceGender": 0, "eyeColor": 0, **werte})
        assert anteil == pytest.approx(1)
        return prompt

    assert "short medium blonde hair combed back" in einzige()
    assert einzige(hairWaves=0.3) == einzige()  # ohne offenes Haar gibt es keine Wellen
    assert "long loose soft curly medium blonde hair" in einzige(hairLength=1, hairWaves=1)
    assert "chin-length soft straight ginger red hair" in einzige(hairLength=0.5, hairColor=0.75)


def test_alter_steht_im_text():
    alle = {j: beschreibungen({"faceGender": 0, "faceAge": (j - 20) / 60}) for j in (20, 50, 80)}
    assert all(f"{j} years old" in p for j, liste in alle.items() for p, _ in liste)


def test_merkmale_setzen_stufenlos_ein():
    grund = {"faceGender": 1, "faceAge": 1 / 6, "hairGrey": 0, "beardDensity": 1, "beardShape": 0}
    assert abschnitte({}) == abschnitte(grund) == []  # ohne Merkmal bleibt der Text wie bisher
    assert abschnitte({"faceAge": 0}) == []  # unter 30 gibt es keine Falten
    werte = {"faceAge": 1, "beardLength": 0.01, "beardShape": 0.3, "originAfrican": 0.4, "hairGrey": 1, "skinScar": 1}
    (falten, _), (bart, barttexte), (grau, _), (herkunft, _) = abschnitte(werte)
    assert (falten, bart, grau, herkunft) == pytest.approx((1, 0.04, 1, 0.4))
    assert sum(a for _, a in barttexte) == pytest.approx(1)
    (_, [(voll, _)]), = abschnitte({"faceGender": 1, "beardLength": 0.75})
    assert "adult man" in voll and "thick full beard" in voll


def test_haare_folgen_dem_rendering():
    maske = Image.new("L", (64, 64), 0)
    maske.paste(255, (0, 0, 64, 32))
    hell, dunkel = (Image.new("RGB", (64, 64), f) for f in ((200, 180, 120), (60, 40, 30)))

    def oben_unten(*a):
        ergebnis = np.array(angleichen.haare(*a)).astype(int)
        return ergebnis[10, 32], ergebnis[55, 32]

    oben, unten = oben_unten(hell, dunkel, maske, 1)
    assert np.abs(oben - (60, 40, 30)).max() <= 2 and np.abs(unten - (200, 180, 120)).max() <= 2
    oben, _ = oben_unten(hell, dunkel, maske, 0)  # auch bei heller Haut nicht heller, aber im eigenen Ton
    assert oben.max() < 80
    farbig = Image.new("RGB", (64, 64), (60, 20, 10))
    ohne, mit = (np.array(angleichen.haare(farbig, dunkel, maske, 0, f)).astype(int)[10, 32] for f in (0, 1))
    assert mit[0] - mit[2] < ohne[0] - ohne[2] - 10  # auf Wunsch auch im Farbton
    oben, _ = oben_unten(dunkel, hell, maske, 0)  # nie aufhellen
    assert np.abs(oben - (60, 40, 30)).max() <= 2


def test_pullover_behaelt_die_farbe_des_renderings():
    maske = Image.new("L", (64, 64), 0)
    maske.paste(255, (0, 32, 64, 64))
    beige, grau = (Image.new("RGB", (64, 64), f) for f in ((205, 190, 175), (140, 140, 142)))
    ergebnis = np.array(angleichen.stoff(beige, grau, maske)).astype(int)
    assert np.abs(ergebnis[55, 32] - (140, 140, 142)).max() <= 2
    assert np.abs(ergebnis[5, 32] - (205, 190, 175)).max() <= 2


def test_verzerren_bewegt_nur_die_gewuenschten_punkte():
    bild = Image.new("RGB", (128, 128), "black")
    bild.paste("white", (60, 60, 69, 69))
    fest = np.array([[20.0, 20], [108, 20], [20, 108], [108, 108]])
    neu, = angleichen.verzerre([bild], np.array([[64.0, 64]]), np.array([[74.0, 64]]), fest)
    ys, xs = np.nonzero(np.array(neu.convert("L")) > 128)
    assert xs.mean() == pytest.approx(74, abs=1.5) and ys.mean() == pytest.approx(64, abs=1.5)


def test_im_profil_bleibt_der_mund_wie_er_ist():
    punkte = np.zeros((478, 2))
    punkte[angleichen.SCHLAEFEN, 0] = 100, 300
    for nase, wert in ((200, 1), (150, 1 / 3), (100, 0), (80, -20 / 220)):
        punkte[angleichen.NASE, 0] = nase
        assert angleichen.frontal(punkte) == pytest.approx(wert)
    punkte[angleichen.NASE, 0] = 60
    bild = Image.new("RGB", (400, 500))
    assert angleichen.ueblicher_mund([bild, bild], punkte) == [bild, bild]
    assert angleichen.mund(bild, punkte, punkte) is bild
