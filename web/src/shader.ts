/**
 * Beleuchtung des alten FaceMaker in WebGL 2.
 *
 * Haut: weich umlaufendes Licht und Glanz nach Kelemen/Szirmay-Kalos (aus "ShaderSkin" von alteredq).
 * Alles andere: Blinn-Phong wie in three.js r67. Farben werden wie damals mit Gamma 2 gerechnet,
 * deshalb das Quadrat beim Lesen und die Wurzel am Ende.
 */

export const VERTEX = /* glsl */ `
#include <common>
#include <shadowmap_pars_vertex>
varying vec2 vUv;
varying vec3 vNormale;
varying vec3 vBlick;
// Punkt und Normale bei der Aufnahme des KI-Bildes, je für das neue (0) und das vorige (1). So haftet es an der Haut.
attribute vec3 kiPunkt0;
attribute vec3 kiPunkt1;
attribute vec3 kiNormale0;
attribute vec3 kiNormale1;
#ifndef HAAR
attribute vec2 hals;
#endif
#ifdef HAUT
attribute float mund;
varying vec3 vMund; // Ort in der Breite und Höhe und wie tief die Stelle im Mund liegt
#endif
uniform mat4 kiMatrix;
uniform vec3 kiOrt;
uniform mat4 kiSeiteMatrix[2];
uniform vec3 kiSeiteOrt[2];
varying vec4 vKi0;
varying vec4 vKi1;
varying vec4 vKiLinks;
varying vec4 vKiRechts;
varying vec4 vKiZugewandt; // neues Porträt, voriges, linke und rechte Seite
varying vec2 vHals;
#ifdef HAAR
attribute vec4 haar; // Richtung der Strähne und wie viel Licht sie bekommt
varying vec4 vHaar;
varying float vStelle; // 0 an der Wurzel, 1 an der Spitze
#endif
float zugewandt(vec3 punkt, vec3 n, vec3 kamera) { return dot(normalize(n), normalize(kamera - punkt)); }
void main() {
  vUv = uv;
  #include <beginnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <project_vertex>
  #include <worldpos_vertex>
  #include <shadowmap_vertex>
  vNormale = transformedNormal;
  vBlick = -mvPosition.xyz;
  vec3 punkt0 = (modelMatrix * vec4(kiPunkt0, 1.0)).xyz, punkt1 = (modelMatrix * vec4(kiPunkt1, 1.0)).xyz;
  vKi0 = kiMatrix * vec4(punkt0, 1.0);
  vKi1 = kiMatrix * vec4(punkt1, 1.0);
  vKiLinks = kiSeiteMatrix[0] * vec4(punkt0, 1.0);
  vKiRechts = kiSeiteMatrix[1] * vec4(punkt0, 1.0);
  vKiZugewandt = vec4(
    zugewandt(punkt0, kiNormale0, kiOrt), zugewandt(punkt1, kiNormale1, kiOrt),
    zugewandt(punkt0, kiNormale0, kiSeiteOrt[0]), zugewandt(punkt0, kiNormale0, kiSeiteOrt[1]));
  #ifdef HAAR
    vHals = vec2(0.0);
    vHaar = vec4(normalMatrix * haar.xyz, haar.w);
    #ifdef PUNKTE
      vStelle = float(gl_VertexID / 2 % PUNKTE) / float(PUNKTE - 1);
    #else
      vStelle = 1.0;
    #endif
  #else
    vHals = hals;
  #endif
  #ifdef HAUT
    vMund = vec3(position.xy, mund);
  #endif
}`;

