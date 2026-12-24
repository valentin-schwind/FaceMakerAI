# Regler-Test: FaceMaker-Regler auf realistische Gesichter

Drei Regler (Nasenbreite, Kieferform, Hautfarbe), fünf Stufen, drei Gesichter. Kein Training: Das gerenderte
FaceMaker-Gesicht ist das Startbild, die Tiefenkarte steuert ein fertiges Bildmodell (Stable Diffusion 1.5,
Realistic Vision 5.1, Depth-ControlNet, LCM). Fester Seed, gleicher Prompt pro Gesicht.

## Ergebnis (24.12.2026)

Übertragene Reglerwirkung = Spanne im KI-Bild / Spanne im Rendering (0 % bis 100 %).

| Regler | Gesicht A | B | C | Ähnlichkeit zum Grundgesicht (SFace) |
|---|---|---|---|---|
| Nasenbreite, ganzer Kopf, scale 0.8 | 23 % | 27 % | 35 % | 0.95-0.99 |
| Nasenbreite, enger Ausschnitt, scale 1.3 | 98 % | 71 % | 101 % | 0.81-0.96 |
| Kieferform, ganzer Kopf, scale 0.8 | 77 % | 90 % | 77 % | 0.89-0.98 |
| Hautfarbe (Helligkeit), ganzer Kopf, scale 0.8 | 95 % | 92 % | 94 % | 0.67-0.99 |

Einschränkung: Die drei Grundgesichter ähneln einander schon mit 0.57-0.83. Der Identitätswert trennt hier also
schwach, vor allem an den Reglerenden. Ganz dunkle Haut verändert bei A auch die Haarfarbe.

## Ausführen

Braucht `pip install torch diffusers transformers accelerate peft mediapipe opencv-contrib-python`, Playwright,
das alte Repo (`git clone https://github.com/valentin-schwind/facemaker`), `fl.task` (MediaPipe Face Landmarker)
und `sface.onnx` (Hugging Face: opencv/face_recognition_sface) im Arbeitsordner.

    node render.js 9 -4 r            # ganzer Kopf: Bildwinkel, Blickhöhe, Ausgabeordner
    node render.js 6 -12 rt          # enger Ausschnitt
    python gen.py r g 0.4 0.8        # etwa 40 s pro Bild auf 4 CPU-Kernen
    python gen.py rt gt 0.4 1.3
    python landmarken.py g g.json && python identitaet.py g g.json

## Alle 28 Formregler (24.12.2026)

Vier verschiedene Gesichter (`gesichter.json`), jeder Regler auf 0 und 1, enger Ausschnitt. Das KI-Bild bekommt Tiefe (1.3)
und Kanten des Renderings (1.0) als Vorgabe. "Übertragen" ist die Verschiebung der 478 Landmarken im KI-Bild, projiziert auf
die im Rendering, Mittel über vier Gesichter. "Ähnlichkeit" ist der kleinste SFace-Wert zum eigenen Grundgesicht. Verschiedene
Personen liegen bei 0.41 bis 0.65.

| Regler | nur Tiefe | Tiefe und Kanten | Ähnlichkeit |
|---|---|---|---|
| noseLength | 115 % | 111 % | 0.72 |
| jawLength | 108 % | 109 % | 0.90 |
| eyeHeight | 97 % | 101 % | 0.70 |
| faceStyle | 97 % | 99 % | 0.25 |
| jawShape | 101 % | 96 % | 0.88 |
| mouthOverlap | 41 % | 96 % | 0.93 |
| noseShape | 98 % | 95 % | 0.91 |
| faceGender | 94 % | 94 % | 0.81 |
| eyeRotation | 49 % | 93 % | 0.84 |
| eyeDistance | 50 % | 92 % | 0.53 |
| mouthHeight | 69 % | 92 % | 0.71 |
| mouthDepth | 91 % | 90 % | 0.95 |
| noseWidth | 90 % | 89 % | 0.62 |
| eyebrowsShape | 33 % | 86 % | 0.86 |
| jawChin | 80 % | 84 % | 0.95 |
| cheeksBone | 75 % | 84 % | 0.94 |
| eyeSize | 57 % | 82 % | 0.77 |
| foreheadHeight | 52 % | 78 % | 0.91 |
| eyeShape | 80 % | 77 % | 0.87 |
| eyeOpening | 61 % | 76 % | 0.95 |
| noseCartilage | 83 % | 75 % | 0.95 |
| lipRatio | 34 % | 65 % | 0.92 |
| eyeDepth | 8 % | 65 % | 0.97 |
| mouthVolume | 28 % | 63 % | 0.90 |
| throatSize | 60 % | 56 % | 0.97 |
| mouthWidth | 13 % | 40 % | 0.92 |
| noseBridge | 50 % | 37 % | 0.93 |
| earSize | 22 % | 25 % | 0.96 |

earSize und throatSize lassen sich so nicht messen, weil dort keine Landmarken liegen; im Bild wirken sie. Die Kantenvorgabe
lässt Falten und graue Haare aus dem Prompt schwächer werden (Gesicht P2).

    export FACEMAKER=<altes Repo>
    node render_alle.js renderings gesichter.json
    python gen_alle.py gesichter.json renderings ki      # CPU mit bfloat16 (AMX) etwa 6 bis 9 s pro Bild, CUDA ungetestet
    python messen_alle.py renderings ki messwerte.json
    python uebersicht.py

## Mund und Haare (`angleichen.py`)

Das Bildmodell zieht extreme Münder zum üblichen Mund zurück. Deshalb bekommt es sehr schmale Münder vorher auf übliche
Breite gebracht (sonst öffnet es sie), und danach wird der Mund weich auf die Landmarken des Renderings verzerrt. Kostet
zwei Landmarken-Erkennungen und eine Verzerrung, zusammen deutlich unter einer Sekunde. Mittel über vier Gesichter:

| Regler | vorher | nachher |
|---|---|---|
| mouthWidth | 40 % | 84 % |
| mouthVolume | 63 % | 94 % |
| lipRatio | 65 % | 104 % |
| mouthHeight | 92 % | 98 % |
| mouthOverlap | 96 % | 92 % |
| mouthDepth | 90 % | 86 % |

Haare: Neben sehr dunkler Haut (skinColor 0, hairColor 0.5) wurden sie im KI-Bild fast weißblond (Helligkeit 51 statt 22
bei mittlerer Haut). Andere Prompts ändern daran nichts. `haare()` begrenzt sie mit der Haarmaske (`_h.png`) auf die
Helligkeit und den Farbton des Renderings (34). Gemessen auf 8-Bit-Lab, ein Streifen links oben. Geprüft mit zwei
Haarfarben (schwarz, mittelblond) und drei Hautstufen.

Braucht zusätzlich `scipy` und `fl.task` im Arbeitsordner.
