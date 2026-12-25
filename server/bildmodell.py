"""Macht aus dem gerenderten FaceMaker-Gesicht ein realistisches Bild.

Kein eigenes Training: Das Rendering ist das Startbild, Tiefenkarte und Kanten steuern ein fertiges
Bildmodell (Stable Diffusion 1.5 mit Realistic Vision 5.1, zwei ControlNets und LCM). Die Tiefe gibt die
Kopfform vor, die Kanten geben Mund, Brauen und Lider vor, die in der Tiefe kaum zu sehen sind. Der Seed bleibt fest, damit
sich beim Ziehen an einem Regler nur das ändert, was der Regler ändert. Make-up und Augenfarbe legt die
Webseite danach selbst darüber (web/src/szene.ts), das Bildmodell übernimmt sie zu schwach. Mund und Haare rückt angleichen.py zurecht.
"""

from __future__ import annotations

import itertools
import logging
import math
from dataclasses import dataclass

import cv2
import numpy as np
import torch
from diffusers import AutoencoderKL, ControlNetModel, LCMScheduler, StableDiffusionControlNetImg2ImgPipeline
from PIL import Image

import angleichen

log = logging.getLogger("facemaker")
BREITE = 512
TEXTE = 1000  # so viele Textvektoren bleiben im Speicher, jeder braucht etwa 0,1 MB

# Beschreibungen an den Stufen der Regler. Dazwischen werden die Textvektoren gemischt, nicht die Wörter
# umgeschaltet. So springt das Gesicht nicht, wenn ein Regler eine Stufe überschreitet.
GESCHLECHT = ["woman", "man"]
HAUT = ["very dark brown skin", "tan skin", "very pale skin"]
HAARE = ["black", "brown", "medium blonde", "ginger red", "light platinum blonde"]
# Haarlänge, passend zu den Stufen des Reglers. Bei der ersten ist das Haar zurückgekämmt, Wellen gibt es dort nicht.
LAENGEN = [
    "short {haare} hair combed back", "short soft {wellen} {haare} hair, side part", "chin-length soft {wellen} {haare} hair, side part",
    "shoulder-length soft {wellen} {haare} hair, side part", "long loose soft {wellen} {haare} hair, side part"]
WELLEN = ["straight", "wavy", "curly"]
ALTER = ["20", "30", "40", "50", "60", "70", "80"]
STANDARDALTER = 1 / 6
AUGEN = ["black", "brown", "amber", "vivid green", "deep blue", "bright light blue", "light grey"]

PROMPT = (
    "RAW photo, passport portrait of an adult {geschlecht}, {alter} years old, {haut}, "
    "{frisur}, {augen} eyes, neutral expression, natural skin texture, pores, "
    "grey t-shirt, plain grey background, soft daylight, 85mm, photorealistic"
)

# Merkmale jenseits des alten FaceMaker. Jedes bekommt einen eigenen Textabschnitt, siehe `abschnitte`.
MERKMAL = "RAW photo, close-up portrait of an adult {geschlecht}, {merkmal}, photorealistic"
FALTEN = "80 years old, elderly, deeply wrinkled skin, forehead wrinkles, crow's feet, deep nasolabial folds, eye bags"
BARTLAENGEN = ["clean-shaven", "very short beard stubble", "short trimmed {form}", "thick {form}", "very long {form}"]
BARTFORMEN = ["moustache, clean-shaven chin and cheeks", "goatee and moustache, clean-shaven cheeks", "full beard"]
EINZELNE = {
    "skinFreckles": "many natural freckles across nose and cheeks",
    "skinMoles": "several small dark moles on the face",
    "skinScar": "one long healed scar across the cheek",
    "hairGrey": "natural grey hair",
    "originAfrican": "Black African facial features",
    "originEastAsian": "East Asian facial features",
    "originSouthAsian": "South Asian Indian facial features",
}


@dataclass(frozen=True)
class Einstellungen:
    staerke: float = 0.4  # wie weit sich das Bild vom Rendering lösen darf
    tiefe: float = 1.3  # wie streng die Tiefenkarte gilt
    kanten: float = 1.0  # wie streng die Kanten gelten
    schritte: int = 15  # davon wird der Anteil `staerke` gerechnet
    seed: int = 7


def zwischen(wert: float, stufen: list[str]) -> list[tuple[str, float]]:
    """Die ein oder zwei benachbarten Stufen mit ihren Anteilen."""
    x = min(1.0, max(0.0, wert)) * (len(stufen) - 1)
    i = min(int(x), len(stufen) - 2)
    paare = [(stufen[i], 1 - (x - i)), (stufen[i + 1], x - i)]
    return [(s, a) for s, a in paare if a > 1e-6]