export const FRAGMENT = /* glsl */ `
#include <common>
#include <packing>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <shadowmask_pars_fragment>

uniform sampler2D tFarbe;
uniform vec3 hauptlicht;
uniform vec3 punktlicht;
varying vec2 vUv;
varying vec3 vNormale;
varying vec3 vBlick;

// Das KI-Porträt, aus seiner eigenen Kamera auf das Modell geworfen: 0 ist das neue, 1 das vorige.
uniform sampler2D tKi[2];
uniform sampler2D tKiTiefe[2];
uniform sampler2D tKiTon[2];
uniform sampler2D tKiFarbe[2];
uniform sampler2D tHaarform;
uniform float kiAnteil;
uniform float kiBlende;
uniform float kiSchraeg;
uniform float weich; // 1 auf dem Bildschirm, 0 in Vorlagen für das Bildmodell
uniform float haarPruefen; // 0 bei Stoppeln: Dort darf zwischen den Haaren des Porträts Haut zu sehen sein. Bei Haut: 1, wenn darauf ein Bart liegt
uniform sampler2D tKiSeite[2]; // der gedrehte Kopf, links und rechts
uniform sampler2D tKiSeiteTiefe[2];
uniform bool kiLinks; // zeigt die Kamera eher die linke Seite?
uniform float kiSeite[2]; // wie sehr die Seiten gelten
uniform float kiKulisse[3]; // wie sehr das flache Bild davor liegt: vorn, links, rechts
uniform float kiTreue; // 1: statt des Bilds zeigen, wo das Porträt von vorn unverzerrt aufliegt
uniform float kiGeloest[2]; // 1, wenn sich die Frisur seit dem Bild geändert hat
varying vec4 vKi0;
varying vec4 vKi1;
varying vec4 vKiLinks;
varying vec4 vKiRechts;
varying vec4 vKiZugewandt;
varying vec2 vHals;
#ifdef HAAR
varying vec4 vHaar;
varying float vStelle;
// Am Haaransatz darf das Bild Haut zeigen, dort geht die Strähne in ihr auf. Sonst stünden da einzelne Borsten.
#define AB_ANSATZ smoothstep(0.08, 0.25, vStelle)
#endif

// Wie viel von dieser Stelle aus einem der KI-Bilder kommt.
float kiBelegt = 0.0;
#ifdef HAUT
// 1 in der offenen Mundhöhle. Ihre Wand hat keine brauchbare Richtung und nicht die Farbe von Haut, deshalb gilt das Bild
// dort überall, wo nichts davor liegt.
float imMund = 0.0;
#endif
#ifdef HAAR
// Wie sicher eines der Bilder an der Stelle dieser Strähne Haut, Stoff oder Hintergrund zeigt.
float kiKahl = 0.0;
// Am Kiefer liegt neben dem Bart gleich der Hals. Dort zählt nur, was klar zur Kamera zeigt, sonst bekäme der Bart Risse.
#ifdef BART
  #define AB_ZUGEWANDT 0.3
#else
  #define AB_ZUGEWANDT 0.1
#endif

/** Bunter als das Modell, also Haut. */
float kiHautfarbe(vec3 ki, vec3 modell) {
  float bunt = (ki.r - ki.b) / max(ki.r, 0.05) - (modell.r - modell.b) / max(modell.r, 0.05);
  return smoothstep(0.14, 0.24, bunt) * smoothstep(0.25, 0.4, ki.r);
}

/**
 * Ist das hier kein Haar? Es ist viel heller als erwartet oder hat die Farbe von Haut. Die Umgebung zählt mit, sonst
 * blieben von einer Strähne einzelne Krümel stehen.
 */
float kiKeinHaar(sampler2D portraet, vec2 ort, vec3 erwartet, vec3 modell) {
  float grenze = mix(0.08, 0.2, smoothstep(0.08, 0.4, erwartet.r)); // helles Haar glänzt stärker
  float kahl = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 daneben = 5.0 / vec2(textureSize(portraet, 0)) * vec2(i < 2 ? -1.0 : 1.0, i % 2 == 0 ? -1.0 : 1.0);
    vec3 ki = texture2D(portraet, ort + daneben, 2.0).rgb;
    vec3 zuHell = ki - erwartet;
    kahl = max(kahl, max(kiHautfarbe(ki, modell), smoothstep(grenze, grenze + 0.06, min(zuHell.r, min(zuHell.g, zuHell.b)))));
  }
  return kahl;
}
#endif

/** War diese Stelle im KI-Porträt zu sehen? 0 heißt verdeckt. */
float kiOffen(sampler2D tiefe, vec2 ort, float abstand, float weite) {
  float frei = 0.0;
  vec2 schritt = weite / vec2(textureSize(tiefe, 0));
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
    float d = texture2D(tiefe, ort + vec2(x, y) * schritt).r;
    float vorn = KI_NAH * KI_FERN / (KI_FERN - d * (KI_FERN - KI_NAH));
    frei += 1.0 - smoothstep(2.0, 5.0, abstand - vorn);
  }
  return frei / 9.0;
}

/** Wie viel der weiteren Umgebung nichts verdeckt. Die Stellen liegen auf einer Spirale, so entstehen keine Stufen. */
float kiUmher(sampler2D tiefe, vec2 ort, float abstand, float weite) {
  float frei = 0.0;
  vec2 schritt = weite / vec2(textureSize(tiefe, 0));
  for (int i = 0; i < 32; i++) {
    float winkel = 2.4 * float(i);
    float d = texture2D(tiefe, ort + sqrt((float(i) + 0.5) / 32.0) * vec2(cos(winkel), sin(winkel)) * schritt).r;
    frei += 1.0 - smoothstep(2.0, 5.0, abstand - KI_NAH * KI_FERN / (KI_FERN - d * (KI_FERN - KI_NAH)));
  }
  return frei / 32.0;
}

#ifdef HAUT
/** Dicht unter dem Bart gilt das Bild auch, wenn das Modell Haare davor hat: Es zeigt dort diese Haare oder die Haut dazwischen. */
float kiUnterBart(sampler2D tiefe, vec2 ort, float abstand) {
  if (haarPruefen <= 0.0) return 0.0;
  float vorn = KI_NAH * KI_FERN / (KI_FERN - texture2D(tiefe, ort).r * (KI_FERN - KI_NAH));
  return haarPruefen * (1.0 - vHals.x) * (1.0 - smoothstep(12.0, 18.0, abstand - vorn));
}
#endif

float kiFrei(sampler2D tiefe, vec2 ort, float abstand) {
  return smoothstep(0.35, 0.95, kiOffen(tiefe, ort, abstand, 2.0));
}

/**
 * Haare des Bilds liegen auch etwas neben den Strähnen des Modells. Auf der Haut dahinter blieben sie als Kratzer, und an
 * der Schläfe würde der Haaransatz zu einem Fleck gedehnt. gedehnt sagt, wie schräg das Bild dort aufliegt.
 */
float kiOhneHaare(sampler2D portraet, sampler2D tiefe, vec2 ort, float abstand, vec3 modell, float gedehnt) {
  float nah = 1.0 - smoothstep(0.85, 1.0, min(kiOffen(tiefe, ort, abstand, 5.0), kiOffen(tiefe, ort, abstand, 14.0)));
  nah = max(nah, gedehnt);
  if (nah <= 0.0) return 1.0;
  // Die Nachbarn zählen mit, sonst bliebe der halb durchsichtige Rand der Haare als feine Linie stehen.
  float grenze = mix(0.05, 0.12, smoothstep(0.2, 0.5, modell.r)); // auf dunkler Haut heben sich dunkle Haare weniger ab
  vec3 anders = vec3(0.0);
  vec2 schritt = 3.0 / vec2(textureSize(tiefe, 0));
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
    vec3 ki = texture2D(portraet, ort + vec2(x, y) * schritt).rgb;
    anders = max(anders, abs(ki - modell));
  }
  return 1.0 - nah * smoothstep(grenze, 1.8 * grenze, max(anders.r, max(anders.g, anders.b)));
}

/** Einzelne Haarspitzen vor dem Hals gehören nicht auf die Haut. Schmale dunkle Striche bekommen deshalb die Farbe daneben. */
vec3 kiOhneStriche(sampler2D portraet, vec2 ort, vec2 weite, vec3 ki) {
  vec4 daneben = vec4(0.0);
  for (int i = 0; i < 24; i++) {
    float winkel = 2.4 * float(i);
    vec3 dort = texture2D(portraet, ort + sqrt((float(i) + 0.5) / 24.0) * vec2(cos(winkel), sin(winkel)) * weite).rgb;
    daneben += vec4(dort, 1.0) * pow(max(dort.r - dort.b, 0.0) + 0.002, 4.0); // Haut ist wärmer als dunkles Haar und der Pullover
  }
  vec3 haut = daneben.rgb / daneben.a;
  return mix(ki, haut, smoothstep(min(0.03, 0.08 * haut.g), min(0.07, 0.2 * haut.g), haut.g - ki.g));
}

/**
 * Verhältnis der Farben von KI-Porträt und 3D-Modell an dieser Stelle, leicht verwischt. Darin stecken auch die Schatten
 * des Porträts, so bleiben sie dort erhalten, wo das 3D-Modell übernimmt. Felder: Haut, Haare, Stoff, Hals.
 * Im Alphakanal steht, wie dicht das Feld dort bedeckt ist.
 */
vec3 kiTon(sampler2D ton, vec2 ort, float feld) {
  return texture2D(ton, vec2(ort.x, (clamp(ort.y, 0.01, 0.99) + feld) / 4.0)).rgb;
}

/** Neue Farben von Haut, Haaren, Augen oder Schminke gleich auf das Porträt übertragen, bis ein neues kommt. */
vec3 kiUmfaerben(vec3 ki, vec3 vorher, vec3 farbe, vec3 modell, vec3 t) {
  vec3 heller = ki + (farbe - vorher) * min(modell / (farbe + 0.05), 1.2) * t;
  vec3 dunkler = ki * farbe / max(vorher, 0.01);
  return mix(dunkler, heller, step(vorher, farbe));
}

#ifdef HAUT
/**
 * Farbe der Haut in der Umgebung. Sie ist heller und wärmer als Haare, Stoff und Hintergrund. Im Alphakanal steht, wie viel
 * davon dort zu sehen ist.
 */
vec4 kiHautUmher(sampler2D portraet, vec2 ort, vec2 weite) {
  vec4 summe = vec4(0.0);
  float da = 0.0;
  for (int i = 0; i < 48; i++) {
    float winkel = 2.4 * float(i);
    vec4 dort = texture2D(portraet, ort + sqrt((float(i) + 0.5) / 48.0) * vec2(cos(winkel), sin(winkel)) * weite, 3.0);
    float g = dort.a * pow(max(dort.r - dort.b, 0.0) * dort.g, 2.0);
    summe += vec4(dort.rgb, 1.0) * g;
    da += g;
  }
  return vec4(summe.rgb / max(summe.a, 1e-6), smoothstep(2e-5, 2e-4, da / 48.0));
}
#endif

/** Das eigene Porträt der Seite über dem, was das von vorn dort zeigt. */
vec3 kiVonDerSeite(sampler2D portraet, sampler2D tiefe, vec4 p, float zugewandt, float anteil, vec3 bisher, vec3 modell, vec3 farbe) {
  #ifdef STOFF
    return bisher;
  #endif
  if (anteil <= 0.0) return bisher;
  vec2 ort = p.xy / p.w * 0.5 + 0.5;
  vec4 ki = texture2D(portraet, ort);
  float w = anteil * smoothstep(0.5, 0.95, ki.a);
  #ifndef BART // hinter einem Barthaar kommt nur das nächste, da ist die Farbe davor genauso gut
    w *= kiFrei(tiefe, ort, p.w);
  #endif
  #ifdef HAAR
    kiKahl = max(kiKahl, w * smoothstep(AB_ZUGEWANDT, AB_ZUGEWANDT + 0.2, zugewandt) * kiKeinHaar(portraet, ort, modell, modell));
  #endif
  #ifdef HAUT
    float umher = kiUmher(tiefe, ort, p.w, 40.0);
    w *= kiOhneHaare(portraet, tiefe, ort, p.w, modell, 0.0);
    ki.rgb = mix(ki.rgb, kiOhneStriche(portraet, ort, 20.0 / vec2(textureSize(tiefe, 0)), ki.rgb), vHals.x);
    // Wo im Bild das Haar davor hängt, läuft es weich aus. Sonst stünde dessen Umriss als Naht vor dem Ohr.
    w *= smoothstep(0.5, 1.0, umher);
    // Vom Hals zeigt es hinter langen Haaren oft nur ein kleines Stück, dessen Rand als gezackter Streifen auffiele.
    w = max(w, anteil * smoothstep(0.5, 0.95, ki.a) * kiUnterBart(tiefe, ort, p.w));
    if (vHals.x > 0.0) w *= mix(1.0, smoothstep(0.75, 1.0, kiUmher(tiefe, ort, p.w, 100.0)), vHals.x);
  #elif defined(HAAR) && !defined(BART)
    // Umgekehrt trifft manche Strähne im Bild auf Haut oder Stoff.
    vec3 zuHell = ki.rgb - modell;
    float dicht = mix(0.05, 0.14, smoothstep(0.08, 0.4, modell.r)); // helles Haar glänzt stärker
    w *= 1.0 - AB_ANSATZ * smoothstep(dicht, dicht + 0.08, min(zuHell.r, min(zuHell.g, zuHell.b)));
  #endif
  w *= smoothstep(0.1, 0.5, zugewandt);
  #ifdef HAUT
    w = mix(w, anteil * ki.a * kiFrei(tiefe, ort, p.w), imMund);
    // Das gilt nur zwischen Augen und Ohr, Lidfalten, Nasenlöcher und Ohrmuscheln sind zu Recht dunkel.
    float daneben = abs(vKi0.x / vKi0.w * 0.5);
    // Wo keines der Bilder die Haut zeigt, etwa an der Schläfe hinter einer Strähne, wäre das 3D-Modell ein grauer, glatter Fleck.
    float fehlt = anteil * (1.0 - max(w, kiBelegt)) * smoothstep(0.1, 0.5, zugewandt) * (1.0 - vHals.x) * (1.0 - imMund)
      * (1.0 - smoothstep(0.0, 0.3, texture2D(tHaarform, vUv).a))
      * smoothstep(0.2, 0.25, daneben) * (1.0 - smoothstep(0.27, 0.3, daneben));
    if (fehlt > 0.0) {
      vec4 haut = kiHautUmher(portraet, ort, 110.0 / vec2(textureSize(tiefe, 0)));
      bisher = mix(bisher, haut.rgb, fehlt * haut.a);
    }
  #endif
  kiBelegt = max(kiBelegt, w);
  return mix(bisher, kiUmfaerben(ki.rgb, texture2D(tKiFarbe[0], vUv).rgb, farbe, modell, vec3(1.0)), w);
}

/** Liegt hier im flachen Bild davor nur Hintergrund? Dann darf auch das 3D-Modell dahinter nicht hervorschauen. */
float kiLoch(sampler2D portraet, vec4 p, float anteil) {
  if (anteil <= 0.0) return 0.0;
  vec2 ort = p.xy / p.w * 0.5 + 0.5;
  if (min(ort.x, 1.0 - ort.x) < 0.05 || ort.y < 0.08 || ort.y > 0.94) return 0.0; // dort blendet das Bild ohnehin aus
  return anteil * (1.0 - texture2D(portraet, ort).a);
}

/** Das 3D-Modell mit einem KI-Porträt darauf. Im Alphakanal steht, wie viel davon aus dem Porträt kommt. */
vec4 kiSchicht(sampler2D portraet, sampler2D tiefe, sampler2D ton, sampler2D alteFarbe, vec4 p, float zugewandt, float geloest, vec3 modell, vec3 farbe) {
  vec2 ort = p.xy / p.w * 0.5 + 0.5;
  vec4 ki = texture2D(portraet, ort);
  float w = smoothstep(0.5, 1.0, ki.a);
  #ifdef WIMPERN
    return vec4(modell, w);
  #elif defined(STOFF)
    return vec4(modell, 1.0); // auch im KI-Bild ist der Pullover der des 3D-Modells, siehe zieheAn in szene.ts
  #else
    // Von vorn gilt das ganze Bild. Gedreht zählen nur Stellen, die es frontal zeigt: Seitlich ist es gedehnt, und am Hals
    // liegt darin der Schatten des Kinns.
    float haar = 0.0;
    #ifdef HAUT
      haar = smoothstep(0.0, 0.3, texture2D(tHaarform, vUv).a);
      // Was das Kinn verdeckt hat, bekommt den Schatten vom sichtbaren Hals daneben, nicht die Helligkeit des Kinns.
      vec3 t = mix(mix(kiTon(ton, ort, 0.0), kiTon(ton, ort, 3.0), vHals.y), kiTon(ton, ort, 1.0), haar);
    #elif defined(HAAR)
      haar = 1.0;
      // Haare sind im Porträt im Mittel nie heller als im Modell. Mehr kommt an den Spitzen vom Hintergrund.
      vec3 t = min(kiTon(ton, ort, 1.0), 1.2);
    #else
      vec3 t = vec3(1.0);
    #endif
    // Bei Haaren fällt die Dehnung kaum auf, dort darf mehr aus dem Bild bleiben.
    float frontal = smoothstep(mix(0.42, 0.2, haar), mix(0.88, 0.6, haar), zugewandt);
    // Verdecktes muss sofort weg, sonst liegt der Kiefer doppelt auf dem Hals. Der Rest darf sich Zeit lassen.
    float sichtbar = kiFrei(tiefe, ort, p.w) * smoothstep(0.05, 0.3, zugewandt);
    #ifdef HAUT
      sichtbar *= kiOhneHaare(portraet, tiefe, ort, p.w, modell, (1.0 - haar) * (1.0 - smoothstep(0.4, 0.7, zugewandt)));
      sichtbar = max(sichtbar, kiUnterBart(tiefe, ort, p.w) * smoothstep(0.05, 0.3, zugewandt));
    #endif
    #ifdef BART
      sichtbar = frontal = 1.0;
    #endif
    w *= mix(1.0, sichtbar, max(geloest, smoothstep(0.7, 3.0, kiSchraeg)));
    w *= 1.0 - vHals.x * smoothstep(1.0, 9.0, kiSchraeg);
    w *= mix(1.0, frontal, smoothstep(2.0, 16.0, kiSchraeg));
    #ifdef HAUT
      w = mix(w, ki.a * mix(1.0, kiFrei(tiefe, ort, p.w), smoothstep(0.7, 3.0, kiSchraeg)), imMund);
    #endif
    vec3 vorher = texture2D(alteFarbe, vUv).rgb;
    #ifdef HAAR
      // Zwischen losen Haaren zeigt das Porträt Hintergrund oder Stoff. Was viel heller oder kühler ist als erwartet, ist
      // kein Haar. Am Rand und an den Spitzen, wo die Haare nicht dicht liegen, gilt das strenger.
      // Die Nachbarn zählen mit, sonst bliebe um jede Lücke ein heller Ring stehen.
      vec2 nah = 2.0 / 512.0 * vec2(1.0, 0.8);
      vec3 hell = ki.rgb;
      for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) hell = max(hell, texture2D(portraet, ort + vec2(x, y) * nah).rgb);
      vec3 erwartet = min(modell * vorher / max(farbe, 0.02) * t, 1.0);
      #ifdef BART
        float gilt = smoothstep(AB_ZUGEWANDT, AB_ZUGEWANDT + 0.2, zugewandt);
      #else
        float gilt = 1.0;
      #endif
      kiKahl = max(kiKahl, gilt * smoothstep(0.5, 1.0, ki.a) * sichtbar * (1.0 - geloest) * kiKeinHaar(portraet, ort, erwartet, modell));
      vec3 zuHell = hell - erwartet;
      float lose = 1.0 - smoothstep(0.6, 0.95, texture2D(ton, vec2(ort.x, (clamp(ort.y, 0.01, 0.99) + 1.0) / 4.0)).a);
      float dicht = mix(0.07, 0.16, smoothstep(0.08, 0.3, erwartet.r)); // helles Haar glänzt stärker
      // Haut ist warm, Hintergrund und Stoff sind es nicht. Die fallen auch bei Stoppeln weg, sonst säumen sie den Umriss.
      float pruefen = max(haarPruefen, 1.0 - smoothstep(0.1, 0.25, (hell.r - hell.b) / max(hell.r, 0.02))) * AB_ANSATZ;
      w *= 1.0 - pruefen * smoothstep(mix(dicht, 0.03, lose), mix(dicht + 0.1, 0.1, lose), min(zuHell.r, min(zuHell.g, zuHell.b)));
      w *= 1.0 - pruefen * lose * smoothstep(0.04, 0.1, zuHell.b - zuHell.r);
    #endif
    ki.rgb = kiUmfaerben(ki.rgb, vorher, farbe, modell, t);
    vec3 ersatz = min(modell * t, 1.0);
    #ifdef HAUT
      // Die gemalten Halsfalten des Modells sähen neben dem Bild wie Schmutz aus.
      vec3 glatt = texture2D(tFarbe, vUv, 5.0).rgb / max(texture2D(tFarbe, vUv).rgb, 0.05);
      ersatz = min(ersatz * mix(vec3(1.0), clamp(glatt, 1.0, 2.5), vHals.x), 1.0);
      // Auf der Schattenseite ist das Modell an der Schläfe fast schwarz, im Porträt nie. Dort, neben
      // den Augen, hilft die Haut weiter innen.
      // Ein Mittel aus vielen Stellen, einzelne Poren und Falten würden zu Streifen. Haut ist hell und warm, Augen
      // und Brauen zählen deshalb kaum mit.
      vec4 innen = vec4(0.0);
      for (int x = 0; x < 4; x++) for (int y = -3; y <= 3; y++) {
        vec3 dort = texture2D(portraet, vec2(mix(ort.x, 0.5, 0.16 + 0.04 * float(x)), ort.y + 0.017 * float(y))).rgb;
        float warm = max(dort.r - dort.b, 0.0);
        innen += vec4(dort, 1.0) * (warm * warm + 1e-5);
      }
      vec3 haut = innen.rgb / innen.a;
      float daneben = abs(ort.x - 0.5);
      // Vor dem Ohr ist die Haut des Modells grau. Das Bildmodell hielte das in der Vorlage der Seite für einen Schatten.
      vec3 umher = kiHautUmher(portraet, vec2(mix(ort.x, 0.5, 0.2), ort.y), vec2(0.09, 0.08)).rgb;
      float hell = clamp(dot(ersatz, vec3(0.33)) / max(dot(umher, vec3(0.33)), 0.02), 0.78, 1.0);
      ersatz = mix(ersatz, umher * hell, 0.85 * (1.0 - haar) * (1.0 - vHals.x)
        * smoothstep(0.19, 0.24, daneben) * (1.0 - smoothstep(0.27, 0.3, daneben)));
      ersatz = max(ersatz, 0.72 * haut * (1.0 - haar) * (1.0 - vHals.x) * smoothstep(0.23, 0.28, daneben));
    #endif
    #ifdef HAUT
      ersatz = mix(ersatz, modell, imMund);
    #endif
    return vec4(mix(ersatz, ki.rgb, w), w);
  #endif
}

const float HAUPT = 0.81;
const float PUNKT = 0.16;
const float UMGEBUNG = 0.0711;

#ifdef RELIEF
uniform sampler2D tRelief;
vec3 relief(vec3 n) {
  vec2 dx = dFdx(vUv), dy = dFdy(vUv);
  float h = texture2D(tRelief, vUv).x;
  vec2 dh = RELIEF * vec2(texture2D(tRelief, vUv + dx).x - h, texture2D(tRelief, vUv + dy).x - h);
  vec3 sx = dFdx(-vBlick), sy = dFdy(-vBlick);
  vec3 r1 = cross(sy, n), r2 = cross(n, sx);
  float det = dot(sx, r1);
  return normalize(abs(det) * n - sign(det) * (dh.x * r1 + dh.y * r2));
}
#endif

#ifdef STOFF
uniform sampler2D tRelief;
/**
 * Maschen, Nähte und Falten des Pullovers aus tools/pullover.py: Rot und Grün sagen, wie steil es nach rechts und oben in der
 * Textur geht. So bleibt das Relief auch verkleinert richtig. "offen" sagt, wie viel Licht die Stelle erreicht.
 */
vec3 stoffrelief(vec3 n, out float offen) {
  vec3 wert = texture2D(tRelief, vUv).rgb;
  offen = 1.1 * wert.b;
  vec2 steil = STEIGUNG * (2.0 * wert.rg - 1.0);
  vec3 px = dFdx(-vBlick), py = dFdy(-vBlick);
  vec2 dx = dFdx(vUv), dy = dFdy(vUv);
  float det = dx.x * dy.y - dx.y * dy.x;
  if (abs(det) < 1e-14) return n;
  vec3 rechts = normalize((px * dy.y - py * dx.y) / det), hoch = normalize((py * dx.x - px * dy.x) / det);
  vec3 r1 = cross(hoch, n), r2 = cross(n, rechts);
  float spat = dot(rechts, r1);
  if (abs(spat) < 0.05) return n;
  return normalize(n - (steil.x * r1 + steil.y * r2) / spat);
}
#endif

#ifdef HAUT
varying vec3 vMund;
uniform float mundOffen;
uniform float kiMund; // so weit war er im KI-Bild offen
uniform float ekel;

/** Gerümpfte Nase: schräge Falten an ihrem Rücken und eine von den Flügeln zum Mund. So fein ist das Netz nicht. */
float nasenfalten() {
  float x = abs(vMund.x), y = vMund.y;
  float seite = exp(-pow((x - 0.05) / 0.035, 2.0) - pow((y + 0.01) / 0.05, 2.0));
  float mitte = exp(-pow(x / 0.05, 2.0) - pow((y - 0.045) / 0.025, 2.0));
  float schraeg = pow(0.5 + 0.5 * sin(170.0 * (y - 0.75 * x)), 2.0);
  float quer = pow(0.5 + 0.5 * sin(210.0 * y), 2.0);
  float t = clamp((-0.13 - y) / 0.17, 0.0, 1.0);
  float furche = exp(-pow((x - mix(0.115, 0.185, t * t)) / 0.016, 2.0)) * smoothstep(0.0, 0.2, t) * smoothstep(1.0, 0.6, t);
  return ekel * (0.32 * seite * schraeg + 0.25 * mitte * quer + 0.3 * furche);
}

/** Zähne (2) oder die dunkle Mundhöhle dahinter (1). Weiter hinten und zu den Lippen hin wird es dunkler. */
vec3 mundhoehle(vec3 n, vec3 v, float tiefe) {
  const vec3 DUNKEL = vec3(0.03, 0.008, 0.006);
  vec3 zahn = mix(vec3(0.6, 0.53, 0.44) * (0.45 + 0.55 * max(dot(n, v), 0.0)), DUNKEL, smoothstep(0.004, 0.0115, vMund.x * vMund.x));
  return mix(DUNKEL, zahn, step(1.5, tiefe));
}

const vec3 WEICH = vec3(0.75, 0.375, 0.1875);
const float RAUHEIT = 0.185;
const float FARBE = 0.6275;
const float GLANZ = 0.3765 * 0.75;

float glanz(vec3 n, vec3 l, vec3 v) {
  float nl = dot(n, l);
  if (nl <= 0.0) return 0.0;
  vec3 h = l + v, hn = normalize(h);
  float nh = clamp(dot(n, hn), 0.001, 1.0);
  float c2 = nh * nh, m2 = RAUHEIT * RAUHEIT;
  float beckmann = exp((c2 - 1.0) / (c2 * m2)) / (m2 * c2 * c2);
  float f = pow(1.0 - dot(v, hn), 5.0);
  f += 0.028 * (1.0 - f);
  return nl * beckmann * f / dot(h, h);
}
#endif

void licht(vec3 n, vec3 l, vec3 v, float staerke, inout vec3 matt, inout vec3 spitze) {
  float nl = dot(n, l);
  #ifdef HAUT
    matt += FARBE * staerke * mix(vec3(max(nl, 0.0)), vec3(0.5 * nl + 0.5), WEICH);
    spitze += GLANZ * staerke * glanz(n, l, v);
  #elif defined(STOFF)
    // Loses Garn streut das Licht um die Kante herum, und die feinen Härchen leuchten am Umriss leicht auf.
    matt += staerke * max((nl + 0.15) / 1.15, 0.0);
    spitze += staerke * max(nl + 0.3, 0.0) * pow(1.0 - max(dot(n, v), 0.0), 3.0);
  #else
    float d = max(nl, 0.0);
    vec3 h = normalize(l + v);
    float s = SPIEGELUNG + (1.0 - SPIEGELUNG) * pow(max(1.0 - dot(l, h), 0.0), 5.0);
    matt += staerke * d;
    spitze += s * staerke * d * pow(max(dot(n, h), 0.0), SCHAERFE) * (SCHAERFE + 2.0) / 8.0;
  #endif
}

void main() {
  #ifdef WIMPERN
    if (kiAnteil > 0.5) discard; // das KI-Porträt hat eigene
  #endif
  if (max(kiLoch(tKi[0], vKi0, kiKulisse[0]), max(kiLoch(tKiSeite[0], vKiLinks, kiKulisse[1]), kiLoch(tKiSeite[1], vKiRechts, kiKulisse[2]))) > 0.5) discard;
  vec4 textur = texture2D(tFarbe, vUv);
  vec3 n = normalize(vNormale);
  #ifdef WIMPERN
    n *= gl_FrontFacing ? 1.0 : -1.0;
  #endif
  #ifdef RELIEF
    n = relief(n);
  #endif
  #ifdef STOFF
    float offen;
    n = stoffrelief(n, offen);
  #endif
  vec3 v = normalize(vBlick);

  vec3 matt = vec3(0.0), spitze = vec3(0.0);
  licht(n, normalize((viewMatrix * vec4(hauptlicht, 0.0)).xyz), v, HAUPT, matt, spitze);
  vec3 zumPunkt = (viewMatrix * vec4(punktlicht, 1.0)).xyz + vBlick;
  licht(n, normalize(zumPunkt), v, PUNKT * (1.0 - min(length(zumPunkt) / 1000.0, 1.0)), matt, spitze);

  vec3 farbe = textur.rgb * textur.rgb;
  #ifdef HAAR
    // Glanz quer zur Strähne statt auf einem Punkt (nach Kajiya und Kay).
    vec3 h = normalize(normalize((viewMatrix * vec4(hauptlicht, 0.0)).xyz) + v);
    float th = dot(normalize(vHaar.xyz), h);
    float streif = pow(sqrt(max(1.0 - th * th, 0.0)), 40.0) * max(dot(n, h), 0.0);
    farbe = (farbe * (0.75 * matt + 2.0 * UMGEBUNG) + (0.22 * farbe + 0.012) * streif) * vHaar.w * vHaar.w * 1.35;
  #elif defined(HAUT)
    farbe = farbe * (matt + UMGEBUNG * FARBE) + spitze * textur.r;
    if (ekel > 0.0) farbe *= 1.0 - nasenfalten() * vec3(0.85, 1.0, 1.05);
    imMund = smoothstep(0.2, 0.5, vMund.z) * min(1.0, 8.0 * mundOffen);
    if (imMund > 0.0) farbe = mix(farbe, mundhoehle(n, v, vMund.z), imMund);
  #elif defined(STOFF)
    farbe *= (matt + UMGEBUNG + 0.35 * spitze) * offen;
  #else
    farbe = farbe * (matt + UMGEBUNG) + spitze;
  #endif
  #ifdef ABDUNKELN
    farbe *= ABDUNKELN;
  #endif

  float schatten = 1.0 - 0.07 * (1.0 - getShadowMask());
  vec4 bild = vec4(sqrt(farbe) * schatten, textur.a);
  if (kiAnteil > 0.0) {
    vec3 modell = sqrt(farbe); // ohne den harten Schlagschatten, im KI-Porträt ist keiner
    vec4 ki = kiSchicht(tKi[0], tKiTiefe[0], tKiTon[0], tKiFarbe[0], vKi0, vKiZugewandt.x, kiGeloest[0], modell, textur.rgb);
    if (kiBlende < 1.0) {
      ki = mix(kiSchicht(tKi[1], tKiTiefe[1], tKiTon[1], tKiFarbe[1], vKi1, vKiZugewandt.y, kiGeloest[1], modell, textur.rgb), ki, kiBlende);
    }
    #ifndef WIMPERN
      kiBelegt = ki.a;
      // Die abgewandte Seite zuerst: Sie zeigt manche Stelle am Hals, die in den anderen Bildern das Kinn verdeckt.
      #define LINKS ki.rgb = kiVonDerSeite(tKiSeite[0], tKiSeiteTiefe[0], vKiLinks, vKiZugewandt.z, kiSeite[0], ki.rgb, modell, textur.rgb);
      #define RECHTS ki.rgb = kiVonDerSeite(tKiSeite[1], tKiSeiteTiefe[1], vKiRechts, vKiZugewandt.w, kiSeite[1], ki.rgb, modell, textur.rgb);
      if (kiLinks) { RECHTS LINKS } else { LINKS RECHTS }
      #ifdef BART
        // Auf der Haut darunter liegt der Bart des KI-Bilds. Haare, die keins zeigt, stünden dort nur als harte Borsten.
        if (kiBelegt < 0.5 && max(kiSeite[0], kiSeite[1]) * kiAnteil > 0.5) discard;
      #endif
      #ifdef HAAR
        // Wo die Bilder kein Haar zeigen, stünde die Strähne als harter Strich vor der Haut. Dahinter ist sie schon richtig.
        float gilt = max(kiSeite[0], kiSeite[1]);
        #ifdef BART // auch in der Vorlage für die Seiten, sonst malt das Bildmodell die Borsten über dem Bart von vorn nach
          gilt = max(gilt, haarPruefen * smoothstep(2.0, 16.0, kiSchraeg));
        #endif
        // Auf dem Bildschirm läuft sie weich aus (die Kantenglättung macht aus dem Alphawert Deckung), in Vorlagen hart.
        float kahl = kiKahl * gilt * kiAnteil;
        if (kahl > mix(0.35, 0.6, weich)) discard;
        float deckung = 1.0 - smoothstep(0.15, 0.6, kahl);
        #ifndef BART // zur Spitze hin immer durchsichtiger, sonst endet der Pony gezackt wie ein Kamm
          deckung *= 1.0 - smoothstep(0.8, 1.0, vStelle);
        #endif
        // Die Kantenglättung kennt nur wenige Stufen, ein feines Muster (interleaved gradient noise) verdeckt sie.
        if (deckung < 1.0) deckung += 0.25 * (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5);
        bild.a = mix(1.0, clamp(deckung, 0.0, 1.0), weich * kiAnteil);
      #endif
      #ifdef HAUT // geht der Mund erst nach dem KI-Bild auf, klebten sonst dessen Lippen in der Öffnung
        ki.rgb = mix(ki.rgb, modell, imMund * smoothstep(0.05, 0.3, mundOffen - kiMund));
      #endif
      bild.rgb = mix(bild.rgb, ki.rgb, kiAnteil);
    #endif
  }
  if (kiTreue > 0.0) {
    #ifdef HAUT
      bild = vec4(vec3(kiBelegt * smoothstep(0.7, 0.88, vKiZugewandt.x) * (1.0 - smoothstep(0.0, 0.3, texture2D(tHaarform, vUv).a))), 1.0);
    #elif defined(ABDUNKELN)
      bild = vec4(vec3(kiBelegt), 1.0); // Augen
    #else
      bild = vec4(0.0, 0.0, 0.0, 1.0);
    #endif
  }
  gl_FragColor = bild;
}`;

