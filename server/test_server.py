import base64
import io
import time

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

import angleichen
from app import baue_app
from bildmodell import MITTE, STANDARD, STUFEN, anteil_extrem, beschreibungen, ekel, fototext, helle_haut, kantenbild, schattenzonen, staerke_ausdruck


class Attrappe:
    name = "Attrappe"

    def erzeuge(self, bild, tiefe, werte, seed, haare, stoff, linien, flecken, seite, treue):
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
    {"bild": "kein Bild"}, {"tiefe": als_text(1441)}, {"haare": "kein Bild"}, {"stoff": "kein Bild"}, {"linien": "kein Bild"},
    {"flecken": "kein Bild"}, {"treue": "kein Bild"}, {"werte": {"noseWidth": 2}}, {"seed": -1},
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


def anteile(werte):
    liste = beschreibungen(werte)
    assert sum(a for _, a in liste) == pytest.approx(1) and all(a > 0 for _, a in liste)
    return dict(liste)


def test_beschreibungen_sind_stetig():
    wuerfel = np.random.default_rng(1)
    for _ in range(30):
        werte = {name: float(wuerfel.random()) for name in STUFEN}
        vorher = anteile(werte)
        assert len(vorher) <= len(STUFEN) + 1
        for name in STUFEN:
            nachher = anteile(werte | {name: min(1.0, werte[name] + 1e-5)})
            sprung = sum(abs(vorher.get(p, 0) - nachher.get(p, 0)) for p in vorher.keys() | nachher.keys())
            assert sprung < 1e-3, name


def test_beschreibungen_nennen_die_merkmale():
    grund = {name: STANDARD.get(name, 0) for name in STUFEN if name not in MITTE}

    def einzige(**werte):
        (satz, _), = beschreibungen({**grund, "faceGender": 0, "skinColor": 0, "eyeColor": 0, "hairColor": 0, "skinDetails": 0.5, **werte})
        return satz

    assert "adult" in einzige()
    assert einzige(hairWaves=1) == einzige()  # ohne offenes Haar gibt es keine Wellen
    assert einzige(hairLength=1, hairWaves=1) != einzige(hairLength=1)
    assert "afro" in einzige(hairLength=1, hairCoils=1) and "afro" not in einzige(hairCoils=1)
    assert "bangs" in einzige(hairLength=1, hairBangs=1) and "bangs" not in einzige(hairBangs=1)
    assert "95 years old" in einzige(faceAge=1) and "wrinkled" in einzige(faceAge=1)
    assert "beard" in einzige(faceGender=1, beardLength=1) and "beard" not in einzige(faceGender=1)
    assert "clean-shaven" in einzige(faceGender=1) and "clean-shaven" not in einzige()
    assert "smooth" in einzige(skinDetails=0) and "rough" in einzige(skinDetails=1)
    assert "neutral" in einzige() and "neutral" not in einzige(expression=1)
    assert "smile" in einzige(expression=1) and "sad" in einzige(expression=0.6) and "angry" in einzige(expression=0)
    assert "freckles" in einzige(skinFreckles=1) and "freckles" not in einzige()


def test_staerke_des_ausdrucks():
    werte = [staerke_ausdruck({"expression": x}) for x in (0, 0.6, 0.7, 0.8, 0.9, 1)]
    assert werte == pytest.approx([1, 1, 0.5, 0, 0.5, 1]) and staerke_ausdruck({}) == 0


def test_dunkle_haut_zeigt_dieselben_linien_wie_helle():
    def linien(haut: int) -> int:
        bild = np.full((200, 200, 3), haut, np.uint8)
        bild[80:100, 60:140] = haut * 0.7  # eine Braue
        return int((np.array(kantenbild(helle_haut(Image.fromarray(bild), np.ones((200, 200), np.float32)))) > 0).sum())

    assert linien(110) > 100 and linien(45) == pytest.approx(linien(110), rel=0.1)


def test_ekel_gilt_nur_auf_seiner_stufe():
    assert [ekel({"expression": x}) for x in (0, 0.1, 0.2, 0.3, 0.4, 0.8, 1)] == pytest.approx([0, 0.5, 1, 0.5, 0, 0, 0])
    assert ekel({}) == 0


def test_pullover_behaelt_die_farbe_des_renderings():
    maske = Image.new("L", (64, 64), 0)
    maske.paste(255, (0, 32, 64, 64))
    beige, grau = (Image.new("RGB", (64, 64), f) for f in ((205, 190, 175), (140, 140, 142)))
    ergebnis = np.array(angleichen.stoff(beige, grau, maske)).astype(int)
    assert np.abs(ergebnis[55, 32] - (140, 140, 142)).max() <= 2
    assert np.abs(ergebnis[5, 32] - (205, 190, 175)).max() <= 2