def beschreibungen(werte: dict[str, float]) -> list[tuple[str, float]]:
    """Alle nötigen Prompts mit Gewichten, die zusammen 1 ergeben."""
    achsen = [
        zwischen(werte.get("faceGender", 0.5), GESCHLECHT),
        zwischen(werte.get("skinColor", 0.5), HAUT),
        zwischen(werte.get("hairColor", 0.5), HAARE),
        zwischen(werte.get("eyeColor", 1 / 6), AUGEN),
        zwischen(werte.get("hairLength", 0), LAENGEN),
        zwischen(werte.get("hairWaves", 0), WELLEN),
        zwischen(werte.get("faceAge", STANDARDALTER), ALTER),
    ]
    namen = ["geschlecht", "haut", "haare", "augen", "laenge", "wellen", "alter"]
    ergebnis: dict[str, float] = {}
    for wahl in itertools.product(*achsen):
        worte = {name: wort for name, (wort, _) in zip(namen, wahl)}
        prompt = PROMPT.format(frisur=worte["laenge"].format(**worte), **worte)
        # Zurückgekämmt gibt es denselben Text für alle Wellen.
        ergebnis[prompt] = ergebnis.get(prompt, 0) + math.prod(anteil for _, anteil in wahl)
    return list(ergebnis.items())


def abschnitte(werte: dict[str, float]) -> list[tuple[float, list[tuple[str, float]]]]:
    """Je Merkmal, das von der Grundstellung abweicht: wie stark es gilt (0 bis 1) und seine Prompts mit Gewichten.

    Alle Merkmale mit allen Stufen der übrigen Regler zu verbinden, gäbe Tausende Texte. Deshalb steht jedes für sich.
    """
    geschlecht = zwischen(werte.get("faceGender", 0.5), GESCHLECHT)

    def texte(merkmale: list[tuple[str, float]]) -> list[tuple[str, float]]:
        return [(MERKMAL.format(geschlecht=g, merkmal=m), a * b) for g, a in geschlecht for m, b in merkmale]

    ergebnis = []
    alt = (werte.get("faceAge", STANDARDALTER) - STANDARDALTER) / (1 - STANDARDALTER)
    if alt > 0:
        ergebnis.append((alt, texte([(FALTEN, 1.0)])))
    bart = werte.get("beardLength", 0)
    if bart > 0:
        formen = zwischen(werte.get("beardShape", 1), BARTFORMEN)
        merkmale = [(l.format(form=f), a * b) for l, a in zwischen(bart, BARTLAENGEN) for f, b in formen]
        ergebnis.append((min(1.0, 4 * bart), texte(merkmale)))
    for name, merkmal in EINZELNE.items():
        if werte.get(name, 0) > 0:
            ergebnis.append((werte[name], texte([(merkmal, 1.0)])))
    return ergebnis