/**
 * Kulisse: das KI-Bild flach vor dem 3D-Modell, solange die Kamera genau dort steht, wo es aufgenommen wurde. So sind auch
 * einzelne Haare zu sehen, für die es im 3D-Modell keine Form gibt.
 */
export const KULISSE_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const KULISSE_FRAGMENT = /* glsl */ `
uniform sampler2D tKi;
uniform float anteil;
varying vec2 vUv;
void main() {
  vec4 ki = texture2D(tKi, vUv);
  gl_FragColor = vec4(ki.rgb, ki.a * anteil);
}`;

/** Tiefenkarte für das Bildmodell: nah ist weiß, der Hintergrund schwarz. */
export const TIEFE_VERTEX = /* glsl */ `
varying float abstand;
void main() {
  vec4 p = modelViewMatrix * vec4(position, 1.0);
  abstand = -p.z;
  gl_Position = projectionMatrix * p;
}`;

export const TIEFE_FRAGMENT = /* glsl */ `
varying float abstand;
void main() {
  // Ganz hinten liegt langes Haar neben dem Hals. Schwarz hielte das Bildmodell für Hintergrund.
  gl_FragColor = vec4(vec3(clamp((1100.0 - abstand) / 135.0, 0.05, 1.0)), 1.0);
}`;

