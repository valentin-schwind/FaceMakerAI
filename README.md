# FaceMakerAI

Nachfolger von [FaceMaker](https://github.com/valentin-schwind/facemaker): Gesichter mit 58 Reglern gestalten,
als 3D-Modell und als realistisches KI-Gesicht zu denselben Werten.

- **3D-Modell:** läuft komplett im Browser und reagiert sofort. Form und Aussehen entsprechen dem alten FaceMaker.
- **KI-Gesicht:** kommt vom Bildserver (`server/`). Er braucht für flüssiges Arbeiten eine Grafikkarte. Ohne ihn läuft
  die Seite trotzdem, es bleibt dann beim 3D-Modell.

## Starten

Voraussetzungen: [Node.js](https://nodejs.org) ab Version 22 und Python 3.11 bis 3.13.

    cd web
    npm install
    npm run build
    cd ..
    python -m venv .venv
    .venv\Scripts\activate              # Linux und macOS: source .venv/bin/activate
    pip install torch --index-url https://download.pytorch.org/whl/cu128
    pip install -r server/requirements.txt
    python server/app.py

Danach http://127.0.0.1:8000 öffnen. Beim ersten Start lädt der Server etwa 15 GB Modelle herunter, das 3D-Modell ist
sofort bedienbar.

Unter Windows ist die Zeile mit `--index-url` wichtig, sonst installiert `pip` ein PyTorch ohne Unterstützung für die
Grafikkarte. Karten der RTX-50-Reihe brauchen mindestens `cu128`.

Unter Linux braucht MediaPipe zusätzlich `libegl1` und `libgles2`. Fehlt es, läuft der Server trotzdem, nur sehr schmale
und breite Münder kommen dann schwächer an.

Der Server ist nur auf dem eigenen Rechner erreichbar. Mit `--host 0.0.0.0` öffnet er sich für das ganze Netzwerk, eine
Anmeldung gibt es nicht.

## Entwickeln

    python server/app.py                # Bildserver auf Port 8000
    cd web && npm run dev               # Seite mit sofortiger Aktualisierung, reicht /api an Port 8000 weiter

    cd web && npm test
    cd server && python -m pytest       # braucht zusätzlich pytest und httpx

## Aufbau

| Ort | Inhalt |
|---|---|
| `web/src/regler.ts` | alle Regler als Daten: Namen, Enden, Formen, Kamerablick |
| `web/src/gesicht.ts` | Reglerwerte zu Morphgewichten und Texturebenen |
| `web/src/frisur.ts` | offenes Haar: Strähnen nach Länge, Wellen und Krause |
| `web/src/bart.ts` | Barthaare nach Länge, Form und Dichte |
| `web/src/modelle.ts`, `shader.ts`, `szene.ts` | Verformung, Hautschattierung, Darstellung |
| `web/src/ki.ts` | hält das KI-Gesicht auf dem Stand der Regler |
| `server/bildmodell.py` | Rendering, Tiefenkarte und Kanten zu realistischem Bild |
| `server/angleichen.py` | rückt den Mund auf seinen Platz, gleicht Farben an und stellt den Kopf frei |
| `tools/assets_konvertieren.py` | erzeugt `web/public/assets` aus dem alten Repo |
| `tools/pullover.py` | webt den Stoff des Pullovers: Maschen, Bündchen, Nähte und Falten |
| `tools/haut_ebenen.py` | erzeugt die Texturen für Falten, Sommersprossen, Muttermale, Narbe, Bart und graues Haar |

### Wie das KI-Gesicht entsteht

Die Seite schickt das gerenderte Gesicht und seine Tiefenkarte an den Server. Stable Diffusion XL (RealVisXL Lightning)
macht daraus in sechs Schritten ein Porträt mit 640 × 800 Punkten. Es trifft Form, Alter und Ausdruck, malt Haut und Haare aber zu
glatt. Deshalb malt ein zweites Modell (Realistic Vision, auf Grundlage von Stable Diffusion 1.5) jedes Bild wie auf einem
Foto nach, erst in derselben Größe, dann mit 1152 × 1440 Punkten. Der Regler „Details“ sagt, wie frei es dabei ist: Links bleibt
die glatte Haut des ersten Modells, rechts sieht das Gesicht aus wie auf einem unbearbeiteten Foto. Dafür arbeitet das zweite
Modell ohne Schnellverfahren, mit echter Führung und einem Gegentext (`GEGENTEXT`), und zeichnet im letzten Drittel frei, ohne
Tiefe und Kanten. Von der Mitte nach rechts wird außerdem der Hintergrund hell wie die Wand eines Fotostudios, in den Vorlagen und auf
der Seite, denn davor malt es Licht und Haut am natürlichsten. Offenes Haar beginnt
in beiden Modellen einige Schritte später als das Gesicht, sonst wird die Frisur schmaler als eingestellt. Die Tiefenkarte hält die Kopfform fest, die Kanten
des Renderings Mund, Brauen und Lider. Alle Merkmale stehen zusätzlich in einem Satz. Zwischen zwei Stufen eines Reglers
werden die Textvektoren gemischt, so ändert sich das Bild stufenlos (`beschreibungen` in `server/bildmodell.py`). Nahe den
Enden der Formregler darf sich das Bild weniger vom Rendering lösen, sonst zieht das Modell ungewöhnliche Formen zum
üblichen Gesicht zurück.

Was das Rendering als Strich zeigt, malt das Modell als Strich nach, dann sieht das Foto gezeichnet aus. Deshalb kommen
Haare und Falten weichgezeichnet und fast ohne Kanten an. Falten zeichnet das Modell nach dem Text, der dafür ein etwas
älteres Gesicht beschreibt und den Unterschied zu einem jungen verstärkt. Ab 62 Jahren kommen Falten und Tränensäcke im
Startbild kräftiger an, als sie das Rendering zeigt. Zwischen den Brauen zeichnet das Modell bei Alten gern Zornesfalten.
Der Server glättet sie und hebt die inneren Enden der Brauen etwas an.

Make-up und Augenfarbe schwächt das Modell stark ab, deshalb legt die Seite sie danach aus dem 3D-Modell darüber.
Make-up wirkt so ohne neues Bild. Sehr schmale und breite Münder zieht das Modell zur Mitte zurück, der Server verschiebt
die Lippen deshalb danach auf ihre Stelle im 3D-Modell. Zuletzt stellt er den Kopf frei, damit am Umriss echte Haarspitzen
stehen und nicht die Strähnen des 3D-Modells.

In der Mitte liegt das KI-Bild wie eine Haut auf dem 3D-Modell (`projiziere` in `web/src/szene.ts`). Dort haftet es: Beim
Drehen und Verformen geht es mit, neue Farben werden darauf übertragen, und das nächste KI-Bild blendet weich darüber.
Ruhen die Regler eine halbe Sekunde, rechnet der Server im Hintergrund noch je ein Bild für die linke und die rechte
Seite. Grundlage ist der gedrehte Kopf, auf dem schon das Gesicht von vorn liegt. Wo es unverzerrt aufliegt, bleibt es
unverändert (`auflegen`), neu entstehen nur Schläfe, Wange, Ohr, Haare und Hals, mit denselben beiden Modellen wie von
vorn. Dafür kommt der gedrehte Kopf schon mit 1152 × 1440 Punkten an. Haut an der Schläfe, die beim Drehen hinter Haaren hervorkommt und auf
keinem Bild zu sehen ist, bekommt die Farbe der Haut daneben. Das Drehen selbst löst keine Rechnung aus. Solange
die Seiten fehlen, zeigen schräge Stellen die Farben des 3D-Modells, an das KI-Bild angeglichen. Strähnen, an deren Stelle
die Bilder Haut zeigen, fallen beim Drehen weg, sonst stünden sie dort als harte Borsten.

Die Kamera dreht sich höchstens 45 Grad zur Seite und 30 Grad nach oben und unten, dahinter wirken die Augen verzerrt.

### Wie die Frisur entsteht

`web/src/frisur.ts` lässt 5.000 schmale Strähnen aus der Kopfhaut wachsen, kämmt sie vom Scheitel weg und
lässt sie über Kopf und Schultern nach vorn oder hinten fallen. Das Gesicht bleibt bis auf den Pony frei. Haarlänge, Wellen und Pony stehen auch im Text für das
Bildmodell, Strähnen (Bündelung) und Volumen wirken über die Form, die Haarfarbe gilt für Kopfhaut und Strähnen. Steht die Haarlänge ganz links, ist das Haar wie im alten
FaceMaker zurückgekämmt, und die übrigen Formregler für das Haar haben keine Wirkung.

Krauses Haar steht rund vom Kopf ab, die Haarlänge bestimmt dann die Größe des Afros. Damit er ganz ins Bild passt, geht
der Ausschnitt der KI-Bilder dafür etwas weiter auf (`ausschnitt` in `web/src/szene.ts`). Pony und Scheitel wirken dann kaum noch.

Nasenrücken, Nasenknorpel, Augenhöhle, Wangen und Kinngrübchen erkennt man von vorn fast nur an Licht und Schatten, und
dort malt das Bildmodell gern das Übliche. Der Server überträgt deshalb die weichen Schatten des Renderings auf diese
Zonen, je weiter der Regler von der Mitte weg steht, desto stärker (`relief`).

Die Hautfarbe übernahm das Bildmodell kaum, fast jede Haut wurde hell und rosig. Der Server bringt sie deshalb nach jedem
Durchgang auf die Farbe des Renderings (`hautton`). Eine Kurve hebt dabei die Helligkeit, denn im Foto ist Haut heller.
Der Regler „Details“ glättet Poren oder hebt sie hervor (`poren`) und steht zusätzlich im Text. Hals und Ohren malt das Fotomodell gern
orange, sie werden höchstens wenig bunter als die Wangen (`hals`). Auch Nase,
Stirn und Lippen leuchten bei ihm auf dunklerer Haut. Sie behalten deshalb im Großen die Farbe des ersten Modells (`ohne_leuchten`).

Das Bildmodell passt die Brauen gern den Haaren an. Der Server bringt sie danach auf die Farbe des 3D-Modells, gemessen an
der Haut um sie herum (`brauenfarbe` in `server/angleichen.py`). Männern ohne Bart zeichnet das Modell gern Stoppeln, die nimmt der
Server vor dem Nachzeichnen weg (`rasiere`).

### Wie der Pullover entsteht

`tools/pullover.py` rechnet den grau melierten Sweatshirtstoff aus: jede Masche, das gerippte Bündchen, die Steppnähte und
einzelne Fasern in ihrer echten Größe. Die Falten sind einzeln angelegt, jede mit eigener Länge, Breite, Richtung und
Tiefe, und eine Stoffsimulation lässt sie auf dem Körper zurechtrutschen. `FALTENWURF` wählt einen anderen Zufall. Das Ergebnis sind eine Farb- und eine Relieftextur, beleuchtet wird im Shader. Der Bildserver bekommt den Pullover
nur im Rendering zu sehen. Danach legt die Seite ihn in voller Schärfe auf das KI-Bild (`zieheAn` in `web/src/szene.ts`), deshalb
sieht er im 3D-Modell, im KI-Bild und beim Drehen gleich aus.

### Alter, Haut, Bart und Herkunft

Der Text allein bewirkt beim Bildmodell wenig, deshalb zeigt schon das 3D-Modell alle Merkmale. Falten sind eine
Texturebene je Geschlecht, gewonnen aus zwei Bildern eines Bildmodells (`tools/vorlagen`), dazu hängen Lider,
Mundwinkel und Wangen, der Kiefer wird weicher und die Lippen dünner. Der Bart besteht aus 16.000 einzelnen Haaren. Bei kurzen Bärten bekommt der
Server für die Kanten ein zweites Rendering ohne Stoppeln, sonst würden daraus dunkle Krümel. Sommersprossen, Muttermale
und Narbe lässt das Modell fast ganz weg. Der Server legt sie auf das Gesicht, bevor er es leicht
nachzeichnet, so wachsen sie in die Haut ein.

Die Regler für die Herkunft ändern nur Gesichtszüge, nie die Hautfarbe. Null ist das europäische Durchschnittsgesicht der
alten Modelle.

- **Afrikanisch, Ostasiatisch:** Am rechten Ende entsprechen Breite von Nase, Mund, Gesicht und Kiefer, Gesichtslänge,
  Augenabstand und Nasentiefe den mittleren Unterschieden aus Zhuang u. a. (2010), *Facial Anthropometric Differences among
  Gender, Ethnicity, and Age Groups*, Annals of Occupational Hygiene 54(4), 391–402, mit 3.997 Berufstätigen in den USA.
  „Ostasiatisch“ beruht auf deren Gruppe „Other“, die überwiegend, aber nicht nur asiatisch ist. Lippenvolumen und
  Augenform sind geschätzt.
- **Südasiatisch:** ganz geschätzt, vergleichbare Mittelwerte fehlen.

Es sind Mittelwerte, innerhalb jeder Gruppe unterscheiden sich Gesichter stark. Dazu kommen die Vorstellungen, die das
Bildmodell selbst mitbringt. Vor einer Studie sollten die Regler deshalb an echten Gesichtern geprüft werden.

### Ausdruck

Ein Regler führt durch die fünf Basisemotionen: Wut, Ekel, Angst, Trauer, neutral, Freude. Trauer und Freude liegen neben
neutral, dazwischen gibt es also jedes leichte Lächeln und jeden etwas traurigen Blick. Wut, Ekel und Angst erreicht man nur
über die Nachbarstufen, zwei Emotionen zugleich lassen sich nicht frei mischen.

Das alte Modell hat dafür keine Formen. Die Muskelbewegungen und die Zähne stammen aus dem
[ICT Face Model Light](https://github.com/ICT-VGL/ICT-FaceKit) (MIT-Lizenz), das auf Scans echter Gesichter beruht.
`tools/mimik_uebertragen.py` überträgt sie auf unser Netz, dort steht auch, aus welchen „Action Units“ (Ekman und Friesen) sich
jede Emotion zusammensetzt. Diese Mischung ist nach Augenschein gewählt. Vor einer Studie sollten Betrachter prüfen, ob sie die
Emotionen richtig erkennen. Bei Freude, Ekel und Angst geht der Mund auf, bei den anderen bleibt er geschlossen.

Das Bildmodell übernimmt den Ausdruck aus Form und Text. Das Fotomodell macht aus Ekel leicht ein Grinsen, dort darf es deshalb
weniger ändern. Die Falten der gerümpften Nase überträgt der Server zusätzlich aus dem Rendering (`nasenfalten` in `server/angleichen.py`). Dunkle Haut hellt er für die Kantenvorlage auf (`helle_haut` in
`server/bildmodell.py`), sonst fehlen dort Brauen, Nase und Mund. Bei Männern bewegen sich die Brauen etwas anders
(`mann_…`), weil sie tiefer sitzen und dichter sind.

### Unterschiede zum alten FaceMaker

- Das Fenster „Haare“ mit Haarlänge, Wellen, Krause, Strähnen, Volumen, Pony und Scheitel ist neu. Links und Dateien von früher gelten weiter, das Haar ist dort zurückgekämmt.
- Neu sind auch die Fenster „Alter und Haut“, „Bart“ und „Herkunft“ sowie die Regler „Graue Haare“, „Brauenlänge“ und „Ausdruck“. Das Alter beginnt bei 20 Jahren,
  30 Jahre entspricht dem bisherigen Gesicht. Gruppen lassen sich am Titel auf- und zuklappen.
- Die Schattierung folgt der Verformung. Früher blieb sie bei jeder Form die des Durchschnittsgesichts.
- Haarfarben gehen ohne durchscheinende Haut ineinander über.
- Manche Regler endeten bei Formen, die es bei Menschen nicht gibt: Augenabstand, Augendrehung, Nasenlänge, schmale Nase,
  breiter Nasenrücken, schmaler Mund, Mundhöhe und dicker Hals. Sie enden jetzt früher (`GRENZE` in `web/src/gesicht.ts`), bei 60
  bis 85 % der alten Form. Die Werte sind nach Augenschein geschätzt. Gespeicherte Gesichter sehen dort etwas gemäßigter
  aus als im alten FaceMaker. Wer Daten der alten Studie genau nachstellen will, leert diese Liste.
- Ganz helle und ganz dunkle Haut sind nicht mehr fast weiß und fast schwarz, die Pupille heller Augen ist schwarz.
- Studie, Fragebogen und das Speichern von Nutzerdaten sind nicht enthalten.

Die Reglerwerte heißen wie im alten Datensatz und haben denselben Bereich von 0 bis 1.

## Herkunft

Modelle und Texturen stammen aus dem alten FaceMaker (GPL v2), die neuen Hautebenen aus `tools/haut_ebenen.py`. Die Schrift Figtree steht unter der SIL Open
Font License, das Bildmodell RealVisXL unter der CreativeML OpenRAIL++-M, das Steuernetz (xinsir ControlNet Union) unter Apache 2.0
und der Bilddecoder (sdxl-vae-fp16-fix) unter MIT. Das Fotomodell (Realistic Vision 5.1) steht unter der
CreativeML OpenRAIL-M, seine Steuernetze (ControlNet 1.1) stehen unter der OpenRAIL-Lizenz, sein Bilddecoder (sd-vae-ft-mse) unter MIT.