def kantenbild(bild: Image.Image) -> Image.Image:
    """Die Linien des Renderings. Das Weichzeichnen hält Poren und Hautflecken heraus."""
    grau = cv2.GaussianBlur(np.array(bild.convert("L")), (5, 5), 0)
    return Image.fromarray(cv2.Canny(grau, 25, 60)).convert("RGB")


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

        steuernetze = [
            ControlNetModel.from_pretrained(name, variant="fp16", torch_dtype=typ)
            for name in ("lllyasviel/control_v11f1p_sd15_depth", "lllyasviel/control_v11p_sd15_canny")]
        # Dieser Decoder verträgt halbe Genauigkeit, der eingebaute liefert damit gelegentlich schwarze Bilder.
        vae = AutoencoderKL.from_pretrained("stabilityai/sd-vae-ft-mse", torch_dtype=typ)
        self.pipe = StableDiffusionControlNetImg2ImgPipeline.from_pretrained(
            "SG161222/Realistic_Vision_V5.1_noVAE", controlnet=steuernetze, vae=vae,
            safety_checker=None, feature_extractor=None, requires_safety_checker=False, torch_dtype=typ)
        self.pipe.load_lora_weights(
            "latent-consistency/lcm-lora-sdv1-5", weight_name="pytorch_lora_weights.safetensors")
        self.pipe.fuse_lora()
        self.pipe.unload_lora_weights()
        self.pipe.scheduler = LCMScheduler.from_config(self.pipe.scheduler.config)
        self.pipe.set_progress_bar_config(disable=True)
        self.pipe.to(self.geraet)
        self._texte: dict[str, torch.Tensor] = {}
        try:
            self._landmarken = angleichen.Landmarken()
        except Exception:  # noqa: BLE001 - ohne Landmarken bleibt nur der Mund ungenauer
            log.exception("Landmarken nicht verfügbar, der Mund wird nicht nachgeführt")
            self._landmarken = lambda bild: None

    def _textvektor(self, werte: dict[str, float]) -> torch.Tensor:
        """Der Text zum Gesicht und dahinter ein Abschnitt je Merkmal.

        Ein Abschnitt geht vom Text des Gesichts stufenlos in den des Merkmals über. Der doppelte Text allein ändert das Bild
        nicht, weil sich die Aufmerksamkeit des Modells nur gleichmäßig aufteilt. So springt nichts, wenn ein Merkmal dazukommt.
        """
        liste, merkmale = beschreibungen(werte), abschnitte(werte)
        noetig = [p for p, _ in itertools.chain(liste, *(texte for _, texte in merkmale))]
        fehlend = [p for p in dict.fromkeys(noetig) if p not in self._texte]
        if len(self._texte) + len(fehlend) > TEXTE:  # sonst wächst der Speicher mit jeder neuen Mischung
            self._texte = {p: self._texte[p] for p in noetig if p in self._texte}
        # Bis zu 128 Texte fehlen, wenn alle Regler zwischen zwei Stufen stehen. In Gruppen brauchen sie weniger Speicher.
        for i in range(0, len(fehlend), 16):
            gruppe = fehlend[i:i + 16]
            vektoren = self.pipe.encode_prompt(gruppe, self.geraet, 1, False)[0]
            # Kopien, sonst hält jeder einzelne Vektor den Speicher seiner ganzen Gruppe fest.
            self._texte.update((p, v.clone()) for p, v in zip(gruppe, vektoren.split(1)))

        def mische(texte: list[tuple[str, float]]) -> torch.Tensor:
            return sum(self._texte[p] * anteil for p, anteil in texte)

        gesicht = mische(liste)
        return torch.cat([gesicht] + [gesicht + (mische(texte) - gesicht) * staerke for staerke, texte in merkmale], 1)

    @torch.inference_mode()
    def erzeuge(
        self, bild: Image.Image, tiefe: Image.Image, werte: dict[str, float],
        seed: int | None = None, haare: Image.Image | None = None, stoff: Image.Image | None = None,
        linien: Image.Image | None = None,
    ) -> Image.Image:
        """`linien` ist das Rendering ohne Sommersprossen, Stoppeln und Falten, aus ihm entstehen die Kanten."""
        e = self.einstellungen
        # Das Modell rechnet in Achtelbildern, mit Vielfachen von 64 bleibt es auf der sicheren Seite.
        groesse = (BREITE, min(1024, max(256, 64 * round(BREITE * bild.height / bild.width / 64))))
        rendering, tiefe = (b.convert("RGB").resize(groesse, Image.Resampling.LANCZOS) for b in (bild, tiefe))
        punkte = self._landmarken(rendering)
        start = rendering
        linien = linien.convert("RGB").resize(groesse, Image.Resampling.LANCZOS) if linien is not None else rendering
        if punkte is not None:
            start, tiefe, linien = angleichen.ueblicher_mund([rendering, tiefe, linien], punkte)
        ki = self.pipe(
            prompt_embeds=self._textvektor(werte),
            image=start,
            control_image=[tiefe, kantenbild(linien)],
            strength=e.staerke,
            num_inference_steps=e.schritte,
            guidance_scale=1.0,
            controlnet_conditioning_scale=[e.tiefe, e.kanten],
            # Der Zufall kommt immer von der CPU, dann liefert jeder Rechner dasselbe Startrauschen.
            generator=torch.Generator("cpu").manual_seed(e.seed if seed is None else seed),
        ).images[0]
        punkte_ki = self._landmarken(ki) if punkte is not None else None
        if punkte_ki is not None:
            ki = angleichen.mund(ki, punkte_ki, punkte)
        if haare is not None:
            # Unter 0,1 gilt die Haut als ganz dunkel, ab 0,4 nicht mehr.
            dunkel = min(1.0, max(0.0, (0.4 - werte.get("skinColor", 0.5)) / 0.3))
            # Offenes Haar füllt viel vom Bild und gerät dem Modell sonst oft rötlich.
            offen = 0.7 * min(1.0, 4 * werte.get("hairLength", 0))
            # Graues Haar wird sonst beige.
            offen = max(offen, 0.9 * werte.get("hairGrey", 0))
            ki = angleichen.haare(ki, rendering, haare.resize(groesse, Image.Resampling.LANCZOS), dunkel, offen)
        if stoff is not None:
            ki = angleichen.stoff(ki, rendering, stoff.resize(groesse, Image.Resampling.LANCZOS))
        return ki