/** Zum Vergleichen der Farben: rot ist Haar, grün Haut im Gesicht oder am Hals (`nurHals`), blau Stoff. */
export const MASKE_VERTEX = /* glsl */ `
#ifndef HAAR
attribute vec2 hals;
#endif
varying vec2 vUv;
varying vec3 vNormale;
varying float vHals;
void main() {
  vUv = uv;
  vNormale = normalMatrix * normal;
  #ifdef HAAR
    vHals = 0.0;
  #else
    vHals = hals.x;
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const MASKE_FRAGMENT = /* glsl */ `
uniform sampler2D tHaarform;
uniform bool nurHals;
varying vec2 vUv;
varying vec3 vNormale;
varying float vHals;
void main() {
  #ifdef HAUT
    float haar = texture2D(tHaarform, vUv).a;
    float haut = (1.0 - haar) * smoothstep(0.1, 0.35, normalize(vNormale).z);
    gl_FragColor = nurHals ? vec4(0.0, haut * vHals, 0.0, 1.0) : vec4(haar, haut * (1.0 - vHals), 0.0, 1.0);
  #elif defined(HAAR)
    gl_FragColor = nurHals ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(1.0, 0.0, 0.0, 1.0);
  #elif defined(STOFF)
    gl_FragColor = vec4(0.0, 0.0, 1.0, 1.0);
  #else
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
  #endif
}`;
