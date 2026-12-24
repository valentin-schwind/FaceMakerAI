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

#ifdef HAUT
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
  #else
    float d = max(nl, 0.0);
    vec3 h = normalize(l + v);
    float s = SPIEGELUNG + (1.0 - SPIEGELUNG) * pow(max(1.0 - dot(l, h), 0.0), 5.0);
    matt += staerke * d;
    spitze += s * staerke * d * pow(max(dot(n, h), 0.0), SCHAERFE) * (SCHAERFE + 2.0) / 8.0;
  #endif
}

void main() {
  vec4 textur = texture2D(tFarbe, vUv);
  vec3 n = normalize(vNormale);
  #ifdef DOUBLE_SIDED
    n *= gl_FrontFacing ? 1.0 : -1.0;
  #endif
  #ifdef RELIEF
    n = relief(n);
  #endif
  vec3 v = normalize(vBlick);

  vec3 matt = vec3(0.0), spitze = vec3(0.0);
  licht(n, normalize((viewMatrix * vec4(hauptlicht, 0.0)).xyz), v, HAUPT, matt, spitze);
  vec3 zumPunkt = (viewMatrix * vec4(punktlicht, 1.0)).xyz + vBlick;
  licht(n, normalize(zumPunkt), v, PUNKT * (1.0 - min(length(zumPunkt) / 1000.0, 1.0)), matt, spitze);

  vec3 farbe = textur.rgb * textur.rgb;
  #ifdef HAUT
    farbe = farbe * (matt + UMGEBUNG * FARBE) + spitze * textur.r;
  #elif defined(METALL)
    farbe *= matt + UMGEBUNG + spitze;
  #else
    farbe = farbe * (matt + UMGEBUNG) + spitze;
  #endif
  #ifdef ABDUNKELN
    farbe *= ABDUNKELN;
  #endif

  float schatten = 1.0 - 0.07 * (1.0 - getShadowMask());
  gl_FragColor = vec4(sqrt(farbe) * schatten, textur.a);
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
  gl_FragColor = vec4(vec3(clamp((1100.0 - abstand) / 135.0, 0.0, 1.0)), 1.0);
}`;
