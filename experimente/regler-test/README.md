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
