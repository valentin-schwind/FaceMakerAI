/** Die Erklärungen hinter den Fragezeichen, nach den Texten des alten FaceMaker. */

import { REGLER_NACH_NAME, type Gruppe, type Text } from "./regler";

const t = (de: string, en: string): Text => ({ de, en });

export const HILFE: Record<Gruppe, { titel: Text; einleitung?: Text; regler: Record<string, Text> }> = {
  general: {
    titel: t("Allgemeine Eigenschaften", "General Features"),
    regler: {
      expression: t("führt von neutral nach rechts zur Freude, nach links über Trauer, Angst und Ekel bis zur Wut. Auf halbem Weg ist es ein leichtes Lächeln oder ein etwas trauriger Blick.",
        "goes from neutral to joy on the right, and to the left through sadness, fear and disgust to anger. Halfway it is a slight smile or a slightly sad look."),
      faceGender: t("blendet stufenlos zwischen weiblichem und männlichem Gesicht.", "blends seamlessly between a female and a male face."),
      faceStyle: t("blendet zwischen einem realistischen und einem Cartoon-Gesicht.", "blends between a realistic and a cartoon face."),
      skinDetails: t("stellt ein, wie viele Einzelheiten Haut und Haare zeigen: links glatt, in der Mitte wie auf einem Foto, rechts mit Poren und feinsten Haaren.", "sets how much detail skin and hair show: smooth on the left, like a photo in the middle, with pores and finest hairs on the right."),
      skinColor: t("bestimmt die Pigmentierung des Gesichts.", "sets the pigmentation of the face."),
    },
  },
  eyes: {
    titel: t("Die Augen", "The Eyes"),
    regler: {
      eyeSize: t("vergrößert oder verkleinert die Augen.", "makes the eyes bigger or smaller."),
      eyeHeight: t("schiebt die Augen nach oben oder unten.", "moves the eyes up or down."),
      eyeDistance: t("schiebt die Augen nach innen oder außen.", "moves the eyes in or out."),
      eyeOpening: t("öffnet die Lider weiter oder schließt sie etwas.", "opens the lids wider or closes them a little."),
      eyeColor: t("färbt die Iris von schwarz über braun, grün und blau bis grau.", "changes the iris from black through brown, green and blue to grey."),
      eyeShape: t("verändert den Augentyp, etwa hängend, oval oder mandelförmig.", "changes the type of eye, such as droopy, oval or almond-shaped."),
      eyeRotation: t("dreht die Augen nach innen oder außen.", "rotates the eyes inwards or outwards."),
      eyeDepth: t("lässt die Augäpfel hervorstehen oder tiefer liegen.", "sets how far the eyeballs stand out or lie back."),
    },
  },
  eyebrows: {
    titel: t("Die Augenbrauen", "The Eyebrows"),
    regler: {
      eyebrowsShape: t("regelt die Krümmung von spitz über gerade und rund bis hakenförmig.", "controls the curve of the brows, from pointed to hooked."),
      eyebrowsColor: t("nutzt die gleichen Farben wie die Haare.", "uses the same colors as the hair."),
      eyebrowsLine: t("steuert, wie dicht die Brauen sind.", "controls how dense the brows are."),
      eyebrowsLength: t("lässt die Brauen nach außen kürzer oder länger auslaufen.", "makes the brows end closer in or further out."),
    },
  },
  nose: {
    titel: t("Die Nase", "The Nose"),
    regler: {
      noseLength: t("steuert die Länge der Nase.", "controls the length of the nose."),
      noseWidth: t("verändert die Breite der Nasenspitze und der Nasenlöcher.", "changes the width of the tip and the nostrils."),
      noseBridge: t("verändert die Breite des oberen Nasenknochens.", "controls the width of the nose bone."),
      noseShape: t("verändert die ganze Nase von stups- bis hakenförmig.", "changes the whole nose from snub to hooked."),
      noseCartilage: t("verändert den Knorpel an der Nasenspitze.", "changes the cartilage at the tip of the nose."),
    },
  },
  mouth: {
    titel: t("Mund und Lippen", "Mouth and Lips"),
    regler: {
      mouthWidth: t("verändert den Abstand der Mundwinkel.", "changes the distance between the corners of the mouth."),
      mouthDepth: t("schiebt die Lippen vor oder zurück.", "moves the lips forwards or backwards."),
      mouthHeight: t("schiebt den Mund nach oben oder unten.", "moves the mouth up or down."),
      lipRatio: t("bestimmt, welche der beiden Lippen größer ist.", "controls the relative size of both lips."),
      mouthVolume: t("macht beide Lippen voller oder dünner.", "makes both lips fuller or thinner."),
      mouthOverlap: t("biegt die Lippen nach unten oder oben.", "bends the lips down or up."),
    },
  },
  jaw: {
    titel: t("Kiefer und Kinn", "Jaw and Chin"),
    einleitung: t("Diese Einstellungen beeinflussen auch die Kopfform.", "These settings also influence the shape of the head."),
    regler: {
      jawShape: t("formt den Kiefer dreieckig oder eckig.", "shapes the jaw from triangle to square."),
      jawChin: t("formt das Kinn von spitz bis gespalten.", "shapes the chin from pointed to cleft."),
      jawLength: t("verändert die Länge des Kinns.", "controls the length of the chin."),
      cheeksBone: t("können voll oder hager sein.", "can be full or scraggy."),
    },
  },
  outerface: {
    titel: t("Die äußere Gesichtsform", "The Outer Face"),
    regler: {
      earSize: t("vergrößert oder verkleinert die Ohren.", "makes the ears bigger or smaller."),
      throatSize: t("macht den Hals dicker oder dünner.", "makes the throat thicker or thinner."),
      foreheadHeight: t("verschiebt Stirn und Haaransatz.", "moves the forehead and the hairline."),
    },
  },
  hair: {
    titel: t("Die Haare", "The Hair"),
    einleitung: t("Wellen, Strähnen und Volumen wirken nur bei offenem Haar, also sobald die Haarlänge nicht ganz links steht.", "Waves, strands and volume only affect loose hair, so once the hair length is not at the far left."),
    regler: {
      hairColor: t("blendet zwischen schwarz, brünett, blond, rot und hellblond.", "blends between black, brunette, blonde, red and bright blonde."),
      hairLength: t("lässt das Haar offen fallen, von kurz bis lang. Ganz links ist es zurückgekämmt.", "lets the hair fall loose, from short to long. At the far left it is combed back."),
      hairWaves: t("macht offenes Haar glatt, wellig oder lockig.", "makes loose hair straight, wavy or curly."),
      hairCoils: t("macht offenes Haar kraus, bis zum runden Afro.", "makes loose hair coily, up to a round afro."),
      hairBangs: t("lässt offenes Haar in die Stirn fallen, bis zu den Brauen.", "lets loose hair fall over the forehead, down to the brows."),
      hairParting: t("legt den Scheitel nach links, in die Mitte oder nach rechts.", "moves the parting to the left, the middle or the right."),
      hairStrands: t("legt das Haar fein und gleichmäßig oder bündelt es zu dicken Strähnen.", "spreads the hair finely and evenly or gathers it into thick strands."),
      hairVolume: t("bestimmt, wie weit das Haar vom Kopf absteht.", "sets how far the hair stands out from the head."),
      hairGrey: t("lässt Haare, Bart und etwas schwächer auch die Brauen ergrauen.", "turns hair and beard grey, and the brows to a lesser degree."),
    },
  },
  skin: {
    titel: t("Alter und Haut", "Age and Skin"),
    einleitung: t("Hautfarbe und Unebenheiten stehen unter „Allgemein“.", "Skin color and pores are under “General”."),
    regler: {
      faceAge: t("lässt das Gesicht von 20 bis 80 Jahre altern, mit Falten und hängenden Lidern. Graue Haare haben einen eigenen Regler.",
        "ages the face from 20 to 80 years, with wrinkles and drooping lids. Grey hair has its own slider."),
      faceAsymmetry: t("macht beide Gesichtshälften ungleich.", "makes the two halves of the face differ."),
      skinFreckles: t("sitzen vor allem auf Nase und Wangen.", "sit mostly on the nose and cheeks."),
      skinMoles: t("sind einzelne dunkle Punkte im Gesicht.", "are single dark spots on the face."),
      skinScar: t("zieht sich über eine Wange.", "runs across one cheek."),
    },
  },
  beard: {
    titel: t("Der Bart", "The Beard"),
    einleitung: t("Form und Dichte wirken erst, wenn die Bartlänge nicht ganz links steht. Die Farbe kommt von den Haaren.",
      "Shape and density only take effect once the beard length is not at the far left. The color comes from the hair."),
    regler: {
      beardShape: t("reicht vom Schnurrbart über den Kinnbart bis zum Vollbart.", "goes from a moustache through a goatee to a full beard."),
      beardLength: t("reicht von glatt rasiert über Stoppeln bis lang.", "goes from clean-shaven through stubble to long."),
      beardDensity: t("bestimmt, wie viele Haare wachsen.", "sets how many hairs grow."),
    },
  },
  origin: {
    titel: t("Die Herkunft", "The Origin"),
    einleitung: t(
      "Ganz links ist es das europäische Durchschnittsgesicht des alten FaceMaker. Die Regler ändern nur Gesichtszüge und lassen sich mischen, die Hautfarbe bleibt, wie sie eingestellt ist. Es sind mittlere Unterschiede, innerhalb jeder Gruppe sehen Menschen sehr verschieden aus.",
      "At the far left it is the average European face of the old FaceMaker. The sliders only change facial features and can be mixed, the skin color stays as set. They show average differences, people within each group look very different from one another."),
    regler: {
      originAfrican: t("folgt gemessenen Mittelwerten von Nase, Mund und Kiefer.", "follows measured averages of nose, mouth and jaw."),
      originEastAsian: t("folgt gemessenen Mittelwerten der Gesichts- und Nasenbreite.", "follows measured averages of face and nose width."),
      originSouthAsian: t("ist geschätzt, vergleichbare Messwerte fehlen noch.", "is an estimate, comparable measurements are still missing."),
    },
  },
  makeUp: {
    titel: t("Das Make-up", "The Make-up"),
    regler: {
      eyeShadow: t("umrandet die Augen dunkel.", "highlights the eyes with a dark shadow."),
      lipStick: t("färbt die Lippen rot.", "adds red color to the lips."),
      rouge: t("betont die Wangen mit einem rötlichen Teint.", "emphasizes the cheeks with a red tint."),
    },
  },
};

export const reglerTitel = (name: string): Text => REGLER_NACH_NAME.get(name)!.titel;