def test_haarfarbe_folgt_dem_rendering():
    rot, braun = Image.new("RGB", (64, 64), (90, 45, 30)), Image.new("RGB", (64, 64), (60, 42, 28))
    haare = np.zeros((64, 64), np.float32)
    haare[:32] = 1
    ergebnis = np.array(angleichen.haarfarbe(rot, braun, haare)).astype(int)
    assert ergebnis[5, 32, 0] - ergebnis[5, 32, 1] < 30  # vorher 45
    assert abs(ergebnis[5, 32].mean() - 55) < 6  # die Helligkeit bleibt
    assert np.abs(ergebnis[55, 32] - (90, 45, 30)).max() <= 2


def test_flecken_kommen_nur_auf_der_haut_zurueck():
    glatt, fleckig = Image.new("RGB", (400, 400), (200, 160, 140)), Image.new("RGB", (400, 400), (200, 160, 140))
    for ort in ((100, 100, 104, 104), (100, 300, 104, 304)):
        fleckig.paste((120, 80, 60), ort)
    haut = np.zeros((400, 400), np.float32)
    haut[:200] = 1
    ergebnis = np.array(angleichen.flecken(glatt, fleckig, haut)).astype(int)
    assert ergebnis[102, 102, 0] < 155
    assert np.abs(ergebnis[302, 102] - (200, 160, 140)).max() <= 1
    assert np.abs(ergebnis[150, 150] - (200, 160, 140)).max() <= 1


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


def test_extreme_formen_binden_das_bildmodell_stufenlos():
    assert anteil_extrem({}) == anteil_extrem({"noseWidth": 0.7, "skinColor": 1}) == 0
    assert anteil_extrem({"noseWidth": 0}) == anteil_extrem({"noseWidth": 1, "mouthWidth": 0.6}) == 1
    assert 0 < anteil_extrem({"noseWidth": 0.8}) < anteil_extrem({"noseWidth": 0.9}) < 1


def test_kanten_bleiben_am_kopfhaar_auch_bei_tiefen_falten():
    streifen = np.full((200, 160), 120, np.uint8)
    streifen[::16] = 240  # feine Linien überall
    bild = Image.fromarray(streifen).convert("RGB")
    haare = np.zeros((200, 160), np.float32)
    haare[:, :80] = 1
    jung, alt = (np.array(kantenbild(bild, None, haare, tief).convert("L")) > 0 for tief in (0, 1))
    assert jung[10:70, 90:150].any() and not alt[10:70, 90:150].any()
    assert (alt[10:70, 10:70] == jung[10:70, 10:70]).all() and not alt[120:190, 10:70].any()


def test_freistellen_trennt_kopf_und_hintergrund():
    bild = Image.new("RGB", (448, 560), (56, 56, 56))
    tiefe = Image.new("RGB", bild.size)
    for b, farbe in ((bild, (200, 160, 140)), (tiefe, "white")):
        b.paste(farbe, (150, 150, 300, 560))
    bild.paste((200, 150, 125), (310, 200, 314, 400))  # eine Strähne neben dem Kopf
    haare = np.zeros((560, 448), np.float32)
    haare[180:420, 290:300] = 1
    ohne, mit = (np.array(angleichen.freistellen(bild, tiefe, h)) for h in (None, haare))
    for ergebnis in (ohne, mit):
        assert ergebnis[300, 225, 3] == 255 and ergebnis[50, 50, 3] == 0
        assert np.abs(ergebnis[300, 225, :3].astype(int) - (200, 160, 140)).max() <= 2
    assert mit[300, 312, 3] > 200 and ohne[300, 312, 3] < 60


def test_freistellen_laesst_graues_haar_am_kopf_ohne_loecher():
    bild = Image.new("RGB", (448, 560), (56, 56, 56))
    tiefe = Image.new("RGB", bild.size)
    tiefe.paste("white", (100, 100, 350, 560))
    bild.paste((200, 160, 140), (100, 100, 350, 560))
    bild.paste((60, 58, 56), (100, 150, 140, 190))  # dunkles Haar in der Farbe des Hintergrunds
    haare = np.zeros((560, 448), np.float32)
    haare[100:235, 100:350] = 1
    lose, anliegend = (np.array(angleichen.freistellen(bild, tiefe, haare, h)) for h in (None, haare))
    assert lose[170, 120, 3] < 60 and anliegend[170, 120, 3] == 255
    pony = np.array(angleichen.freistellen(bild, tiefe, haare, dicht_bis=0.4))
    assert pony[170, 128, 3] == 255


