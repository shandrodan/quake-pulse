/**
 * The front's still backgrounds, each as one 72x16 XPM2 bitmap element: the world with its quakes, the reach ruler and
 * the list bars (the map seen close is camera.ts). One element each, because the firmware holds only about 100 per app. "." is
 * transparent (the LEDs stay off). XPM2 here allows up to 32 colours. Pure: no device calls.
 */
import { worldLand } from "./camera";
import { rampFor, type Ramp } from "./reach";

// The world on the front runs from 75 N (row 0) to 60 S (row 15), and from 180 W (col 0) to 180 E (col 71). Its land
// is the camera's (camera.ts); keep project() in step with it.
const MAP_TOP_LAT = 75;
const MAP_BOTTOM_LAT = -60;

/** Column and row of a place on the world map, or null when it is cropped out (north of 75 N or south of 60 S). */
export function project(lon: number, lat: number): { col: number; row: number } | null {
  if (lat > MAP_TOP_LAT || lat < MAP_BOTTOM_LAT) return null;
  const col = Math.min(71, Math.floor(((lon + 180) / 360) * 72));
  const row = Math.min(15, Math.floor(((MAP_TOP_LAT - lat) / (MAP_TOP_LAT - MAP_BOTTOM_LAT)) * 16));
  return { col, row };
}

const CODES = "abcdefghijklmnopqrstuvwxyzABCDEF";

/** A 72x16 grid of colours ("" is off) as an XPM2 image. */
function xpm(grid: readonly string[]): string {
  const colours: string[] = [];
  const rows: string[] = [];
  for (let y = 0; y < 16; y++) {
    let row = "";
    for (let x = 0; x < 72; x++) {
      const c = grid[y * 72 + x];
      if (!c) {
        row += ".";
        continue;
      }
      let i = colours.indexOf(c);
      if (i < 0) i = colours.push(c) - 1;
      row += CODES[Math.min(i, CODES.length - 2)];
    }
    rows.push(row);
  }
  const used = colours.slice(0, CODES.length - 1).map((c, i) => `${CODES[i]} c ${c}`);
  return ["! XPM2", `72 16 ${used.length + 1} 1`, ". c none", ...used, ...rows].join("\n");
}

function blank(): string[] {
  const grid: string[] = [];
  for (let i = 0; i < 72 * 16; i++) grid.push("");
  return grid;
}

/** A colour scaled towards black, as "#RRGGBB". */
function dim(hex: string, factor: number): string {
  let out = "#";
  for (let i = 1; i < 7; i += 2) {
    const v = Math.round(parseInt(hex.slice(i, i + 2), 16) * factor);
    out += (v < 16 ? "0" : "") + v.toString(16).toUpperCase();
  }
  return out;
}

/** Between two colours, `t` from 0 to 1. */
function blend(a: string, b: string, t: number): string {
  let out = "#";
  for (let i = 1; i < 7; i += 2) {
    const from = parseInt(a.slice(i, i + 2), 16);
    const v = Math.round(from + (parseInt(b.slice(i, i + 2), 16) - from) * t);
    out += (v < 16 ? "0" : "") + v.toString(16).toUpperCase();
  }
  return out;
}

export interface Dot {
  readonly mag: number;
  readonly lon: number;
  readonly lat: number;
  readonly age: number;
}

/** The world and its quakes. A dot fades with age; a large one lights the LEDs around it, falling off. */
export function worldXpm(dots: readonly Dot[]): string {
  const grid = blank();
  const land = worldLand();
  for (let i = 0; i < 72 * 16; i++) grid[i] = land[i];
  const put = (x: number, y: number, c: string) => {
    if (x >= 0 && x < 72 && y >= 0 && y < 16) grid[y * 72 + x] = c;
  };
  // Oldest first, so the newest lies on top.
  for (let i = dots.length - 1; i >= 0; i--) {
    const q = dots[i];
    const p = project(q.lon, q.lat);
    if (!p) continue;
    const ramp = rampFor(q.mag);
    const recent = q.age < 6 * 3600_000;
    if (recent && q.mag >= 5) {
      const near = q.mag >= 6 ? ramp.mid : ramp.bloom;
      put(p.col - 1, p.row, near);
      put(p.col + 1, p.row, near);
      put(p.col, p.row - 1, near);
      put(p.col, p.row + 1, near);
      if (q.mag >= 6) for (const dx of [-1, 1]) for (const dy of [-1, 1]) put(p.col + dx, p.row + dy, ramp.bloom);
    }
    put(p.col, p.row, dim(ramp.hot, q.age < 3600_000 ? 1 : recent ? 0.7 : 0.45));
  }
  return xpm(grid);
}

/**
 * The reach as a ruler of light along the bottom, clear of the text: it grows to the right with the felt distance,
 * full at 2000 km, with a 3 px hot edge and a 6 px bloom into black, and fades upwards over two rows.
 */
export function reachRulerXpm(km: number, ramp: Ramp): string {
  const width = Math.max(4, Math.round(Math.min(1, km / 2000) * 72));
  const body = width - 3;
  const grid = blank();
  for (let x = 0; x < 72; x++) {
    let c = "";
    if (x < body) c = blend(ramp.bloom, ramp.mid, Math.floor((x / Math.max(1, body - 1)) * 6) / 6);
    else if (x < width) c = ramp.hot;
    else if (x < width + 6) c = dim(ramp.bloom, Math.pow(1 - (x - width) / 6, 2));
    if (!c) continue;
    grid[15 * 72 + x] = c;
    grid[14 * 72 + x] = dim(c, 0.4);
    grid[13 * 72 + x] = dim(c, 0.18);
  }
  return xpm(grid);
}

/** The last ten quakes as bars, newest on the right: height by magnitude, bright at the top and fading down. */
export function barsXpm(mags: readonly number[], selected: number): string {
  const grid = blank();
  mags.forEach((mag, idx) => {
    const left = 1 + (mags.length - 1 - idx) * 7;
    // Rows 0-3 stay free for the light under the wheel.
    const h = Math.min(12, Math.max(2, Math.round((mag - 4.2) * 6)));
    const ramp = rampFor(mag);
    for (let r = 0; r < h; r++) {
      const fall = r / h;
      const c =
        idx === selected
          ? r === 0 ? ramp.num : fall < 0.3 ? ramp.hot : fall < 0.65 ? ramp.mid : ramp.bloom
          : r === 0 ? ramp.mid : fall < 0.5 ? ramp.bloom : ramp.lo;
      for (let x = left; x < left + 4; x++) grid[(16 - h + r) * 72 + x] = c;
    }
  });
  return xpm(grid);
}
