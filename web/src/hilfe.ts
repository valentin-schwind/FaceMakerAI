/** Die Erklärungen hinter den Fragezeichen, nach den Texten des alten FaceMaker. */

import { REGLER_NACH_NAME, type Gruppe, type Text } from "./regler";

const t = (de: string, en: string): Text => ({ de, en });

export const HILFE: Record<Gruppe, { titel: Text; einleitung?: Text; regler: Record<string, Text> }> = {
  general: {
    titel: t("Allgemeine Eigenschaften", "General Features"),
    regler: {
      faceGender: t("blendet stufenlos zwischen weiblichem und männlichem Gesicht.", "blends seamlessly between a female and a male face."),
      faceStyle: t("blendet zwischen einem realistischen und einem Cartoon-Gesicht.", "blends between a realistic and a cartoon face."),
      skinDetails: t("zeigt Unebenheiten auf der Haut.", "sets how smooth or porous the skin is."),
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
      hairStrands: t("legt das Haar fein und gleichmäßig oder bündelt es zu dicken Strähnen.", "spreads the hair finely and evenly or gathers it into thick strands."),
      hairVolume: t("bestimmt, wie weit das Haar vom Kopf absteht.", "sets how far the hair stands out from the head."),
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