def test_freistellen_laesst_den_grauen_pullover_ganz():
    bild = Image.new("RGB", (448, 560), (120, 120, 120))
    tiefe = Image.new("RGB", bild.size)
    for x, y, farbe in ((150, 100, (200, 160, 140)), (50, 400, (122, 122, 122))):
        for b, f in ((bild, farbe), (tiefe, "white")):
            b.paste(f, (x, y, 448 - x, 560))
    stoff = np.zeros((560, 448), np.float32)
    stoff[400:, 50:398] = 1
    haare = np.zeros((560, 448), np.float32)
    haare[100:200, 150:298] = 1
    ergebnis = np.array(angleichen.freistellen(bild, tiefe, haare, None, stoff))
    assert (ergebnis[405:, 60:390, 3] == 255).all() and ergebnis[390, 60, 3] < 20


def test_brauen_bekommen_die_farbe_des_renderings():
    def gesicht(haut, braue):
        bild = Image.new("RGB", (400, 400), haut)
        for x in (100, 220):
            bild.paste(braue, (x, 150, x + 80, 166))
        return bild

    punkte = np.zeros((478, 2))
    punkte[[1, 234, 454]] = [(200, 220), (60, 200), (340, 200)]
    for x, ecken in zip((100, 220), angleichen.BRAUEN):
        punkte[ecken] = [(x + 8 + 16 * (i if i < 5 else 9 - i), 150 + 16 * (i // 5)) for i in range(10)]
    braun = gesicht((200, 160, 140), (120, 85, 65))
    schwarz, gleich = (
        np.array(angleichen.brauenfarbe(braun, punkte, gesicht((150, 120, 100), f), punkte)).astype(int)
        for f in ((40, 32, 28), (92, 65, 48)))
    assert schwarz[158, 140].max() < 75 and np.abs(schwarz[120, 140] - (200, 160, 140)).max() <= 2
    assert np.abs(gleich[158, 140] - (120, 85, 65)).max() <= 4
    kurz = np.array(angleichen.brauenfarbe(braun, punkte, gesicht((150, 120, 100), (92, 65, 48)), punkte, laenge=0)).astype(int)
    assert np.abs(kurz[158, 104] - (200, 160, 140)).max() <= 8 and np.abs(kurz[158, 165] - (120, 85, 65)).max() <= 4


def test_stoppeln_verschwinden():
    bild = Image.new("RGB", (400, 400), (200, 160, 140))
    for x in range(130, 270, 8):
        bild.paste((120, 96, 84), (x, 280, x + 2, 300))
        bild.paste((120, 96, 84), (x, 100, x + 2, 120))
    punkte = np.zeros((478, 2))
    punkte[[1, 234, 454]] = [(200, 220), (60, 200), (340, 200)]
    punkte[angleichen.BARTZONE] = [
        *[(200 - 130 * np.cos(np.pi * i / 16), 240 + 120 * np.sin(np.pi * i / 16)) for i in range(17)],
        (290, 240), (230, 235), (200, 235), (170, 235), (110, 240)]
    punkte[angleichen.LIPPEN] = (200, 330)
    glatt = np.array(angleichen.rasiere(bild, punkte, 1)).astype(int)
    assert np.abs(glatt[285:295, 160:240] - (200, 160, 140)).max() <= 25
    assert (glatt[100:120] == np.array(bild)[100:120]).all()


def test_stirnfalten_verschwinden_nur_zwischen_den_brauen():
    bild = np.full((400, 400, 3), 180, np.uint8)
    bild[:, 199:202] = 120  # eine senkrechte Falte durch das ganze Gesicht
    bild[150] = 120  # und eine Querfalte
    punkte = np.zeros((478, 2))
    punkte[[55, 285, 8, 9]] = [(160, 160), (240, 160), (200, 165), (200, 145)]
    punkte[[1, 234, 454]] = [(200, 220), (100, 200), (300, 200)]
    neu = np.array(angleichen.entspanne(Image.fromarray(bild), punkte, 1.0)).astype(int)
    assert abs(neu[165, 200, 0] - neu[165, 215, 0]) < 25 and neu[165, 200, 0] > 150
    assert neu[150, 215, 0] < 160 and (neu[320] == bild[320]).all()


def test_korn_ist_fein_und_laesst_die_deckung():
    bild = Image.new("RGBA", (64, 80), (180, 150, 130, 90))
    wo = np.zeros((80, 64), np.float32)
    wo[:, :32] = 1
    neu = np.array(angleichen.korn(bild, wo)).astype(int)
    assert (neu[..., 3] == 90).all() and (neu[:, 32:, :3] == (180, 150, 130)).all()
    assert 0.5 < neu[:, :32, 0].std() < 4 and abs(neu[:, :32, 0].mean() - 180) < 1


def test_ton_gleicht_nur_die_haut_im_grossen_an():
    haut = np.zeros((128, 128), np.float32)
    haut[:, :64] = 1
    ki = np.full((128, 128, 3), 120, np.uint8)
    ki[60:62, 30:32] = 90  # eine Falte
    ergebnis = np.array(angleichen.ton(Image.fromarray(ki), Image.new("RGB", (128, 128), (160,) * 3), haut, 1)).astype(int)
    assert abs(ergebnis[20, 20, 0] - 160) <= 3 and ergebnis[20, 110, 0] == 120
    assert ergebnis[20, 31, 0] - ergebnis[60, 31, 0] > 25


def test_relief_uebertraegt_schatten_nur_in_der_zone():
    punkte = np.zeros((478, 2))
    winkel = np.linspace(0, 2 * np.pi, len(angleichen.OVAL), endpoint=False)
    punkte[angleichen.OVAL] = np.stack([200 + 140 * np.sin(winkel), 200 - 180 * np.cos(winkel)], -1)
    punkte[angleichen.LIPPEN] = (200, 300)
    punkte[[*angleichen.AUGEN[0], *angleichen.BRAUEN[0]]] = (120, 130)
    punkte[[*angleichen.AUGEN[1], *angleichen.BRAUEN[1]]] = (280, 130)
    nase = angleichen.RELIEF["nase"][0]
    punkte[nase] = [(200 + 35 * np.sin(k), 200 + 50 * np.cos(k)) for k in np.linspace(0, 2 * np.pi, len(nase))]
    punkte[[1, 234, 454]] = [(200, 220), (60, 200), (340, 200)]
    ki = Image.new("RGB", (400, 400), (200, 160, 140))
    vorlage = Image.new("RGB", (400, 400), (150, 110, 90))
    vorlage.paste((110, 80, 65), (175, 170, 190, 230))  # ein Schatten neben dem Nasenrücken
    neu = np.array(angleichen.relief(ki, punkte, vorlage, punkte, {"nase": 1.0})).astype(int)
    assert neu[200, 182].mean() < 160 and np.abs(neu[200, 100] - (200, 160, 140)).max() <= 1
    assert angleichen.relief(ki, punkte, vorlage, punkte, {"nase": 0.0}) is ki


def test_hautton_folgt_dem_rendering_und_laesst_die_augen():
    punkte = np.zeros((478, 2))
    punkte[[1, 234, 454]] = [(200, 220), (60, 200), (340, 200)]
    punkte[[50, 280, 117, 346]] = [(120, 230), (280, 230), (130, 215), (270, 215)]
    for ecken, x in zip(angleichen.AUGEN, (130, 270)):
        punkte[ecken] = [(x + 20 * np.cos(k), 150 + 10 * np.sin(k)) for k in np.linspace(0, 2 * np.pi, len(ecken), endpoint=False)]
    ki = Image.new("RGB", (400, 400), (200, 160, 145))
    haut = np.ones((400, 400), np.float32)
    haut[:, 390:] = 0

    def nach(farbe):
        return np.array(angleichen.hautton(ki, punkte, Image.new("RGB", (400, 400), farbe), punkte, haut)).astype(int)

    dunkel, hell = nach((75, 45, 32)), nach((160, 135, 120))
    assert dunkel[300, 200].sum() < 0.7 * hell[300, 200].sum()
    assert np.abs(dunkel[150, 130] - (200, 160, 145)).max() <= 2 and np.abs(dunkel[300, 399] - (200, 160, 145)).max() <= 2


def test_poren_werden_glatter_oder_kraeftiger():
    punkte = np.zeros((478, 2))
    punkte[[1, 234, 454]] = [(200, 220), (60, 200), (340, 200)]
    zufall = cv2.GaussianBlur(np.random.default_rng(1).normal(0, 12, (400, 400)), (0, 0), 1)[..., None]
    ki = Image.fromarray((np.array([200, 160, 140]) + zufall).clip(0, 255).astype(np.uint8))
    haut = np.zeros((400, 400), np.float32)
    haut[:, :300] = 1
    unruhe = {s: np.array(angleichen.poren(ki, punkte, haut, s))[200:380, :, 0] for s in (0.2, 1, 3)}
    assert unruhe[0.2][:, 50:250].std() < 0.8 * unruhe[1][:, 50:250].std() < 0.7 * unruhe[3][:, 50:250].std()
    assert np.array_equal(unruhe[0.2][:, 330:], unruhe[1][:, 330:])


def test_schnurrbart_liegt_nur_am_mund():
    punkte = np.zeros((478, 2))
    punkte[[1, 234, 454, 61, 291]] = [(200, 200), (60, 180), (340, 180), (150, 260), (250, 260)]
    ki, start = Image.new("RGB", (400, 400), (200, 160, 140)), Image.new("RGB", (400, 400), (40, 30, 20))
    haare = np.zeros((400, 400), np.float32)
    haare[230:250, 140:260] = haare[230:250, 20:60] = 1
    neu = np.array(angleichen.schnurrbart(ki, punkte, start, haare, 1.0)).astype(int)
    assert neu[240, 200].mean() < 60 and neu[240, 40].mean() > 160 and neu[300, 200].mean() > 160


def test_fototext_beschreibt_echte_haut_und_behaelt_die_merkmale():
    satz, _ = beschreibungen({**STANDARD, "faceGender": 1, "expression": 0.6})[0]
    foto = fototext(satz)
    assert foto.startswith("RAW photo") and "30 year old" in foto and "pores" in foto
    assert "sad" in foto and "eyes" in foto and "dark grey background" not in foto and "clean-shaven" not in foto


def test_hals_wird_nicht_bunter_als_die_wangen():
    punkte = np.zeros((478, 2), np.float32)
    winkel = np.linspace(0, 2 * np.pi, 478)
    punkte[:] = np.stack([200 + 90 * np.cos(winkel), 160 + 110 * np.sin(winkel)], -1)
    punkte[angleichen.SCHLAEFEN] = [[110, 150], [290, 150]]
    punkte[[50, 280, 117, 346]] = [[150, 170], [250, 170], [150, 160], [250, 160]]
    bild = np.full((400, 400, 3), (200, 160, 140), np.uint8)
    bild[300:] = (170, 100, 50)
    neu = np.array(angleichen.hals(Image.fromarray(bild), punkte, np.ones((400, 400), np.float32))).astype(int)
    assert np.ptp(neu[360, 200]) < 80 and abs(neu[360, 200].mean() - 107) < 15  # weniger bunt, aber nicht heller
    assert np.abs(neu[160, 200] - (200, 160, 140)).max() <= 2


def test_nase_und_lippen_leuchten_nicht():
    punkte = np.zeros((478, 2))

    def kreis(ecken, x, y, b, h):
        w = np.linspace(0, 2 * np.pi, len(ecken), endpoint=False)
        punkte[ecken] = np.stack([x + b * np.sin(w), y - h * np.cos(w)], -1)

    kreis(angleichen.OVAL, 200, 200, 140, 180)
    kreis(angleichen.AUSSEN, 200, 300, 45, 20)
    kreis(angleichen.MUNDHOEHLE, 200, 300, 30, 1)
    kreis(angleichen.AUGEN[0], 130, 150, 20, 10)
    kreis(angleichen.AUGEN[1], 270, 150, 20, 10)
    punkte[[1, 234, 454]] = [(200, 220), (60, 200), (340, 200)]
    punkte[[50, 280, 117, 346]] = [(120, 230), (280, 230), (130, 215), (270, 215)]
    haut = (150, 105, 80)
    vorher = np.full((400, 400, 3), haut, np.uint8)
    lippen = cv2.fillPoly(np.zeros((400, 400), np.uint8), [punkte[angleichen.AUSSEN].round().astype(np.int32)], 1) > 0
    vorher[lippen] = (140, 85, 75)
    grell = vorher.copy()
    x, y = punkte[angleichen.NASE].astype(int)
    grell[y - 20:y + 20, x - 20:x + 20] = (200, 85, 40)
    grell[lippen] = (220, 60, 90)
    bild = np.array(angleichen.ohne_leuchten(Image.fromarray(grell), Image.fromarray(vorher), punkte)).astype(int)
    bunt = np.ptp(bild, axis=-1)
    assert bunt[y, x] < 0.75 * np.ptp(grell[y, x].astype(int))
    assert bunt[lippen].mean() < 0.7 * 160 and bild[lippen].mean() < grell[lippen].mean()
    gleich = np.array(angleichen.ohne_leuchten(Image.fromarray(vorher), Image.fromarray(vorher), punkte)).astype(int)
    assert abs(gleich - vorher).max() <= 1


def test_ohne_saum_faerbt_nur_den_hellen_rand_der_haut():
    haut = np.zeros((200, 200), np.float32)
    haut[:, 100:] = 1
    bild = np.full((200, 200, 3), (149, 145, 139), np.uint8)
    bild[:, 98:100] = 220
    bild[:, 100:] = (120, 80, 60)
    bild[90:94, 102:104] = 230  # Glanzlicht dicht am Rand
    neu = np.array(angleichen.ohne_saum(Image.fromarray(bild), haut, haut, (149, 145, 139))).astype(int)
    assert neu[:, 98:100].max() < 175 and np.abs(neu[:, 110:] - (120, 80, 60)).max() == 0
    assert neu[90:94, 102:104].min() == 230


def test_nur_feines_behaelt_licht_und_farbe():
    zufall = np.random.default_rng(0)
    vorher = np.full((200, 200, 3), (150, 110, 90), np.uint8)
    hart = (vorher * 1.4 + zufall.normal(0, 8, (200, 200, 1))).clip(0, 255).astype(np.uint8)
    neu = np.array(angleichen.nur_feines(Image.fromarray(hart), Image.fromarray(vorher), None, np.ones((200, 200), np.float32)))
    assert np.abs(neu.mean((0, 1)) - (150, 110, 90)).max() < 2 and neu.std((0, 1)).min() > 5


def test_auflegen_behaelt_das_gesicht_von_vorn_ohne_dunklen_saum():
    kopf = np.zeros((200, 160), np.uint8)
    kopf[20:180, 40:120] = 255
    treu = np.zeros((200, 160), np.float32)
    treu[40:160, 40:90] = 1  # reicht bis an den Umriss
    front = np.full((200, 160, 3), 56, np.uint8)
    front[kopf > 0] = (200, 150, 120)
    ki = np.full((200, 160, 3), 149, np.uint8)
    neu = np.array(angleichen.auflegen(*map(Image.fromarray, (ki, front)), treu, Image.fromarray(kopf)))
    assert np.abs(neu[100, 60].astype(int) - (200, 150, 120)).max() <= 2
    assert (neu[:, :40] == 149).all() and (neu[:, 110:] == 149).all()


def test_ohne_borsten_laesst_nur_den_bartschatten():
    haut = np.zeros((400, 400), np.float32)
    haut[:, :300] = 1
    bild = np.full((400, 400, 3), (190, 140, 110), np.uint8)
    bild[200:] = (140, 105, 90)  # weicher Schatten
    bild[50:60, 100:102] = bild[50:60, 350:352] = 40
    neu = np.array(angleichen.ohne_borsten(Image.fromarray(bild), haut, 1.0)).astype(int)
    assert neu[55, 100:102].min() > 90 and neu[55, 350:352].max() == 40
    assert np.abs(neu[300, 50] - (140, 105, 90)).max() <= 1


def test_glatte_wange_hellt_nur_neben_dem_haar_auf():
    haar = np.zeros((560, 896), np.float32)
    haar[:, :200] = 1
    start = np.full((560, 896, 3), (190, 140, 110), np.uint8)
    bild = start.copy()
    bild[270:290, 250:270] = bild[270:290, 700:720] = 90
    neu = np.array(angleichen.glatte_wange(
        *map(Image.fromarray, (bild, start)), 1 - haar, haar, Image.new("L", (896, 560), 200), 1.0)).astype(int)
    assert neu[280, 260].min() > 100 and np.abs(neu[280, 260] - (190, 140, 110)).max() < 12
    assert (neu[280, 710] == 90).all() and np.abs(neu[100, 400] - (190, 140, 110)).max() <= 1


def test_glanzlicht_auf_heller_haut_ist_kein_saum():
    haut = np.zeros((200, 200), np.float32)
    haut[:, 100:] = 1
    bild = np.full((200, 200, 3), (149, 145, 139), np.uint8)
    bild[:, 100:] = (200, 160, 135)
    bild[80:120, 100:103] = 230
    neu = np.array(angleichen.ohne_saum(Image.fromarray(bild), haut, haut, (149, 145, 139))).astype(int)
    assert neu[85:115, 101:103].min() > 200
