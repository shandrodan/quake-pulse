/**
 * The camera: one 72x16 picture of the map at any point of the flight from the world (e = 0) to the close-up around a
 * quake (e = 1). Pure: no device calls.
 *
 * Each LED is lit by how much of its patch of the Earth is land, so a coast glides from one LED to the next instead of
 * jumping. The scale changes by the same ratio for the same step of e, so the zoom reads as one steady dive.
 *
 * Written for the bar's slow JavaScript, about 20 us for the simplest step: a stretch of land is painted with one native
 * fill, only the stretches on screen are visited, and the far views use a coarser map.
 */
import { LAND_COARSE, LAND_FINE } from "./land";
import { EPI_X, EPI_Y, KM_PER_PX, rampFor, type Ramp } from "./reach";

/** The world view's degrees per LED: 360 across 72, and 75 N to 60 S over 16. */
const WORLD_SX = 5;
const WORLD_SY = 135 / 16;
const KM_PER_DEG = 111.2;

/** Land is shades of one blue; these are its parts, as shares of the brightest (the coast of the close-up). */
const SHORE_RGB = [37, 73, 95];
const SHADES = 16;
const WORLD_LEVEL = 0.4;
const INLAND_LEVEL = 0.24;
/** How much of the coast's extra light an LED gets, by the eighths of it that are land: most when half is. */
const EDGE: readonly number[] = [0, 0.35, 0.6, 0.8, 1, 0.9, 0.7, 0.4, 0];

/** One letter per palette entry. */
const CODES = "abcdefghijklmnopqrstuvwxyzABCDE";

/** Another quake of the day, drawn faintly while the camera is still far out. */
export interface Spot {
  readonly lon: number;
  readonly lat: number;
  readonly mag: number;
}

/** Column `i` of a land row's list: two characters, base 39 from "#". */
function column(row: string, i: number): number {
  return (row.charCodeAt(i) - 35) * 39 + row.charCodeAt(i + 1) - 35;
}

/**
 * Adds one grid row's land to a line of 72 LEDs, in quarters of an LED. The grid's column c starts at `start + c * width`
 * LEDs from the left edge of the screen.
 */
function paint(line: Uint8Array, row: string, start: number, width: number): void {
  // Only what is on screen: columns from `from` to `to`.
  const from = -start / width;
  const to = (72 - start) / width;
  let low = 0;
  let high = row.length >> 2;
  // The first stretch that ends after the left edge.
  while (low < high) {
    const mid = (low + high) >> 1;
    if (column(row, mid * 4 + 2) <= from) low = mid + 1;
    else high = mid;
  }
  for (let i = low * 4; i < row.length; i += 4) {
    const first = column(row, i);
    if (first >= to) return;
    let a = start + first * width;
    let b = start + column(row, i + 2) * width;
    if (a < 0) a = 0;
    if (b > 72) b = 72;
    const x0 = a | 0;
    const x1 = b | 0;
    if (x0 === x1) {
      if (x0 < 72) line[x0] += ((b - a) * 4 + 0.5) | 0;
    } else {
      line[x0] += ((x0 + 1 - a) * 4 + 0.5) | 0;
      if (x1 > x0 + 1) line.fill(4, x0 + 1, x1);
      if (x1 < 72) line[x1] += ((b - x1) * 4 + 0.5) | 0;
    }
  }
}

function hex(r: number, g: number, b: number): string {
  const n = (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);
  return "#" + (0x1000000 + n).toString(16).slice(1).toUpperCase();
}

/** A "#RRGGBB" colour scaled towards black. */
function shade(colour: string, factor: number): string {
  const n = parseInt(colour.slice(1), 16);
  return hex((n >> 16) * factor, ((n >> 8) & 255) * factor, (n & 255) * factor);
}

/** Where the camera is at `e`: degrees per LED, and the LED the quake is on. */
function view(lon: number, lat: number, e: number): { sx: number; sy: number; px: number; py: number } {
  const narrow = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const closeX = KM_PER_PX / (KM_PER_DEG * narrow);
  const closeY = KM_PER_PX / KM_PER_DEG;
  // Degrees per LED.
  const sx = WORLD_SX * Math.pow(closeX / WORLD_SX, e);
  const sy = WORLD_SY * Math.pow(closeY / WORLD_SY, e);
  // Where the quake sits on the screen: from its place on the world to the close-up's centre, a little ahead of the zoom,
  // as a camera aims before it dives.
  const aim = 1 - (1 - e) * (1 - e);
  const fromX = (lon + 180) / WORLD_SX - 0.5;
  const fromY = (75 - lat) / WORLD_SY - 0.5;
  return { sx, sy, px: fromX + (EPI_X - fromX) * aim, py: fromY + (EPI_Y - fromY) * aim };
}

