/**
 * How far a quake is felt, and the colours and animation names that follow from it. Pure functions, no device calls.
 *
 * The reach comes from the intensity prediction equation of Allen, Wald and Worden (2012) for shallow quakes in active
 * crust, hypocentral distance form (coefficients as in OpenQuake's AllenEtAl2012Rhypo). The reach ends at a shaking
 * intensity on the Modified Mercalli scale that was picked against USGS "Did You Feel It?" reports: 2.5 up to M5,
 * rising to III from M6 (see docs/PROJECT.md for the comparison). It is a rough average: single quakes are felt half
 * or several times as far, soft ground carries shaking further, and deep subduction quakes often more than this says.
 */

/** The intensity where the reach of a quake of this magnitude ends. */
export function feltAt(mag: number): number {
  return Math.max(2.5, Math.min(3, 2.5 + (mag - 5) / 2));
}

/** Predicted intensity at `r` km from the quake's focus (the point underground). */
export function intensity(mag: number, r: number): number {
  const rm = -0.209 + 2.042 * Math.exp(mag - 5);
  let mmi = 2.085 + 1.428 * mag - 1.402 * Math.log(Math.sqrt(r * r + rm * rm));
  if (r > 50) mmi += 0.078 * Math.log(r / 50);
  return mmi;
}

/** Distance in km along the ground from the epicentre to where the shaking drops below feltAt; 0 when it never gets there. */
export function reachKm(mag: number, depthKm: number): number {
  const depth = Math.max(1, depthKm);
  const edge = feltAt(mag);
  if (intensity(mag, depth) < edge) return 0;
  let lo = depth;
  let hi = 9000;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (intensity(mag, mid) >= edge) lo = mid;
    else hi = mid;
  }
  return Math.sqrt(Math.max(0, lo * lo - depth * depth));
}

/** The reach for reading: nearest 10 km up to 500, nearest 50 beyond. */
export function reachLabel(km: number): string {
  if (km < 10) return "FAINT";
  const step = km < 500 ? 10 : 50;
  return `${Math.round(km / step) * step} KM`;
}

// ---------- Colour by magnitude (DESIGN.md's theme ramps) ----------

export interface Ramp {
  /** Letter used in animation section names. */
  readonly key: "a" | "m" | "r";
  readonly lo: string;
  readonly mid: string;
  readonly hot: string;
  readonly bloom: string;
  readonly num: string;
}

export const AMBER: Ramp = { key: "a", lo: "#100800", mid: "#7A5200", hot: "#FFC23A", bloom: "#5A3C00", num: "#FFE2A0" };
export const MANDARINE: Ramp = { key: "m", lo: "#120600", mid: "#8A3800", hot: "#FF8A2A", bloom: "#5A2400", num: "#FFD2B0" };
export const RED: Ramp = { key: "r", lo: "#120404", mid: "#8C2226", hot: "#E5484D", bloom: "#5A161A", num: "#FFC4C6" };

export function rampFor(mag: number): Ramp {
  return mag >= 6 ? RED : mag >= 5 ? MANDARINE : AMBER;
}

// ---------- Close-up view ----------

/** The close-up's scale: one LED is this many km, the same for every quake, so a bigger quake looks bigger. */
export const KM_PER_PX = 25;
/** The epicentre's LED in the close-up. */
export const EPI_X = 38;
export const EPI_Y = 8;

/** Wave radii (LEDs) baked into waves.anim, per colour. Keep in step with tools/build-anims.mjs (a test checks it). */
const WAVE_PX: Record<Ramp["key"], readonly number[]> = {
  a: [1, 2, 3, 4, 6],
  m: [1, 2, 3, 4, 6, 8, 11, 14],
  r: [1, 2, 3, 4, 6, 8, 11, 14, 18, 23, 29, 36, 48, 64],
};

/** Ripple radii (km) baked into pulse.anim for the world map; 0 is a glow that stays on its LED. */
const PULSE_KM: readonly number[] = [0, 400, 800, 1500, 2500];

function nearest(list: readonly number[], value: number): number {
  let best = list[0];
  for (const v of list) if (Math.abs(v - value) < Math.abs(best - value)) best = v;
  return best;
}

/** The section of waves.anim for a quake. */
export function waveSection(mag: number, depthKm: number): string {
  const key = rampFor(mag).key;
  return `${key}${nearest(WAVE_PX[key], reachKm(mag, depthKm) / KM_PER_PX)}`;
}

/** The section of pulse.anim for a quake on the world map, where one LED is about 550 km across. */
export function pulseSection(mag: number, depthKm: number): string {
  const km = reachKm(mag, depthKm);
  return `${rampFor(mag).key}${km < 300 ? 0 : nearest(PULSE_KM.slice(1), km)}`;
}
