"""Macht aus dem gerenderten FaceMaker-Gesicht ein realistisches Foto.

Kein eigenes Training: Das Rendering ist das Startbild, Tiefenkarte und Kanten steuern ein fertiges Bildmodell (SDXL mit
RealVisXL 5.0 Lightning und einem ControlNet für beide Vorgaben). Die Tiefe gibt die Kopfform vor, die Kanten geben Mund,
Brauen und Lider vor, die in der Tiefe kaum zu sehen sind. SDXL trifft Form, Alter und Ausdruck, malt Haut und Haare aber zu
glatt. Deshalb malt ein zweites Modell (Realistic Vision 5.1, SD 1.5 mit zwei ControlNets) sie zum Schluss wie auf
einem Foto nach. Der Seed bleibt fest, damit sich beim Ziehen an einem Regler nur das ändert, was der Regler ändert.
Make-up und Augenfarbe legt die Webseite danach selbst darüber (web/src/szene.ts), das Bildmodell übernimmt sie zu
schwach. angleichen.py rückt den Mund zurecht und stellt den Kopf frei.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
import torch
from diffusers import (
    AutoencoderKL, ControlNetModel, ControlNetUnionModel, EulerAncestralDiscreteScheduler, DPMSolverMultistepScheduler,
    StableDiffusionControlNetImg2ImgPipeline, StableDiffusionXLControlNetUnionImg2ImgPipeline)
from huggingface_hub import hf_hub_download
from PIL import Image, ImageChops
from safetensors.torch import load_file

import angleichen

log = logging.getLogger("facemaker")
BREITE = 896
SCHARF = 1152  # in dieser Breite entsteht das fertige Bild von vorn
# Das Porträt entsteht zuerst in dieser Breite und bekommt erst im zweiten Durchgang seine volle Schärfe. Bei voller Breite
# hält sich das Modell zu eng an die glatte Haut des Renderings, das Gesicht wirkt dann wie Plastik.
ENTWURF = 640
TEXTE = 1000  # so viele Textvektoren bleiben im Speicher, jeder braucht etwa 0,3 MB
HAUT_HELL = 100  # so hell ist helle Haut im Rendering
GEGENTEXT = "cgi, 3d render, painting, illustration, airbrushed, smooth plastic skin, doll, oversaturated, text, watermark"
# Rechts am Regler Details malt das Fotomodell vor hellem Grau, wie vor der Wand eines Fotostudios, bis zur Mitte vor dunklem.
# Die Seite zeigt denselben Hintergrund (`wandfarbe` in main.ts), sonst bliebe um den Kopf ein heller oder dunkler Saum.
WAND_DUNKEL, WAND_HELL = (56, 56, 56), (149, 145, 139)
TIEFE, KANTEN = 1, 3  # so heißen die Vorgaben im ControlNet

# Beschreibungen an den Stufen der Regler. Dazwischen werden die Textvektoren gemischt, nicht die Wörter
# umgeschaltet. So springt das Gesicht nicht, wenn ein Regler eine Stufe überschreitet.
STUFEN = {
    "faceGender": ["woman", "man"],
    "faceAge": ["20", "30", "40", "50", "60", "80", "95"],  # das Modell zeichnet Alte zu jung, siehe text_aelter
    "skinColor": ["very dark brown skin", "brown skin", "light olive skin", "fair skin", "very pale skin"],
    "skinDetails": ["flawless smooth skin", "visible skin pores", "rough uneven skin with large pores and blemishes"],
    "hairColor": ["black", "brown", "medium blonde", "ginger red", "light platinum blonde"],
    "hairGrey": ["{farbe}", "salt-and-pepper grey {farbe}", "grey"],
    # Bei der ersten Länge ist das Haar zurückgekämmt, Wellen gibt es dort nicht.
    "hairLength": [
        "full head of thick {farbe} hair slicked back", "short {wellen} {farbe} hair", "chin-length {wellen} {farbe} hair",
        "shoulder-length {wellen} {farbe} hair", "long loose {wellen} {farbe} hair"],
    "hairWaves": ["straight", "wavy", "voluminous tight curly"],
    # Krauses Haar steht ab, seine Länge heißt deshalb anders.
    "hairCoils": ["", "voluminous {farbe} hair in tight springy corkscrew curls", "{farbe} afro, dense kinky coily hair texture"],
    "eyeColor": ["black", "brown", "amber", "vivid green", "deep blue", "bright light blue", "light grey"],
    "beardLength": ["", "light {farbe} beard stubble", "short trimmed {farbe} {form}", "thick {farbe} {form}", "very long bushy {farbe} {form} hanging down to the chest"],
    "beardShape": ["moustache", "goatee and moustache", "full beard"],
    "hairBangs": ["", "wispy side-swept bangs", "full bangs over the forehead"],
    "skinFreckles": ["", "freckles", "many freckles all over the face"],
    "skinMoles": ["", "small moles on the face"],
    "skinScar": ["", "a long scar on the cheek"],
    "originAfrican": ["", "black African"],
    "originEastAsian": ["", "East Asian"],
    "originSouthAsian": ["", "South Asian Indian"],
    # Neutral steht wie bisher am Ende des Satzes, alles andere gleich hinter der Person.
    "expression": [
        "angry glare, furrowed lowered eyebrows, frown lines, pressed lips",
        "disgusted by a bad smell, wrinkled nose, raised upper lip baring upper teeth",
        "terrified fearful expression, raised drawn together eyebrows, wide eyes, open mouth",
        "deeply sad, about to cry, raised inner eyebrows, teary eyes, trembling chin",
        "", "genuine warm smile showing upper teeth, smiling eyes with crow's feet"],
}
STANDARDALTER = 1 / 6
STANDARD = {"faceAge": STANDARDALTER, "eyeColor": 1 / 6, "beardShape": 1.0, "expression": 0.8}  # sonst die Mitte oder bei Merkmalen null
MITTE = {"faceGender", "skinColor", "hairColor", "skinDetails"}
# Die Zahl allein lässt das Modell jünger aussehen, deshalb steht das Alter dreimal im Text.
ALTERSWORT = ["young", "", "", "middle-aged", "elderly", "very old", "very old"]
FALTEN = [
    "", "", "fine lines around the eyes", "forehead lines, fine crow's feet",
    "wrinkled skin, fine crow's feet, forehead lines, nasolabial folds, sagging jowls",
    "very deeply wrinkled skin, fine crow's feet, forehead lines, sagging skin, age spots",
    "extremely wrinkled weathered face, fine cheek wrinkles, drooping eyelids, thin lips, age spots"
]

AUGENHOEHE = 0.42  # in der Vorlage, von oben gemessen

# Regler für die Form des Gesichts. An ihren Enden liegen Gesichter, die das Modell sonst zum üblichen zurückzieht.
FORMEN = [
    "eyeDistance", "eyeHeight", "eyeSize", "eyeOpening", "eyeRotation", "eyeDepth", "noseLength", "noseWidth", "noseBridge",
    "noseCartilage", "noseShape", "lipRatio", "mouthWidth", "mouthHeight", "mouthDepth", "mouthOverlap", "mouthVolume",
    "jawShape", "jawChin", "jawLength", "cheeksBone", "foreheadHeight"]

# Formen, die man von vorn vor allem an Licht und Schatten erkennt, mit ihrer Zone in `angleichen.RELIEF`
SCHATTENFORMEN = {
    "noseBridge": ("nase", 1.0), "noseCartilage": ("nase", 1.0), "noseShape": ("nase", 0.7), "noseWidth": ("nase", 0.7),
    "eyeDepth": ("augen", 0.7), "cheeksBone": ("wangen", 0.8), "jawChin": ("kinn", 0.9)}


@dataclass(frozen=True)
class Einstellungen:
    # Wie weit sich das Bild vom Startbild lösen darf: bis 30, mit etwa 60 und mit 80 Jahren. Bei zu wenig Freiheit malt das
    # Modell die Falten des Renderings als Striche nach. In der Seite steckt schon das fertige Gesicht von vorn, deshalb
    # genügt dort weniger.
    staerke: tuple[float, float, float] = (0.75, 0.8, 0.72)
    staerke_seite: tuple[float, float, float] = (0.6, 0.6, 0.6)
    staerke_gekaemmt: float = 0.5  # höchstens so viel Freiheit an den Seiten von zurückgekämmtem Haar
    staerke_extrem: float = 0.62  # höchstens so viel Freiheit bei einer Form ganz am Ende der Regler
    staerke_langer_bart: float = 0.58  # ebenso beim längsten Bart, sonst malt das Modell nur einen kurzen
    # Danach malt das Fotomodell das Bild von vorn zweimal nach, klein und in voller Größe. Wie frei es dabei ist, sagt der
    # Regler Details: Links bleibt die glatte Haut des ersten Modells, rechts entsteht ein Porträt wie auf einem
    # unbearbeiteten Foto.
    foto: tuple[float, float, float] = (0.12, 0.4, 0.6)
    foto_scharf: tuple[float, float, float] = (0.1, 0.16, 0.3)
    # Wie streng es Text und Gegentext folgt, jung und alt. Bei mehr werden Falten hart.
    foto_fuehrung: tuple[float, float] = (4.0, 3.0)
    foto_ekel: float = 0.7  # bei Ekel um so viel weniger frei, sonst wird ein Grinsen daraus
    text_ausdruck_foto: tuple[float, float] = (0.3, 0.5)  # wie `text_ausdruck`, sonst und bei Ekel
    schritte_foto: int = 28  # bei voller Freiheit, sonst entsprechend weniger
    foto_tiefe: float = 0.8
    foto_kanten: float = 0.6
    foto_steuerung_bis: float = 0.6  # danach zeichnet es frei, sonst werden aus den Kanten gezogene Linien
    gegen_bart: float = 0.5  # so stark steht bei einem Mann ohne Bart der Bart im Gegentext, ein Schatten darf bleiben
    gegen_bart_seite: float = 1.0  # auf der Seite wird aus dem Schatten sonst ein borstiger Bart
    # Mit etwa 60 und mit 80 Jahren wird das Startbild um so viele Bildpunkte weichgezeichnet. Ab etwa 45 beschreibt der Text
    # ein um diesen Anteil des Reglers älteres Gesicht, und sein Unterschied zu einem mit 30 Jahren zählt um so viel mehr.
    falten_weich: tuple[float, float] = (1.2, 0.5)
    text_aelter: float = 0.3
    text_bartlos: float = 0.6  # so stark hebt sich ein glatt rasierter Mann im Text von einem bärtigen ab
    text_lockig: float = 0.7
    text_langer_bart: float = 0.7
    text_schnurrbart: float = 0.8
    # So stark hebt sich der Ausdruck im Text je Stufe von einem neutralen Gesicht ab. Wut und Ekel malt das Modell sonst nur
    # als schlechte Laune, bei den anderen wirkt mehr übertrieben.
    text_ausdruck: tuple[float, ...] = (0.8, 0.85, 0.7, 0.8, 0.35, 0.35)
    schnurrbart: float = 0.75  # so deckend liegt er vor dem zweiten Durchgang auf dem Bild
    text_betont: tuple[float, float] = (0.5, 0.6)  # mit etwa 60 und mit 80 Jahren
    falten_tief: float = 2.2  # um so viel kräftiger zeigt das Startbild die Falten mit 80 Jahren
    nachtrag_flecken: float = 0.5
    schritte: int = 6
    schritte_haare: int = 2  # so viele Schritte später beginnt offenes Haar, sonst wird die Frisur schmaler und bekommt Löcher
    schritte_seite: int = 5
    # Übliche und extreme Form: wie streng Tiefenkarte und Kanten gelten und ab wann das Modell frei zeichnet.
    tiefe: tuple[float, float] = (0.5, 0.7)
    kanten: tuple[float, float] = (0.75, 0.9)
    steuerung_bis: tuple[float, float] = (0.7, 0.85)
    seed: int = 42


def anteil_extrem(werte: dict[str, float]) -> float:
    """0 bis zur halben Strecke der Formregler, 1 sobald einer ganz am Ende steht, dazwischen stufenlos."""
    weit = max(abs(2 * werte.get(name, 0.5) - 1) for name in FORMEN)
    x = min(1.0, max(0.0, 2 * weit - 1))
    return x * x * (3 - 2 * x)


def staerke_ausdruck(werte: dict[str, float]) -> float:
    """0 bei neutral, 1 ab der nächsten Stufe zu jeder Seite."""
    return min(1.0, 5 * abs(werte.get("expression", STANDARD["expression"]) - STANDARD["expression"]))


def ekel(werte: dict[str, float]) -> float:
    """1 genau auf der Stufe Ekel, 0 ab den Nachbarstufen."""
    return max(0.0, 1 - 5 * abs(werte.get("expression", STANDARD["expression"]) - 0.2))


def schattenzonen(werte: dict[str, float]) -> dict[str, float]:
    """Wie stark `angleichen.relief` je Zone gilt: gar nicht in der Mitte der Regler, voll ab drei Vierteln der Strecke."""
    zonen: dict[str, float] = {}
    for name, (zone, anteil) in SCHATTENFORMEN.items():
        weit = min(1.0, abs(2 * werte.get(name, 0.5) - 1) / 0.75)
        zonen[zone] = max(zonen.get(zone, 0.0), anteil * weit)
    return zonen


def beschreibe(stufen: dict[str, int]) -> str:
    """Ein Satz zum Gesicht, wenn jeder Regler genau auf einer Stufe steht.

    Das Modell liest nur 77 Textstücke, mehr fällt hinten weg. Deshalb steht am Ende, was das Startbild ohnehin zeigt.
    """
    w = {name: STUFEN[name][i] for name, i in stufen.items()}
    farbe = w["hairGrey"].format(farbe=w["hairColor"])
    herkunft = " ".join(filter(None, (w["originAfrican"], w["originEastAsian"], w["originSouthAsian"])))
    alt = stufen["faceAge"]
    haar = w["hairCoils"] if stufen["hairLength"] and w["hairCoils"] else w["hairLength"]
    if not stufen["hairLength"] and stufen["originAfrican"]:
        haar = "very short cropped coily {farbe} hair"
    person = " ".join(filter(None, ("adult", ALTERSWORT[alt], herkunft, w["faceGender"])))
    merkmale = [
        w["expression"], FALTEN[alt], w["skinColor"], haar.format(farbe=farbe, wellen=w["hairWaves"]),
        "" if haar is w["hairCoils"] or not stufen["hairLength"] else w["hairBangs"],
        w["beardLength"].format(farbe=farbe, form=w["beardShape"]) or ("clean-shaven" if w["faceGender"] == "man" else ""),
        w["skinFreckles"], w["skinMoles"], w["skinScar"], f"{w['eyeColor']} eyes"]
    return (
        f"raw photo of an {person}, {w['faceAge']} years old, {w['skinDetails']}, " + ", ".join(filter(None, merkmale))
        + (", " if w["expression"] else ", neutral expression, ") + "plain dark grey background, grey sweatshirt, window light")


def fototext(satz: str) -> str:
    """Derselbe Satz für das Fotomodell, im Stil von Bildunterschriften echter Porträts."""
    satz = satz.split(", plain dark grey background")[0]
    satz = re.sub(r"raw photo of an (.+?), (\d+) years old", r"RAW photo, portrait of a \2 year old \1", satz)
    # Ohne „glatt rasiert“ bleibt ein Hauch von Bartschatten, der wirkt echter als ein ganz glattes Kinn.
    satz = satz.replace("visible skin pores", "natural skin texture, pores").replace(
        "rough uneven skin with large pores and blemishes", "natural skin texture, visible pores").replace("clean-shaven, ", "")
    # „Slicked back“ malt es als Drähte mit Gel.
    satz = re.sub(r"full head of thick (.+?) hair slicked back", r"short natural \1 hair", satz)
    return satz + ", grey sweater, plain grey background, soft daylight, 85mm"


def beschreibungen(werte: dict[str, float]) -> list[tuple[str, float]]:
    """Alle nötigen Sätze mit Gewichten, die zusammen 1 ergeben.

    Zwischen zwei Stufen liegt immer eine Mischung. Alle Verbindungen der Nachbarstufen wären bei 16 Reglern Zehntausende
    Sätze. Stattdessen gehen die Regler nacheinander zur oberen Stufe über, der mit dem größten Anteil zuerst. Das braucht
    höchstens einen Satz mehr als Regler und bleibt genauso stetig.
    """
    unten, anteile = {}, {}
    for name, stufen in STUFEN.items():
        wert = werte.get(name, STANDARD.get(name, 0.5 if name in MITTE else 0.0))
        x = min(1.0, max(0.0, wert)) * (len(stufen) - 1)
        if abs(x - round(x)) < 1e-6:
            x = round(x)
        unten[name] = int(x)
        anteile[name] = x - int(x)
    reihe = [name for name in sorted(anteile, key=anteile.get, reverse=True) if anteile[name] > 0]
    grenzen = [1.0] + [anteile[name] for name in reihe] + [0.0]
    ergebnis: dict[str, float] = {}
    for i, name in enumerate([None] + reihe):
        if name:
            unten[name] += 1
        satz = beschreibe(unten)
        if grenzen[i] > grenzen[i + 1]:
            ergebnis[satz] = ergebnis.get(satz, 0) + grenzen[i] - grenzen[i + 1]
    return list(ergebnis.items())


class Zeitplan(EulerAncestralDiscreteScheduler):
    """Verteilt die Schritte gleichmäßig ab einem beliebigen Anteil Rauschen.

    Sonst rastet die Stärke auf ganze Schritte ein, und das Gesicht springt, wenn ein Regler sie verändert.
    """

    beginn = 1.0

    def set_timesteps(self, num_inference_steps: int, device=None):
        super().set_timesteps(num_inference_steps, device=device)
        zeiten = self.beginn * len(self.alphas_cumprod) * np.arange(num_inference_steps, 0, -1) / num_inference_steps - 1
        alle = (((1 - self.alphas_cumprod) / self.alphas_cumprod) ** 0.5).float().cpu().numpy()
        rauschen = np.append(np.interp(zeiten, np.arange(len(alle)), alle), 0)
        self.sigmas = torch.from_numpy(rauschen.astype(np.float32))
        self.timesteps = torch.from_numpy(zeiten.astype(np.float32)).to(device)


def kantenbild(
    bild: Image.Image, ohne: np.ndarray | None = None, haare: np.ndarray | None = None, tief: float = 0,
) -> Image.Image:
    """Die Linien des Renderings, außer dort, wo die Maske `ohne` deckt. Das Weichzeichnen hält Poren und Hautflecken heraus.

    Tiefe Falten und graue Barthaare gäben harte Linien, das Gesicht sähe gemalt aus. Je größer `tief`, desto mehr davon
    bleibt dem Modell überlassen. Das Haar auf dem Kopf behält seine Linien, sonst verschwindet es.
    """
    grau = np.array(bild.convert("L"))

    def linien(tief: float) -> np.ndarray:
        return cv2.Canny(cv2.GaussianBlur(grau, (0, 0), 1.6 + 0.8 * tief), 25 + 15 * tief, 60 + 40 * tief)

    kanten = linien(tief)
    if tief > 0 and haare is not None:
        kopfhaar = haare > 0.5
        kopfhaar[round(AUGENHOEHE * len(haare)):] = False
        kanten[kopfhaar] = linien(0)[kopfhaar]
    if ohne is not None:
        kanten[cv2.dilate(ohne, np.ones((9, 9))) > 0.15] = 0
    return Image.fromarray(kanten).convert("RGB")


def helle_haut(bild: Image.Image, haut: np.ndarray) -> Image.Image:
    """Hellt dunkle Haut für `kantenbild` auf. Sonst fehlen dort Brauen, Nase und Mund, und der Ausdruck kommt nicht an."""
    punkte = np.array(bild.convert("RGB")).astype(np.float32)
    innen = cv2.erode((haut > 0.9).astype(np.uint8), np.ones((9, 9), np.uint8)).astype(np.float32)
    if innen.sum() < 100:
        return bild
    kraft = HAUT_HELL / max(float(np.median(punkte.mean(-1)[innen > 0])), 1.0)
    if kraft <= 1:
        return bild
    deckung = cv2.GaussianBlur(innen, (0, 0), 3)[..., None]
    return Image.fromarray((punkte * (1 + (kraft - 1) * deckung)).clip(0, 255).round().astype(np.uint8))


def verwische(bild: Image.Image, maske: np.ndarray, radius: float) -> Image.Image:
    """Zeichnet nur weich, wo die Maske deckt."""
    punkte = np.array(bild.convert("RGB")).astype(np.float32)
    deckung = cv2.GaussianBlur(maske, (0, 0), 6)[..., None]
    return Image.fromarray((punkte * (1 - deckung) + cv2.GaussianBlur(punkte, (0, 0), radius) * deckung).round().astype(np.uint8))


def genauigkeit(geraet: str) -> torch.dtype:
    if geraet == "cuda":
        return torch.float16
    # Prozessoren mit bfloat16-Befehlen rechnen damit ein Mehrfaches schneller, andere deutlich langsamer.
    if geraet == "cpu" and torch.ops.mkldnn._is_mkldnn_bf16_supported():
        return torch.bfloat16
    return torch.float32


class Bildmodell:
    def __init__(self, einstellungen: Einstellungen = Einstellungen()):
        self.einstellungen = einstellungen
        self.geraet = "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
        self.name = torch.cuda.get_device_name() if self.geraet == "cuda" else self.geraet.upper()
        typ = genauigkeit(self.geraet)

        netz = "xinsir/controlnet-union-sdxl-1.0"
        aufbau = json.loads(Path(hf_hub_download(netz, "config_promax.json")).read_text())
        steuernetz = ControlNetUnionModel.from_config(aufbau).to(typ)
        steuernetz.load_state_dict(load_file(hf_hub_download(netz, "diffusion_pytorch_model_promax.safetensors")))
        # Dieser Decoder verträgt halbe Genauigkeit, der eingebaute liefert damit schwarze Bilder.
        vae = AutoencoderKL.from_pretrained("madebyollin/sdxl-vae-fp16-fix", torch_dtype=typ)
        self.pipe = StableDiffusionXLControlNetUnionImg2ImgPipeline.from_pretrained(
            "SG161222/RealVisXL_V5.0_Lightning", controlnet=steuernetz, vae=vae, variant="fp16", torch_dtype=typ)
        # Ohne den Zufall in jedem Schritt überzieht ein regelmäßiges Muster die Haut.
        self.pipe.scheduler = Zeitplan.from_config(self.pipe.scheduler.config)
        self.pipe.set_progress_bar_config(disable=True)
        self.pipe.to(self.geraet)
        self.foto = self._lade_fotomodell(typ).to(self.geraet)
        self._texte: dict[str, tuple[torch.Tensor, ...]] = {}
        self._gegentexte: torch.Tensor | None = None
        try:
            self._landmarken = angleichen.Landmarken()
        except Exception:  # noqa: BLE001 - ohne Landmarken bleibt nur der Mund ungenauer
            log.exception("Landmarken nicht verfügbar, der Mund wird nicht nachgeführt")
            self._landmarken = lambda bild: None

    @staticmethod
    def _lade_fotomodell(typ: torch.dtype) -> StableDiffusionControlNetImg2ImgPipeline:
        netze = [
            ControlNetModel.from_pretrained(name, variant="fp16", torch_dtype=typ)
            for name in ("lllyasviel/control_v11f1p_sd15_depth", "lllyasviel/control_v11p_sd15_canny")]
        # Dieser Decoder verträgt halbe Genauigkeit, der eingebaute liefert damit gelegentlich schwarze Bilder.
        vae = AutoencoderKL.from_pretrained("stabilityai/sd-vae-ft-mse", torch_dtype=typ)
        foto = StableDiffusionControlNetImg2ImgPipeline.from_pretrained(
            "SG161222/Realistic_Vision_V5.1_noVAE", controlnet=netze, vae=vae,
            safety_checker=None, feature_extractor=None, requires_safety_checker=False, torch_dtype=typ)
        # Kein Schnellverfahren wie LCM: Erst mit echter Führung und Gegentext sieht das Ergebnis aus wie fotografiert.
        foto.scheduler = DPMSolverMultistepScheduler.from_config(
            foto.scheduler.config, use_karras_sigmas=True, algorithm_type="dpmsolver++")
        foto.set_progress_bar_config(disable=True)
        foto.vae.enable_tiling()  # beide Modelle zusammen lassen auf einer Karte mit 16 GB wenig Platz
        return foto

    def _textvektor(self, werte: dict[str, float]) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        """Die gemischten Texte zum Gesicht: ein Vektor je Textstück, einer für das Ganze und einer für das Fotomodell."""
        texte = beschreibungen(werte)
        fehlend = [p for p, _ in texte if p not in self._texte]
        if len(self._texte) + len(fehlend) > TEXTE:  # sonst wächst der Speicher mit jeder neuen Mischung
            self._texte = {p: self._texte[p] for p, _ in texte if p in self._texte}
        if fehlend:
            worte, _, ganze, _ = self.pipe.encode_prompt(fehlend, device=self.geraet, do_classifier_free_guidance=False)
            foto, _ = self.foto.encode_prompt([fototext(p) for p in fehlend], self.geraet, 1, False)
            # Kopien, sonst hält jeder einzelne Vektor den Speicher seiner ganzen Gruppe fest.
            self._texte.update(
                (p, tuple(v.clone() for v in drei)) for p, *drei in zip(fehlend, worte.split(1), ganze.split(1), foto.split(1)))
        return tuple(sum(self._texte[p][art] * anteil for p, anteil in texte) for art in range(3))

    @torch.inference_mode()
    def erzeuge(
        self, bild: Image.Image, tiefe: Image.Image, werte: dict[str, float],
        seed: int | None = None, haare: Image.Image | None = None, stoff: Image.Image | None = None,
        linien: Image.Image | None = None, flecken: Image.Image | None = None, seite: bool = False,
        treue: Image.Image | None = None,
    ) -> Image.Image:
        """`linien` ist das Rendering ohne Bartstoppeln und Flecken, aus ihm entstehen die Kanten.

        `flecken` sind Sommersprossen, Muttermale und Narbe auf weißem Grund. Das Modell lässt sie sonst fast ganz weg.
        Bei einer `seite` zeigt `bild` den gedrehten Kopf, auf dem schon das KI-Gesicht von vorn liegt.
        Wo die Maske `treue` deckt, liegt es unverzerrt auf und bleibt erhalten, sonst wechselte die Person beim Drehen.
        """
        e = self.einstellungen
        # Das Modell rechnet in Zweiunddreißigsteln.
        groesse, klein = ((b, min(1408, max(448, 32 * round(b * bild.height / bild.width / 32)))) for b in (BREITE, ENTWURF))
        grob = 1 if seite else BREITE / ENTWURF

        def lies(b: Image.Image, art: str) -> Image.Image:
            return b.convert(art).resize(groesse, Image.Resampling.LANCZOS)

        def zwischen(paar: tuple[float, float], anteil: float) -> float:
            return paar[0] + (paar[1] - paar[0]) * anteil

        def je_stufe(stufen: tuple[float, ...]) -> float:
            """Wert für den Ausdruck, `stufen` nennt ihn an jeder Stufe des Reglers."""
            return float(np.interp(werte.get("expression", STANDARD["expression"]), np.linspace(0, 1, len(stufen)), stufen))

        tiefenkarte = tiefe
        rendering, umriss = lies(bild, "RGB"), lies(tiefe, "RGB")
        linien = lies(linien, "RGB") if linien is not None else rendering
        maske = np.array(lies(haare, "L")).astype(np.float32) / 255 if haare is not None else None
        haut = (np.array(umriss.convert("L")) > 2).astype(np.float32)
        for andere in (maske, np.array(lies(stoff, "L")).astype(np.float32) / 255 if stoff is not None else None):
            haut = haut if andere is None else haut * (1 - andere)
        linien = helle_haut(linien, haut)
        # Die Strähnen des Renderings sind dicker als Haare. Offenes Haar soll nur Farbe, Form und Verlauf von ihnen haben,
        # auch keine Kanten. Sonst malt das Modell sie Strich für Strich nach, und das Bild sieht gezeichnet aus.
        offen = maske if werte.get("hairLength", 0) > 0 else None
        # Zwischen Wellen und Afro liegen enge Locken, das Modell malt sie sonst als lockere Wellen.
        lockig = 1 - abs(2 * werte.get("hairCoils", 0) - 1) if offen is not None else 0.0
        gekaemmt = None
        if maske is not None and offen is None:
            gekaemmt = maske.copy()
            gekaemmt[round(AUGENHOEHE * len(maske)):] = 0  # darunter ist es Bart
        if seite and gekaemmt is not None:  # nur der Bart, zurückgekämmtes Haar ginge dabei verloren
            offen = maske - gekaemmt
        nackt = haut if gekaemmt is None else np.maximum(haut, maske - gekaemmt)  # mit Bart, seine Maske reicht bis auf den Hals
        weiches = offen if seite else maske
        start = rendering
        if weiches is not None and (weiches > 0.9).any():
            hell = float(np.median(np.array(rendering.convert("L"))[weiches > 0.9]))
            # Wellen in schwarzem Haar sind so schwach, dass sie bei mehr ganz verschwänden.
            dunkle_wellen = float(np.interp(hell, (15, 30), (1, 0))) * min(1.0, 2 * max(werte.get("hairWaves", 0), werte.get("hairCoils", 0)))
            start = verwische(rendering, weiches, min(1.8 - 0.8 * dunkle_wellen, 1.8 - 1.1 * lockig))
        tiefe = umriss if offen is None else verwische(umriss, cv2.dilate(offen, np.ones((15, 15))), 14 / grob)
        punkte = None if seite else self._landmarken(rendering)
        eigene = (tiefe, linien)  # mit dem eigenen Mund, der gilt für den Feinschliff
        if punkte is not None:
            start, tiefe, linien = angleichen.ueblicher_mund([start, tiefe, linien], punkte, max(0.0, 5 * werte.get("expression", 0) - 4))
        alt = max(0.0, (werte.get("faceAge", STANDARDALTER) - STANDARDALTER) / (1 - STANDARDALTER))
        tief = min(1.0, alt / 0.6)
        reif = min(1.0, alt / 0.3)  # mit 45 Jahren beschreibt der Text schon ein deutlich älteres Gesicht
        # Mit 60 Jahren steht im Text schon 80, die letzte Stufe bleibt ganz alten Gesichtern.
        im_text = werte.get("faceAge", STANDARDALTER) + e.text_aelter * reif
        im_text = float(np.interp(im_text, (0, 4 / 6, 1, 1.25), (0, 4 / 6, 5 / 6, 1)))
        worte, ganzes, foto = self._textvektor({**werte, "faceAge": im_text})
        bartlos = max(0.0, 2 * werte.get("faceGender", 0.5) - 1) * max(0.0, 1 - 6 * werte.get("beardLength", 0))
        if bartlos > 0:  # Männern malt das Modell sonst auch ohne Bart gern Stoppeln
            baertig = self._textvektor({**werte, "faceAge": im_text, "beardLength": 0.5, "beardShape": 0.5})
            worte, ganzes = (a + e.text_bartlos * bartlos * (a - b) for a, b in zip((worte, ganzes), baertig))
        scharf = start
        if alt > 0:
            jung = self._textvektor({**werte, "faceAge": STANDARDALTER})
            betont = float(np.interp(alt, (0.6, 1), e.text_betont)) * reif
            worte, ganzes = (a + betont * (a - j) for a, j in zip((worte, ganzes), jung))
            # Falten nur als weiche Schatten, als Striche sähen sie wie auf junge Haut gemalt aus.
            weite = float(np.interp(alt, (0, 0.6, 1), (0.3, *e.falten_weich)))
            start = verwische(start, np.ones((start.height, start.width), np.float32), weite)
            if alt > 0.6 and not seite:  # auf der Seite liegt schon das fertige Gesicht
                ohne_haar = np.ones((start.height, start.width), np.float32) if maske is None else 1 - maske
                start = angleichen.vertiefe(start, ohne_haar, zwischen((1.0, e.falten_tief), (alt - 0.6) / 0.4))
        if lockig > 0:
            glatt = self._textvektor({**werte, "faceAge": im_text, "hairCoils": 0, "hairWaves": 0})
            worte, ganzes = (a + e.text_lockig * lockig * (a - g) for a, g in zip((worte, ganzes), glatt))
        lang = max(0.0, 2 * werte.get("beardLength", 0) - 1)
        if lang > 0:  # sonst endet jeder Bart dicht unter dem Kinn
            kurz = self._textvektor({**werte, "faceAge": im_text, "beardLength": 0.5})
            worte, ganzes = (a + e.text_langer_bart * lang * (a - k) for a, k in zip((worte, ganzes), kurz))
        schnurr = max(0.0, 1 - 2 * werte.get("beardShape", 1)) * min(1.0, 3 * werte.get("beardLength", 0))
        if schnurr > 0:  # ein Schnurrbart allein bleibt sonst fast unsichtbar, siehe auch `angleichen.schnurrbart`
            ohne = self._textvektor({**werte, "faceAge": im_text, "beardLength": 0})
            worte, ganzes = (a + e.text_schnurrbart * schnurr * (a - o) for a, o in zip((worte, ganzes), ohne))
        ausdruck = staerke_ausdruck(werte)
        if ausdruck > 0:
            betonung = je_stufe(e.text_ausdruck)
            neutral = self._textvektor({**werte, "faceAge": im_text, "expression": STANDARD["expression"]})
            worte, ganzes = (a + betonung * ausdruck * (a - n) for a, n in zip((worte, ganzes), neutral))
            foto = foto + zwischen(e.text_ausdruck_foto, ekel(werte)) * ausdruck * (foto - neutral[2])
        extrem = anteil_extrem(werte)

        def vorgaben(tiefe: Image.Image, linien: Image.Image, groesse: tuple[int, int] = groesse) -> list[Image.Image]:
            tiefe, linien = (b.resize(groesse, Image.Resampling.LANCZOS) for b in (tiefe, linien))
            masken = [None if m is None else cv2.resize(m, groesse, interpolation=cv2.INTER_AREA) for m in (offen, maske)]
            return [tiefe, kantenbild(linien, *masken, tief)]

        def male(
            anfang: Image.Image, staerke: float, schritte: int, steuerung: list[Image.Image], bis: float = 1.0, neu: int = 0,
            halten: np.ndarray | None = None,
        ) -> Image.Image:
            """Wo die Maske `halten` deckt, beginnt das Bild erst nach `schritte_haare` Schritten, dort bleibt es näher am Anfang."""
            self.pipe.scheduler.beginn = staerke
            zufall = torch.Generator("cpu").manual_seed((e.seed if seed is None else seed) + neu)
            merker = {}

            def halte(pipe, schritt: int, _, stand: dict) -> dict:
                if halten is None or schritt >= e.schritte_haare:
                    return stand
                bild = stand["latents"]
                if not merker:
                    vae = pipe.vae
                    x = pipe.image_processor.preprocess(anfang).to(bild.device, vae.dtype)
                    merker["anfang"] = vae.encode(x).latent_dist.mode().to(bild.dtype) * vae.config.scaling_factor
                    maske = cv2.resize(halten, (bild.shape[-1], bild.shape[-2]), interpolation=cv2.INTER_AREA)
                    merker["maske"] = torch.from_numpy(maske).to(bild)[None, None]
                rauschen = torch.randn(bild.shape, generator=torch.Generator("cpu").manual_seed(1000 + schritt)).to(bild)
                gehalten = merker["anfang"] + pipe.scheduler.sigmas[schritt + 1].to(bild) * rauschen
                return {"latents": bild + merker["maske"] * (gehalten - bild)}

            return self.pipe(
                prompt_embeds=worte,
                pooled_prompt_embeds=ganzes,
                image=anfang,
                control_image=steuerung,
                control_mode=[TIEFE, KANTEN],
                strength=1.0,  # den Anfang bestimmt der Zeitplan
                num_inference_steps=schritte,
                guidance_scale=1.0,
                controlnet_conditioning_scale=[zwischen(e.tiefe, extrem), zwischen(e.kanten, extrem)],
                control_guidance_end=zwischen(e.steuerung_bis, extrem) * bis,
                # Der Zufall kommt immer von der CPU, dann liefert jeder Rechner dasselbe Startrauschen.
                generator=zufall,
                callback_on_step_end=halte,
            ).images[0]

        details = werte.get("skinDetails", 0.5)
        wand = tuple(round(zwischen(paar, max(0.0, 2 * details - 1))) for paar in zip(WAND_DUNKEL, WAND_HELL))
        kraus = None  # ganz kurzes krauses Haar kämmte das Fotomodell glatt
        if gekaemmt is not None and werte.get("originAfrican", 0) > 0:
            kraus = gekaemmt * min(1.0, 2 * werte["originAfrican"])

        if self._gegentexte is None:
            davor = ("", "beard, stubble, ", "slicked back hair, ponytail, long hair, ")
            self._gegentexte = self.foto.encode_prompt([d + GEGENTEXT for d in davor], self.geraet, 1, False)[0]
        ohne_bart, mit_bart, langhaarig = self._gegentexte.split(1)
        gegen = torch.lerp(ohne_bart, mit_bart, (e.gegen_bart_seite if seite else e.gegen_bart) * bartlos)
        if seite and gekaemmt is not None:
            gegen = gegen + langhaarig - ohne_bart

        def fotografiere(ki: Image.Image, g: tuple[int, int], staerke: float) -> Image.Image:
            """Malt Haut, Haare und Licht in der Größe `g` wie auf einem Foto neu."""
            ki = ki.resize(g, Image.Resampling.LANCZOS)
            # Auf der Seite ist `offen` bei zurückgekämmtem Haar nur der Bart. Den malt es am besten von Anfang an frei.
            frei = [m for m in (None if seite and gekaemmt is not None else offen, kraus) if m is not None]
            haar = np.maximum.reduce(frei) if frei else None
            # Der Hintergrund bleibt gleichmäßig grau, sonst lässt sich der Kopf schlechter freistellen.
            kopf = (np.array(umriss.convert("L")) > 2).astype(np.float32)
            if maske is not None:
                kopf = np.maximum(kopf, maske)
            fest = 1 - cv2.dilate(kopf, np.ones((25, 25)))
            fest[round(0.94 * len(fest)):] = 1  # dort setzt das Fotomodell sonst gern winzige Schriftzüge hin
            if stoff is not None:  # aus den Maschen des Pullovers werden sonst Schuppen
                fest = np.maximum(fest, np.array(lies(stoff, "L")).astype(np.float32) / 255)
            if treu is not None:
                fest = np.maximum(fest, cv2.resize(treu, groesse, interpolation=cv2.INTER_LINEAR))
            spaet = [] if haar is None else [haar]
            if seite and gekaemmt is not None:  # sonst kämmt es den Kurzhaarschnitt von vorn glatt nach hinten
                spaet.append(gekaemmt)
            if punkte_ki is not None:
                p = punkte_ki * groesse[0] / BREITE
                # So klein malt es Pupillen und Zähne unsauber und einen alten Hals zu hart, das erste Modell kann das besser.
                spaet += [angleichen.augen_und_zaehne(p, fest.shape), angleichen.ohne_gesicht(p, nackt, 0.07)]
            spaet = np.maximum.reduce(spaet) if spaet else None
            vae, plan = self.foto.vae, self.foto.scheduler
            anfang = vae.encode(self.foto.image_processor.preprocess(ki).to(self.geraet, vae.dtype)).latent_dist.mode()
            anfang = anfang * vae.config.scaling_factor

            def klein(m: np.ndarray) -> torch.Tensor:
                return torch.from_numpy(cv2.resize(m, (g[0] // 8, g[1] // 8), interpolation=cv2.INTER_AREA)).to(anfang)[None, None]

            fest, spaet = klein(fest), None if spaet is None else klein(spaet)
            zufall = torch.Generator("cpu").manual_seed(1000)
            schritte = max(4, round(e.schritte_foto * staerke))
            haltedauer = schritte // 2 + (kraus is not None)

            def halte(_, schritt: int, zeit, stand: dict) -> dict:
                bild = stand["latents"]
                deckung = fest if spaet is None or schritt >= haltedauer else torch.maximum(fest, spaet)
                gehalten = anfang.to(bild.dtype)
                danach = plan.timesteps[plan.timesteps < zeit][:1]  # der Plan enthält auch die übersprungenen Schritte
                if len(danach):
                    gehalten = plan.add_noise(gehalten, torch.randn(bild.shape, generator=zufall).to(bild), danach)
                return {"latents": bild + deckung.to(bild.dtype) * (gehalten - bild)}

            tiefe, linien = (b.resize(g, Image.Resampling.LANCZOS) for b in eigene)
            masken = [None if m is None else cv2.resize(m, g, interpolation=cv2.INTER_AREA) for m in (haar, maske)]
            if seite and gekaemmt is not None:
                ohne = cv2.resize(gekaemmt, g, interpolation=cv2.INTER_AREA)
                masken = [ohne if masken[0] is None else np.maximum(masken[0], ohne), None]
            return self.foto(
                prompt_embeds=foto,
                negative_prompt_embeds=gegen,
                image=ki,
                control_image=[tiefe, kantenbild(linien, *masken, tief)],
                strength=staerke,
                num_inference_steps=int(np.ceil(schritte / staerke)),
                guidance_scale=zwischen(e.foto_fuehrung, reif),
                controlnet_conditioning_scale=[e.foto_tiefe, e.foto_kanten],
                control_guidance_end=e.foto_steuerung_bis,
                generator=torch.Generator("cpu").manual_seed((e.seed if seed is None else seed) + 1),
                callback_on_step_end=halte,
            ).images[0]

        staerke = float(np.interp(alt, (0, 0.6, 1), e.staerke_seite if seite else e.staerke))
        staerke = min(staerke, zwischen((staerke, e.staerke_extrem), extrem))
        staerke = min(staerke, zwischen((staerke, e.staerke_langer_bart), max(lang, 0.7 * schnurr)))
        if seite and gekaemmt is not None:  # sonst wird aus zurückgekämmtem Haar eine Glatze
            staerke = min(staerke, e.staerke_gekaemmt)
        if seite:
            ki = male(start, staerke, e.schritte_seite, vorgaben(tiefe, linien))
        else:
            # Auch der Pullover, sonst malt das Modell zwischen den Haarspitzen Hintergrund.
            halten = offen if offen is None or stoff is None else np.maximum(offen, np.array(lies(stoff, "L")).astype(np.float32) / 255)
            ki = male(
                start.resize(klein, Image.Resampling.LANCZOS), staerke, e.schritte, vorgaben(tiefe, linien, klein), halten=halten)
            ki = ki.resize(groesse, Image.Resampling.LANCZOS)
        borsten_weg = 0.9 * bartlos * (1 - 0.7 * reif)  # Falten sind auch dunkle Striche
        gefleckt = any(werte.get(name, 0) > 0 for name in ("skinFreckles", "skinMoles", "skinScar"))
        # Auf der Seite, solange dort kein Bart und keine Sommersprossen hingehören.
        glatt = 0.0 if maske is None or gefleckt else 0.9 * max(0.0, 1 - 6 * werte.get("beardLength", 0))
        if seite:
            ki = angleichen.ton(ki, start, haut)
            if gekaemmt is not None:
                ki = angleichen.ton(ki, start, gekaemmt, 1.0)
            if gefleckt:
                ki = angleichen.flecken(ki, start, haut)
            if offen is not None:  # nur zusammenhängendes Haar, zwischen Barthaaren käme der Ton der Haut dazu
                ki = angleichen.ton(ki, start, cv2.morphologyEx(offen, cv2.MORPH_OPEN, np.ones((9, 9))))
        treu = None if treue is None else np.array(lies(treue, "L")).astype(np.float32) / 255

        def mit_front(ki: Image.Image, front: Image.Image) -> Image.Image:
            return ki if treu is None else angleichen.auflegen(ki, front, treu, umriss)

        ki = mit_front(ki, scharf)
        if seite and gekaemmt is not None and details > 0.5:
            # Von vorn macht das Fotomodell aus zurückgekämmtem Haar einen natürlichen Kurzhaarschnitt. Er liegt im Startbild
            # schon auf dem Kopf, das erste Modell kämmt ihn wieder glatt.
            schnitt = cv2.GaussianBlur(cv2.erode((gekaemmt > 0.8).astype(np.float32), np.ones((13, 13))), (0, 0), 6)
            schnitt = Image.fromarray((255 * (2 * details - 1) * schnitt).round().astype(np.uint8))
            ki = Image.composite(start, ki, schnitt)
        if seite and gekaemmt is not None and details > 0.5 and werte.get("beardLength", 0) > 0:
            # Einen kurzen Bart lässt das erste Modell auf der Seite oft ganz weg.
            bart = (1 - lang) * (maske - gekaemmt)
            deckung = np.clip(2.5 * cv2.GaussianBlur(bart, (0, 0), 6), 0, 1) * (2 * details - 1)
            ki = Image.composite(verwische(rendering, bart, 0.8), ki, Image.fromarray((255 * deckung).round().astype(np.uint8)))
        punkte_ki = self._landmarken(ki) if punkte is not None else None
        if punkte_ki is not None:
            ki = angleichen.mund(ki, punkte_ki, punkte)
            entwurf = ki
            if alt > 0:
                ki = angleichen.entspanne(ki, punkte_ki, tief)
            ki = angleichen.hautton(ki, punkte_ki, rendering, punkte, haut)
            ki = angleichen.hellerer_hals(angleichen.hals(ki, punkte_ki, nackt), punkte_ki, nackt)
            ki = angleichen.brauenfarbe(ki, punkte_ki, rendering, punkte, maske, werte.get("eyebrowsLength", 0.5))
            if bartlos > 0:
                ki = angleichen.rasiere(ki, punkte_ki, bartlos)
            ki = angleichen.relief(ki, punkte_ki, rendering, punkte, schattenzonen(werte))
            if schnurr > 0 and maske is not None:
                ki = angleichen.schnurrbart(ki, punkte_ki, start, maske, e.schnurrbart * schnurr)
        grau = werte.get("hairGrey", 0)
        if offen is not None and not seite and grau > 0:
            ki = angleichen.haarfarbe(ki, rendering, offen, min(1.0, 2 * grau))
        if flecken is not None:
            flecken = lies(flecken, "RGB")
            ki = ImageChops.multiply(ki, flecken)
        # Bis zu diesem Anteil der Bildhöhe gilt der Umriss des 3D-Modells. Halb graues Haar sieht aus wie der Hintergrund.
        dicht_bis = 0
        if offen is not None and 0.2 < grau < 0.9:
            dicht_bis = 1
        elif lockig > 0.2:
            dicht_bis = 0.65
        elif offen is not None and werte.get("hairBangs", 0) > 0.2:
            dicht_bis = 0.5
        geruempft = ekel(werte)
        if punkte_ki is not None and geruempft:  # die Falten der gerümpften Nase malt keines der Modelle von selbst
            ki = angleichen.relief(ki, punkte_ki, rendering, punkte, {"nasenfalten": geruempft})
        if stoff is not None:  # der Rand unten bleibt stehen, dort muss schon jetzt der richtige Pullover liegen
            ki = Image.composite(rendering, ki, lies(stoff, "L"))
        if details > 0.5:  # vorher steht der Kopf schon vor dem dunklen Grau
            kopf = angleichen.freistellen(
                ki, umriss, maske, gekaemmt, None if stoff is None else np.array(lies(stoff, "L")).astype(np.float32) / 255, dicht_bis)
            deckung = np.array(kopf.getchannel("A"))
            if offen is not None:  # dunkle Lücken zwischen den Strähnen sind Schatten, dort darf keine helle Wand durchscheinen
                dicht = cv2.erode(np.maximum((np.array(umriss.convert("L")) > 2).astype(np.float32), maske), np.ones((21, 21)))
                dicht = (255 * cv2.GaussianBlur(dicht, (0, 0), 4)).astype(np.uint8)
                deckung = np.maximum(deckung, dicht)
                kopf = Image.composite(ki, kopf.convert("RGB"), Image.fromarray(dicht))
            ki = Image.new("RGB", groesse, wand)
            ki.paste(kopf.convert("RGB"), mask=Image.fromarray(deckung))
        entwurf = ki
        freiheit = float(np.interp(details, (0, 0.5, 1), e.foto)) * zwischen((1.0, e.foto_ekel), geruempft)
        ki = fotografiere(ki, klein, freiheit)
        ki = ki.resize(groesse, Image.Resampling.LANCZOS)
        if seite:
            if maske is not None:
                ki = angleichen.ton(ki, entwurf, maske, 1.0)
            # Beide Modelle setzen gern einen dunklen Fleck unter das Jochbein, den das Gesicht von vorn nicht hat.
            ki = angleichen.ton(ki, start, haut, 0.9, 0.035)
            if bartlos > 0:  # aus dem Bartschatten von vorn macht es sonst Borsten
                ki = angleichen.ohne_borsten(ki, haut, borsten_weg)
            if glatt > 0:
                ki = angleichen.glatte_wange(ki, start, haut, maske, umriss, glatt)
            if gefleckt:  # Sommersprossen hält es für Bildfehler
                ki = angleichen.flecken(ki, start, haut)
            ki = mit_front(ki, rendering)
        punkte_ki = self._landmarken(ki) if punkte is not None else None
        if punkte_ki is not None:
            ki = angleichen.mund(ki, punkte_ki, punkte)
            if not seite:
                ki = angleichen.ohne_leuchten(ki, entwurf, punkte_ki)
            ki = angleichen.hals(ki, punkte_ki, nackt, entwurf, 0.8 * reif)
            if alt > 0:
                ki = angleichen.hebe_brauen(angleichen.entspanne(ki, punkte_ki, tief), punkte_ki, tief)
            ki = angleichen.brauenfarbe(ki, punkte_ki, rendering, punkte, maske)
            # Einen Teil der Schatten hat das Modell dabei wieder geglättet.
            ki = angleichen.relief(ki, punkte_ki, rendering, punkte, {z: 0.6 * a for z, a in schattenzonen(werte).items()})
            if geruempft:
                ki = angleichen.relief(ki, punkte_ki, rendering, punkte, {"nasenfalten": 0.8 * geruempft})
        # Ab hier gilt die volle Größe, auch für alle Vorgaben.
        mass = SCHARF / groesse[0]
        groesse = (SCHARF, 32 * round(groesse[1] * mass / 32))
        rendering, umriss = lies(bild, "RGB"), lies(tiefenkarte, "RGB")
        maske, offen, gekaemmt, kraus = (
            None if m is None else cv2.resize(m, groesse, interpolation=cv2.INTER_LINEAR) for m in (maske, offen, gekaemmt, kraus))
        haut, nackt = (cv2.resize(m, groesse, interpolation=cv2.INTER_LINEAR) for m in (haut, nackt))
        if flecken is not None:
            flecken = flecken.resize(groesse, Image.Resampling.LANCZOS)
        entwurf = entwurf.resize(groesse, Image.Resampling.LANCZOS)
        foto_klein = ki.resize(groesse, Image.Resampling.LANCZOS)
        ki = fotografiere(ki, groesse, float(np.interp(details, (0, 0.5, 1), e.foto_scharf)))
        ki = angleichen.nur_feines(ki, foto_klein, None if punkte_ki is None else punkte_ki * mass, haut)
        if seite and bartlos > 0 and not gefleckt:
            ki = angleichen.ohne_borsten(ki, haut, 0.8 * borsten_weg)
        if seite and glatt > 0:
            ki = angleichen.glatte_wange(ki, rendering, haut, maske, umriss, glatt)
        ki = mit_front(ki, rendering)
        if stoff is not None:  # die feinen Maschen verkraftet das Fotomodell auch beim Festhalten nicht
            ki = Image.composite(rendering, ki, lies(stoff, "L"))
        if punkte_ki is not None:
            ki = angleichen.hautton(ki, punkte_ki * mass, rendering, punkte * mass, haut, 0.5)
            ki = angleichen.hals(ki, punkte_ki * mass, nackt)
            ki = angleichen.poren(ki, punkte_ki * mass, haut, float(np.interp(details, (0, 0.5, 1), (0.35, 1, 1.6))))
            ki = angleichen.relief(ki, punkte_ki * mass, rendering, punkte * mass, {"nasenfalten": 0.4 * geruempft})
        if flecken is not None:
            # Große Flecken und die Narbe glättet das Modell dabei, ein Hauch davon kommt deshalb noch einmal darüber.
            ki = ImageChops.multiply(ki, Image.blend(Image.new("RGB", groesse, "white"), flecken, e.nachtrag_flecken))
        if stoff is not None:
            stoff = lies(stoff, "L")
            ki = angleichen.stoff(ki, rendering, stoff)
        if details > 0.5:
            kopf = (np.array(umriss.convert("L")) > 2).astype(np.float32)
            ki = angleichen.ohne_saum(ki, kopf if maske is None else np.maximum(kopf, maske), haut, wand,
                                      None if treu is None else cv2.resize(treu, groesse, interpolation=cv2.INTER_LINEAR))
        ki = angleichen.freistellen(
            ki, umriss, maske, gekaemmt, None if stoff is None else np.array(stoff).astype(np.float32) / 255,
            dicht_bis, entwurf)
        if offen is not None and not seite:  # die Seiten richten sich schon nach dem Bild von vorn
            ki = angleichen.haarfarbe(ki, rendering, offen, min(1.0, 2 * grau))
        # Das Gesicht von vorn, das auf der Seite schon liegt, hat sein Korn bereits.
        return angleichen.korn(ki, None if treue is None else 1 - np.array(lies(treue, "L")).astype(np.float32) / 255)