/** The land as 16 rows of palette letters ("." is sea): letter n is shade n + 1. */
function land(lon: number, lat: number, e: number): string[] {
  const { sx, sy, px, py } = view(lon, lat, e);

  // The map's two grids: the coarse one while an LED spans a degree or more.
  const grid = sx >= 1 ? LAND_COARSE : LAND_FINE;
  const cell = 180 / grid.length;
  const turn = 360 / sx;
  const width = cell / sx;
  const west = px + 0.5 + (-180 - lon) / sx;

  // Far out the land is flat; near, the inland dims and the coast lights up. The letter for each coverage, in eighths:
  const fill = WORLD_LEVEL + (INLAND_LEVEL - WORLD_LEVEL) * e;
  const coast = WORLD_LEVEL + (1 - WORLD_LEVEL) * e * e;
  const letter = (value: number): number => {
    const level = Math.round(value * SHADES);
    return level > 0 ? CODES.charCodeAt(level - 1) : 46;
  };
  const byCover: number[] = [];
  for (let c = 0; c <= 8; c++) byCover.push(letter((fill * c) / 8 + (coast - fill) * EDGE[c]));
  const shore = letter(coast);

  // Two lines of sample per LED row, so a coast also glides up and down.
  const upper = new Uint8Array(72);
  const lower = new Uint8Array(72);
  const codes: number[] = [];
  const out: string[] = [];
  for (let y = 0; y < 16; y++) {
    upper.fill(0);
    lower.fill(0);
    const mid = lat - (y - py) * sy;
    for (let k = 0; k < 2; k++) {
      const r = Math.floor((90 - (mid + sy * (0.25 - 0.5 * k))) / cell);
      if (r < 0 || r >= grid.length) continue;
      const row = grid[r];
      const line = k === 0 ? upper : lower;
      // The screen may reach past the date line: the same land one turn to either side.
      for (let start = west - turn; start <= west + turn; start += turn) {
        if (start < 72 && start + turn > 0) paint(line, row, start, width);
      }
    }
    let before = 8;
    let here = upper[0] + lower[0];
    for (let x = 0; x < 72; x++) {
      const next = x < 71 ? upper[x + 1] + lower[x + 1] : 8;
      if (here === 0) codes[x] = 46;
      else if (here >= 8) codes[x] = before < 3 || next < 3 ? shore : byCover[8];
      else codes[x] = byCover[here];
      before = here;
      here = next;
    }
    out.push(String.fromCharCode.apply(null, codes));
  }
  return out;
}

/** The colour of a land shade, 1 to SHADES. */
function landColour(level: number): string {
  const f = level / SHADES;
  return hex(SHORE_RGB[0] * f, SHORE_RGB[1] * f, SHORE_RGB[2] * f);
}

let world: string[] | null = null;

/**
 * The land of the world view as 1152 colours ("" is sea): the camera's own picture at e = 0, so a flight takes off
 * without a single LED shifting. Worked out once.
 */
export function worldLand(): readonly string[] {
  if (world) return world;
  const out: string[] = [];
  for (const row of land(0, 0, 0)) {
    for (let x = 0; x < 72; x++) {
      const level = CODES.indexOf(row.charAt(x)) + 1;
      out.push(level > 0 ? landColour(level) : "");
    }
  }
  return (world = out);
}

/**
 * The picture as XPM2. `others` are the day's other quakes: they stay on their places and fade out on the way down, so
 * the flight starts as the world view it leaves.
 */
export function cameraXpm(lon: number, lat: number, mag: number, e: number, others: readonly Spot[] = []): string {
  const { sx, sy, px, py } = view(lon, lat, e);
  const turn = 360 / sx;
  const lines = land(lon, lat, e);

  // Palette: the land's shades, then whatever the quakes need.
  const colours: string[] = [];
  for (let i = 1; i <= SHADES; i++) colours.push(landColour(i));
  const colour = (c: string): string => {
    let i = colours.indexOf(c);
    if (i < 0) i = colours.length < CODES.length ? colours.push(c) - 1 : colours.length - 1;
    return CODES[i];
  };
  const dots: Record<number, string> = {};
  const put = (x: number, y: number, c: string) => {
    if (x >= 0 && x < 72 && y >= 0 && y < 16) dots[y * 72 + x] = colour(c);
  };

  const ramp: Ramp = rampFor(mag);
  // The others, in three steps of fading, gone by halfway down.
  const faded = e < 0.12 ? 0.7 : e < 0.3 ? 0.45 : e < 0.5 ? 0.22 : 0;
  if (faded > 0) {
    for (const q of others) {
      const c = shade(rampFor(q.mag).hot, faded);
      const x = px + (q.lon - lon) / sx;
      const y = Math.round(py - (q.lat - lat) / sy);
      // Like the land: it may be on screen one turn to either side.
      for (let s = -turn; s <= turn; s += turn) put(Math.round(x + s), y, c);
    }
  }
  // The quake the camera is going to: lit all the way, with a cross around it until the camera has all but landed.
  const qx = Math.round(px);
  const qy = Math.round(py);
  if (e < 0.9) {
    put(qx - 1, qy, ramp.mid);
    put(qx + 1, qy, ramp.mid);
    put(qx, qy - 1, ramp.mid);
    put(qx, qy + 1, ramp.mid);
  }
  put(qx, qy, ramp.num);

  for (const key in dots) {
    const i = Number(key);
    const y = (i / 72) | 0;
    const x = i - y * 72;
    lines[y] = lines[y].slice(0, x) + dots[i] + lines[y].slice(x + 1);
  }

  const palette = colours.map((c, i) => `${CODES[i]} c ${c}`);
  return ["! XPM2", `72 16 ${palette.length + 1} 1`, ". c none", ...palette, ...lines].join("\n");
}
