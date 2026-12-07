import { device } from "@shared/device";
import type { DisplayElement } from "@busy-app/busy-lib";
import manifest from "./appmeta/manifest.json";
import { barsXpm, project, reachRulerXpm, worldXpm } from "./bitmaps";
import { cameraXpm } from "./camera";
import { EPI_X, EPI_Y, pulseSection, rampFor, reachKm, reachLabel, waveSection } from "./reach";

/** The name the app draws under; the device clears elements by this id. */
const APP = manifest.id;

const HOUR_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_hour.geojson";
const DAY_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson";

const HOUR_POLL_MS = 2 * 60_000;
const DAY_POLL_MS = 15 * 60_000;
/** Data older than this shows as offline. */
const STALE_MS = 40 * 60_000;
const DAY_MS = 24 * 3600_000;
/** How often the frame is checked; elements are sent only when they changed. Waves and pulses are .anim files. */
const FRAME_MS = 100;

/** Live view, for one quake: where it is on the world, how far its waves reach, then its name. */
const WORLD_MS = 5000;
const REACH_MS = 6000;
const CARD_MS = 3000;

/**
 * The camera between the world and a close-up. Its picture depends on where the quake is, so it cannot be an .anim: the
 * app draws the frames itself, all built before the flight (one takes the bar a few hundred ms to build, 40 ms to
 * draw). In: ease-in-out, as something on screen that moves. Out: the same frames backwards, fewer, as an exit.
 */
const FRAMES = 18;
const STEP_MS = 50;
const ZOOM_IN_MS = FRAMES * STEP_MS;
/** Frames 1 to FRAMES; the last is the close-up itself. */
const IN_PATH: readonly number[] = Array.from({ length: FRAMES }, (_, i) => i + 1);
const OUT_PATH: readonly number[] = [17, 16, 14, 13, 11, 10, 8, 7, 5, 4, 2, 1];
const ZOOM_OUT_MS = OUT_PATH.length * STEP_MS;
/** The order frames are built in: the close-up first, as the waves need it too. */
const BUILD_ORDER: readonly number[] = [FRAMES, ...IN_PATH.slice(0, -1)];
/** Before a flight the marks close on its target on the world, so the eye is there when the camera sets off. */
const AIM_MS = 500;
/** After the card the close-up returns for a moment, so the way out starts from the map. */
const SETTLE_MS = 400;
/** The marks that close on the epicentre as the camera lands. */
const LOCK_MS = 700;
/** On the world, the quakes of the last three hours pulse (the newest one when there is none). */
const ACTIVE_MS = 3 * 3600_000;
const MAX_ACTIVE = 3;

/** A new quake's alert: the zoom to it, the sweep, the reach, then the place. Times after the zoom. */
const BURST_MS = 1100;
const ALERT_CARD_MS = 6000;
const ALERT_MS = 9000;

/** After this long without a turn, the wheel's quake is shown close up. */
const TURN_MS = 1200;
const SPARK_STEPS = 6;
const SPARK_START = 2;

const MAX_QUAKES = 150;
const MAX_DOTS = 30;
const MAX_BARS = 10;
const BACK_ROWS = 3;
const DRAW_BATCH = 24;
const RETRY_MS = 1000;
/** Near-me alerts need at least this magnitude (the global alert uses the setting). */
const NEAR_MIN_MAG = 4.0;

const WHITE = "#FFFFFFFF";
const GREY = "#888888FF";
const DIVIDER = "#111111FF";
const CLEAR = "#00000000";
const SPARK = "#FFF6D6FF";

const DRAW_URL = "http://localhost/api/display/draw";

/** A draw request to the device's own API: plain fetch, so the status is read as it is. */
const postDraw: PostDraw = async (body) => {
  const res = await fetch(DRAW_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
  return { status: res.status, text: () => res.text() };
};

/**
 * Takes elements off the screen. The bar refuses the whole request when one id is already gone (firmware 1.3.1 clears
 * the screen itself on a short Back), so a refused list is then removed one at a time.
 */
async function removeElements(ids: string[]): Promise<void> {
  const res = await fetch(DRAW_URL, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ application_name: APP, element_ids: ids }),
  });
  const reply = await res.text();
  if (res.ok) return;
  if (ids.length > 1) {
    for (const id of ids) await removeElements([id]);
  } else if (reply.indexOf("non-existent") < 0) {
    console.error(`${APP}: clear of ${ids[0]} refused: ${res.status} ${reply}`);
  }
}

interface Quake {
  readonly id: string;
  readonly mag: number;
  /** Region name, capitals, ASCII; cut at the drawing with fitWords. */
  readonly region: string;
  /** The town USGS measures from and the offset to it ("35 KM NE"), or empty. */
  readonly town: string;
  readonly off: string;
  readonly time: number;
  readonly lon: number;
  readonly lat: number;
  readonly depth: number;
}

interface Settings {
  readonly minAlertMag: number;
  /** Null when location is not a fixed place with coordinates: near-me alerts are then off. */
  readonly near: { readonly lat: number; readonly lon: number } | null;
  readonly nearKm: number;
  /** Fly from the world to a quake; off cuts straight to the close-up. */
  readonly zoom: boolean;
}

/** A new quake that alerts, and the label on its card. */
interface Alert {
  readonly start: number;
  readonly quake: Quake;
  readonly label: string;
}

type Mode = "live" | "select" | "list";
type Element = DisplayElement & { id: string; display?: "back" };
type Status = "loading" | "ok" | "offline";

/** What the front shows now. */
type Scene =
  | { readonly kind: "world"; readonly active: readonly Quake[]; readonly marked: Quake | null; readonly aim: Quake | null }
  /** `into` is how long the flight has been going, ms. */
  | { readonly kind: "zoom"; readonly quake: Quake; readonly dir: "in" | "out"; readonly into: number }
  | { readonly kind: "settle"; readonly quake: Quake }
  | { readonly kind: "reach"; readonly quake: Quake; readonly lock: boolean }
  | { readonly kind: "burst"; readonly quake: Quake }
  | { readonly kind: "card"; readonly quake: Quake; readonly label: string }
  | { readonly kind: "bars"; readonly selected: number }
  | { readonly kind: "empty"; readonly word: string };

// ---------- Settings ----------

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function parseSettings(values: unknown): Settings {
  const v = asRecord(values);
  const mag = Number(v.min_alert_mag);
  const minAlertMag = mag === 5 || mag === 6 || mag === 7 ? mag : 6;
  const loc = asRecord(v.location);
  const near =
    loc.mode === "fixed" && typeof loc.lat === "number" && typeof loc.lon === "number" &&
    Math.abs(loc.lat) <= 90 && Math.abs(loc.lon) <= 180
      ? { lat: loc.lat, lon: loc.lon }
      : null;
  const km = Number(v.near_km);
  const nearKm = Number.isFinite(km) && km >= 50 && km <= 2000 ? km : 300;
  return { minAlertMag, near, nearKm, zoom: v.zoom !== false };
}

// ---------- Draw ----------
// Sends frames with plain fetch and reads the status: busy-lib turns every refusal into "Expected a function", which hides
// the cause. A 409 means a higher-priority owner (a BUSY session, a firmware screen) has the screen: that is normal, so it
// is logged once when it starts and once when drawing works again.

/** The part of a draw response this app reads. */
interface DrawReply {
  readonly status: number;
  text(): Promise<string>;
}

/** Sends one request body to the device's draw endpoint. */
type PostDraw = (body: string) => Promise<DrawReply>;

interface DrawState {
  /** True from a 409 until the next 200. */
  busy: boolean;
  /** Statuses already logged, so each refusal is logged once, not on every frame. */
  reported: string[];
}

/**
 * Sends the batches in order. Returns true when all were accepted. On a refusal it stops: the caller sends the whole
 * frame again on a later attempt, because the screen may now show a part of the old frame.
 */
async function sendFrame(batches: string[], post: PostDraw, state: DrawState, log: (line: string) => void): Promise<boolean> {
  for (const body of batches) {
    let reply: DrawReply;
    try {
      reply = await post(body);
    } catch (err) {
      const line = `draw failed: ${err instanceof Error ? err.message : String(err)}`;
      if (!state.reported.includes(line)) {
        state.reported.push(line);
        log(line);
      }
      return false;
    }
    if (reply.status === 200) {
      if (state.busy) {
        state.busy = false;
        log("screen free again, drawing");
      }
      continue;
    }
    if (reply.status === 409) {
      if (!state.busy) {
        state.busy = true;
        log("screen busy (another owner has it), waiting");
      }
      return false;
    }
    const key = `status ${reply.status}`;
    if (!state.reported.includes(key)) {
      state.reported.push(key);
      log(`draw refused: ${reply.status} ${await reply.text()}`);
    }
    return false;
  }
  return true;
}

// ---------- Feed parser: streams the USGS GeoJSON, keeps only what the app shows (the device heap is 128 KiB) ----------
const FEATURE_START = '{"type":"Feature"';
/** Advance widths of the 'small' font for ASCII 32..126, from busy-lib's textWidth (measured at dev time; test/app.test.mjs checks it). */
const SMALL_ADV: readonly number[] = [2,2,4,6,4,5,5,2,3,3,4,4,2,3,2,3,4,3,4,4,4,4,4,4,4,4,2,3,4,4,4,4,5,5,5,5,5,5,5,5,5,2,4,5,4,6,5,5,5,5,5,5,4,5,4,6,4,4,4,3,3,3,4,4,4,4,4,4,4,4,3,4,4,2,3,4,2,6,4,4,4,4,3,4,3,4,4,6,4,4,4,4,2,4,5];

/** The longest prefix of str (capitals, ASCII) that fits in maxPx of the small font. */
function fitSmall(str: string, maxPx: number): string {
  let w = 0;
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i) - 32;
    const adv = code >= 0 && code < SMALL_ADV.length ? SMALL_ADV[code] : 4;
    if (w + adv > maxPx) break;
    w += adv;
    out += str.charAt(i);
  }
  return out;
}

/** The width in px of str in the small font (the sum of the advances). */
function widthSmall(str: string): number {
  let w = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i) - 32;
    w += code >= 0 && code < SMALL_ADV.length ? SMALL_ADV[code] : 4;
  }
  return w;
}

/**
 * The longest run of whole words that fits maxPx. Only a first word that does not fit alone is cut (fitSmall): "TIMOR LESTE"
 * in 40 px is "TIMOR", never "TIMOR LES".
 */
function fitWords(str: string, maxPx: number): string {
  const words = str.split(" ").filter((w) => w.length > 0);
  if (words.length === 0) return "";
  if (widthSmall(words[0]) > maxPx) return fitSmall(words[0], maxPx);
  let out = words[0];
  for (let i = 1; i < words.length; i++) {
    const next = out + " " + words[i];
    if (widthSmall(next) > maxPx) break;
    out = next;
  }
  return out;
}

/** Latin letters with accents, by their second UTF-8 byte: U+00C0-U+00FF, then U+0100-U+017F. */
const LATIN1 = "AAAAAAACEEEEIIIIDNOOOOOxOUUUUYTsaaaaaaaceeeeiiiidnooooo/ouuuuyty";
const LATIN_A =
  "AaAaAaCcCcCcCcDdDdEeEeEeEeEeGgGgGgGgHhHhIiIiIiIiIiIiJjKkkLlLlLlLlLlNnNnNnnNnOoOoOoOoRrRrRrSsSsSsSsTtTtTtUuUuUuUuUuUuWwYyYZzZzZzs";

/** The feed arrives byte by byte, so an accented letter is two characters: give back the plain letter. */
function deaccent(raw: string): string {
  return raw.replace(/([\u00c3-\u00c5])([\u0080-\u00bf])/g, (_m: string, a: string, b: string) => {
    const at = (a.charCodeAt(0) - 0xc3) * 64 + b.charCodeAt(0) - 0x80;
    return at < 64 ? LATIN1.charAt(at) : LATIN_A.charAt(at - 64);
  });
}

/** The exact place: "35 km NE of Hanamaki, Japan" gives town "HANAMAKI" and offset "35 KM NE". */
function placeParts(place: string): { town: string; off: string } {
  const m = /^([0-9]+) ?km ([NSEW]+) of (.+)$/.exec(place);
  if (!m) return { town: "", off: "" };
  const town = (m[3].split(",")[0] ?? "").trim().toUpperCase().replace(/[^ -~]/g, "?").slice(0, 24);
  return { town, off: `${m[1]} KM ${m[2]}` };
}

/** The region of a USGS place name, in capitals, ASCII only: "35 km NE of Hanamaki, Japan" gives "JAPAN". */
function regionName(place: string): string {
  const of = place.indexOf(" of ");
  const tail = of >= 0 ? place.slice(of + 4) : place;
  const parts = tail.split(",");
  const name = (parts[parts.length - 1] ?? "").trim() || tail.trim();
  return name.toUpperCase().replace(/[^ -~]/g, "?").slice(0, 24);
}

/** The number after `key` in a feature's text, or NaN (also for null). */
function numberAfter(f: string, key: string): number {
  const at = f.indexOf(key);
  if (at < 0) return NaN;
  const start = at + key.length;
  let end = start;
  while (end < f.length && "+-.0123456789eE".indexOf(f.charAt(end)) >= 0) end++;
  return end === start ? NaN : Number(f.slice(start, end));
}

/** The text of the string that starts right after `key` (which ends with the opening quote). */
function stringAfter(f: string, key: string): string | null {
  const at = f.indexOf(key);
  if (at < 0) return null;
  const start = at + key.length;
  const end = f.indexOf('"', start);
  return end < 0 ? null : f.slice(start, end);
}

/** One feature's text, cut out of the stream, to a quake; null when a field is missing. */
function parseFeature(f: string): Quake | null {
  const mag = numberAfter(f, '"mag":');
  const time = numberAfter(f, '"time":');
  const c = f.indexOf('"coordinates":[');
  if (c < 0) return null;
  const close = f.indexOf("]", c);
  if (close < 0) return null;
  const parts = f.slice(c + 15, close).split(",");
  const lon = Number(parts[0]);
  const lat = Number(parts[1]);
  const depth = parts.length > 2 ? Number(parts[2]) : 0;
  if (!isFinite(mag) || !isFinite(time) || !isFinite(lon) || !isFinite(lat)) return null;
  const id = stringAfter(f, '"id":"') || `${time}_${lon}_${lat}`;
  const place = deaccent(stringAfter(f, '"place":"') ?? "");
  const exact = placeParts(place);
  return {
    id,
    mag,
    region: regionName(place),
    town: exact.town,
    off: exact.off,
    time,
    lon,
    lat,
    depth: isFinite(depth) ? depth : 0,
  };
}

/** Bytes to ASCII; the feed is ASCII apart from place names, which regionName cleans. */
function bytesToAscii(bytes: Uint8Array): string {
  let s = "";
  let piece: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    piece.push(bytes[i]);
    if (piece.length === 64) {
      s += String.fromCharCode.apply(null, piece);
      piece = [];
    }
  }
  if (piece.length > 0) s += String.fromCharCode.apply(null, piece);
  return s;
}

/**
 * Reads a feed body chunk by chunk. Each feature starts with FEATURE_START, so a feature is complete when the next one
 * starts (or the body ends); only the unfinished tail is kept between chunks.
 */
async function readFeed(reader: { read(): Promise<{ done: boolean; value?: unknown }> }, onQuake: (q: Quake) => void): Promise<void> {
  let carry = "";
  const emit = (piece: string) => {
    const q = parseFeature(piece);
    if (q) onQuake(q);
  };
  for (;;) {
    const r = await reader.read();
    const v = r.value;
    // The firmware ends a stalled body with a string ("Inactivity timeout") instead of bytes.
    if (typeof v === "string") throw new Error(`feed stream ended: ${v}`);
    if (r.done) break;
    carry += bytesToAscii(v as Uint8Array);
    let at = carry.indexOf(FEATURE_START);
    if (at < 0) {
      carry = carry.slice(-FEATURE_START.length);
      continue;
    }
    let next = carry.indexOf(FEATURE_START, at + 1);
    while (next >= 0) {
      emit(carry.slice(at, next));
      at = next;
      next = carry.indexOf(FEATURE_START, at + 1);
    }
    carry = carry.slice(at);
  }
  if (carry.indexOf(FEATURE_START) >= 0) emit(carry);
}

/** Great-circle distance in km. */
function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function ago(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min} MIN`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} H`;
  return `${Math.round(h / 24)} D`;
}

function magText(mag: number): string {
  return mag.toFixed(1);
}

/** Width of a magnitude in extra_large: digits 8 px ("1" 5), the point 3 (busy-lib's metrics). */
function magWidth(value: string): number {
  let w = 0;
  for (let i = 0; i < value.length; i++) w += value.charAt(i) === "." ? 3 : value.charAt(i) === "1" ? 5 : 8;
  return w;
}

/** Advance widths of the 'normal' font for ASCII 32..90 (space to Z), from busy-lib's metrics. */
const NORMAL_ADV: readonly number[] = [5,3,4,6,6,8,7,2,3,3,4,6,3,4,4,5,6,6,6,6,6,6,6,6,6,6,2,3,4,6,4,6,8,6,6,6,6,6,6,6,6,4,5,6,5,8,6,6,6,6,6,6,6,6,6,8,6,6,6];

function widthNormal(str: string): number {
  let w = 0;
  for (let i = 0; i < str.length; i++) w += NORMAL_ADV[str.charCodeAt(i) - 32] ?? 6;
  return w;
}

// ---------- App state ----------

function main(): void {
  const quakes = new Map<string, Quake>();
  let settings: Settings = { minAlertMag: 6, near: null, nearKm: 300, zoom: true };
  /** Quake ids the hour feed has shown; null until the first answer, which only sets the baseline. */
  let seen: Set<string> | null = null;
  let lastOkAt = 0;
  let failCount = 0;
  let alert: Alert | null = null;
  let pendingLed: string | null = null;
  let mode: Mode = "live";
  let selected = 0;
  let turnedAt = 0;
  let spark = SPARK_START;
  /** When the live view's cycle began. */
  let cycleStart = Date.now();
  /** Bumped when the cycle starts over (not when it is only held back), so the tour moves on to the next quake. */
  let cycleRun = 0;
  /**
   * The live view's tour: every quake of the day in turn, newest to oldest, then round again. `at` is the quake visited
   * in cycle `key`. A restart carries on from it, so the tour never falls back to the newest quake on its own.
   */
  let tour: { at: Quake | null; key: string; next: Quake | null } = { at: null, key: "", next: null };
  let stopped = false;

  let frameTimer: ReturnType<typeof setInterval> | null = null;
  let hourTimer: ReturnType<typeof setInterval> | null = null;
  let dayTimer: ReturnType<typeof setInterval> | null = null;
  /** The refresh a Start press asked for, held until the camera has landed. */
  let startTimer: ReturnType<typeof setTimeout> | null = null;

  /** Element id -> the JSON last accepted for it ("" forces a resend). Only changes are sent. */
  const shown = new Map<string, string>();
  /** Element id -> its type and display, to blank it. */
  const kinds = new Map<string, { type: string; display: string }>();
  let lastKey = "";
  let lastMinute = 0;
  /** After a refused draw, the next attempt waits this long. */
  let retryAt = 0;
  const drawState: DrawState = { busy: false, reported: [] };
  /** Bumped when the quakes change or a press asks for a redraw: part of the frame key. */
  let dataVersion = 0;
  let sending = false;
  let dirty = false;
  /** The camera's frames for one quake, built one at a time and kept; the last is the close-up itself. */
  let camera: { id: string; frames: string[] } | null = null;
  /** A close-up Back is flying out of. */
  let leaving: { quake: Quake; start: number } | null = null;
  /** What the front showed last. */
  let onScreen: Scene | null = null;
  /** Counts key presses and wheel turns, so a flight under way knows to stop. */
  let inputs = 0;
  /** Ends the flight's wait for its next frame. */
  let wakeFlight: (() => void) | null = null;
  /** The quakes newest first, kept between changes: the frame is checked ten times a second. */
  let sorted: Quake[] | null = null;

  const report = (err: unknown) =>
    console.error(`${APP}: ${err instanceof Error ? err.message : String(err)}`);

  function sortedQuakes(): Quake[] {
    return sorted ?? (sorted = [...quakes.values()].sort((a, b) => b.time - a.time));
  }

  function pruneQuakes(now: number): void {
    for (const [id, q] of quakes) {
      if (now - q.time > DAY_MS) {
        quakes.delete(id);
        sorted = null;
        dataVersion += 1;
      }
    }
    if (quakes.size > MAX_QUAKES) {
      const keep = sortedQuakes().slice(0, MAX_QUAKES);
      quakes.clear();
      for (const q of keep) quakes.set(q.id, q);
      sorted = null;
    }
  }

  function status(now: number): Status {
    if (lastOkAt === 0) return failCount > 0 ? "offline" : "loading";
    return now - lastOkAt > STALE_MS ? "offline" : "ok";
  }

  /** The cycle starts over at `at`; `next` (a quake just in, or Start's newest) is visited first. */
  function restartCycle(at: number, next: Quake | null = null): void {
    cycleStart = at;
    cycleRun += 1;
    if (next) tour = { ...tour, next };
  }

  /** The quake of live cycle `n`: the one after the last visited, older first, wrapping to the newest. */
  function tourStop(list: readonly Quake[], n: number): Quake {
    const key = `${cycleRun}:${n}`;
    if (tour.key !== key || !tour.at || !quakes.has(tour.at.id)) {
      const last = tour.at;
      const pick = tour.next && quakes.has(tour.next.id) ? tour.next
        : last ? list.find((q) => q.time < last.time || (q.time === last.time && q.id < last.id)) ?? list[0]
        : list[0];
      tour = { at: pick, key, next: null };
    }
    return tour.at!;
  }

  /** The quakes still sending waves: those of the last three hours, or the newest one. */
  function activeQuakes(list: readonly Quake[], now: number): Quake[] {
    const recent = list.filter((q) => now - q.time < ACTIVE_MS).slice(0, MAX_ACTIVE);
    return recent.length > 0 ? recent : list.slice(0, 1);
  }

  // ---------- Scene ----------

  /** The camera's lengths: nothing when the zoom is off, so the cycle cuts straight. */
  const aimMs = () => (settings.zoom ? AIM_MS : 0);
  const inMs = () => (settings.zoom ? ZOOM_IN_MS : 0);
  const settleMs = () => (settings.zoom ? SETTLE_MS : 0);
  const outMs = () => (settings.zoom ? ZOOM_OUT_MS : 0);

  /** A quake close up, `t` ms after the camera set off: the flight, then the waves. */
  function arrive(q: Quake, t: number): Scene {
    if (t < inMs()) return { kind: "zoom", quake: q, dir: "in", into: t };
    return { kind: "reach", quake: q, lock: t - inMs() < LOCK_MS };
  }

  /** Leaving a quake, `t` ms after its card: the close-up once more, then the flight out. */
  function depart(q: Quake, t: number): Scene {
    if (t < settleMs()) return { kind: "settle", quake: q };
    return { kind: "zoom", quake: q, dir: "out", into: t - settleMs() };
  }

  /** Which scene the front shows, and the quake the back screen marks. */
  function sceneAt(now: number): { scene: Scene; focus: Quake | null } {
    const lead = aimMs() + inMs();
    const alertMs = lead + ALERT_MS + settleMs() + outMs();
    if (alert && now - alert.start >= alertMs) {
      restartCycle(alert.start + alertMs);
      alert = null;
    }
    const st = status(now);
    const list = sortedQuakes();
    if (alert) {
      const q = alert.quake;
      const t = now - alert.start;
      const u = t - lead;
      const scene: Scene =
        t < aimMs() ? { kind: "world", active: [q], marked: null, aim: q }
        : u < 0 ? arrive(q, t - aimMs())
        : u < BURST_MS ? { kind: "burst", quake: q }
        : u < ALERT_CARD_MS ? { kind: "reach", quake: q, lock: false }
        : u < ALERT_MS ? { kind: "card", quake: q, label: alert.label }
        : depart(q, u - ALERT_MS);
      return { scene, focus: q };
    }
    const empty: Scene = { kind: "empty", word: st === "loading" ? "LOADING" : st === "offline" ? "OFFLINE" : "QUIET" };
    if (list.length === 0 || (st === "offline" && mode === "live")) return { scene: empty, focus: null };
    if (mode === "list") {
      const i = Math.min(selected, Math.min(list.length, MAX_BARS) - 1);
      return { scene: { kind: "bars", selected: i }, focus: list[i] };
    }
    if (mode === "select") {
      const q = list[Math.min(selected, list.length - 1)];
      // While the wheel turns the mark only jumps: nothing moves under the hand. The camera flies when it rests.
      const t = now - turnedAt - TURN_MS;
      if (t < 0) return { scene: { kind: "world", active: [], marked: q, aim: null }, focus: q };
      if (t < inMs()) return { scene: arrive(q, t), focus: q };
      const rest = (t - inMs()) % (REACH_MS + CARD_MS);
      if (rest >= REACH_MS) return { scene: { kind: "card", quake: q, label: q.region }, focus: q };
      return { scene: { kind: "reach", quake: q, lock: t - inMs() < LOCK_MS }, focus: q };
    }
    if (leaving) {
      const t = now - leaving.start;
      if (t < outMs()) return { scene: { kind: "zoom", quake: leaving.quake, dir: "out", into: t }, focus: leaving.quake };
      restartCycle(leaving.start + outMs());
      leaving = null;
    }
    const active = activeQuakes(list, now);
    const cycle = WORLD_MS + inMs() + REACH_MS + CARD_MS + settleMs() + outMs();
    const t = Math.max(0, now - cycleStart);
    const q = tourStop(list, Math.floor(t / cycle));
    let phase = (t % cycle) - WORLD_MS;
    if (phase < 0) return { scene: { kind: "world", active, marked: null, aim: phase >= -aimMs() ? q : null }, focus: q };
    if (phase < inMs() + REACH_MS) return { scene: arrive(q, phase), focus: q };
    phase -= inMs() + REACH_MS;
    if (phase < CARD_MS) return { scene: { kind: "card", quake: q, label: q.region }, focus: q };
    return { scene: depart(q, phase - CARD_MS), focus: q };
  }

  // ---------- Camera ----------

  /** The camera's frame `k` for a quake, built when first asked for. */
  function cameraFrame(q: Quake, k: number): string {
    if (!camera || camera.id !== q.id) camera = { id: q.id, frames: [] };
    let data = camera.frames[k];
    if (!data) {
      const t = k / FRAMES;
      // Ease-in-out, softened: a full one would spend half the frames barely moving.
      const e = 0.3 * t + 0.7 * (0.5 - 0.5 * Math.cos(Math.PI * t));
      const others = sortedQuakes().slice(0, MAX_DOTS).filter((o) => o.id !== q.id);
      data = cameraXpm(q.lon, q.lat, q.mag, k === FRAMES ? 1 : e, others);
      camera.frames[k] = data;
    }
    return data;
  }

  const built = (q: Quake, k: number) => camera !== null && camera.id === q.id && camera.frames[k] !== undefined;

  /** Whether all of a quake's frames exist: a flight with some missing would stutter, so it waits instead. */
  const ready = (q: Quake) => BUILD_ORDER.every((k) => built(q, k));

  /** Builds one missing frame for the quake the camera goes to next. With the zoom off only the close-up is needed. */
  function prepare(q: Quake): void {
    for (const k of settings.zoom ? BUILD_ORDER : [FRAMES]) {
      if (!built(q, k)) {
        cameraFrame(q, k);
        return;
      }
    }
  }

  /** A flight's frames and how long each stays. A way out cut short of its build uses what there is. */
  function flightPlan(q: Quake, dir: "in" | "out"): { frames: string[]; step: number } {
    const frames: string[] = [];
    for (const k of dir === "in" ? IN_PATH : OUT_PATH) if (built(q, k)) frames.push(camera!.frames[k]);
    if (frames.length === 0) frames.push(cameraFrame(q, FRAMES));
    return { frames, step: (dir === "in" ? ZOOM_IN_MS : ZOOM_OUT_MS) / frames.length };
  }

  /** Puts the running scene's clock back by `ms`. */
  function holdBack(ms: number): void {
    if (alert) alert = { ...alert, start: alert.start + ms };
    else if (mode === "select") turnedAt += ms;
    else cycleStart += ms;
  }

  function pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        wakeFlight = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      wakeFlight = done;
    });
  }

  /**
   * The rest of a flight whose first frame is on the screen: only the picture changes, one small draw per frame, so it
   * runs several times faster than the frame loop. Every frame is shown; a key or a new alert ends it.
   */
  async function fly(scene: Extract<Scene, { kind: "zoom" }>): Promise<void> {
    const { frames, step } = flightPlan(scene.quake, scene.dir);
    const pressed = inputs;
    const alerted = alert;
    const first = Math.floor(scene.into / step);
    // Timed from the first frame's landing, so a slow take-off does not make the next ones rush.
    const base = Date.now() - first * step;
    for (let i = first + 1; i < frames.length; i++) {
      const wait = base + i * step - Date.now();
      if (wait > 0) await pause(wait);
      if (stopped || inputs !== pressed || alert !== alerted) return;
      const el = bitmap(frames[i]);
      const body = JSON.stringify({ application_name: APP, priority: 50, elements: [el] });
      if (!(await sendFrame([body], postDraw, drawState, console.log.bind(console)))) return;
      shown.set("bg", JSON.stringify(el));
    }
  }

  // ---------- Frame ----------

  function text(id: string, str: string, x: number, y: number, font: string, color: string, extra: Partial<Element> = {}): Element {
    // An empty text is refused by the device: draw a space.
    return { id, type: "text", text: str === "" ? " " : str, font, color, x, y, align: "top_left", z_index: 5, ...extra } as Element;
  }

  function rect(id: string, x: number, y: number, w: number, h: number, color: string, z: number): Element | null {
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(160, x + w);
    const y1 = Math.min(80, y + h);
    if (x1 <= x0 || y1 <= y0) return null;
    return { id, type: "rectangle", x: x0, y: y0, width: x1 - x0, height: y1 - y0, fill: "solid", fill_colors: [color], border_width: 0, z_index: z } as Element;
  }

  function bitmap(data: string): Element {
    return { id: "bg", type: "xpmbitmap", x: 0, y: 0, data, z_index: 0 } as unknown as Element;
  }

  function animation(id: string, file: string, section: string, x: number, y: number, z: number, loop = true): Element {
    return { id, type: "animation", path: `animations/${file}.anim`, section, loop, x, y, align: "top_left", z_index: z } as unknown as Element;
  }

  /** The light under the wheel, with the spark where the last turn left it. */
  function wheelGlow(add: (el: Element | null) => void): void {
    add(animation("glow", "glow", "wheel", 0, 0, 3));
    add(rect("spark", 56 + 2 * spark, 0, 2, 1, SPARK, 4));
  }

  function hero(add: (el: Element | null) => void, q: Quake): void {
    add(text("mag", magText(q.mag), 1, 1, "extra_large", rampFor(q.mag).num + "FF"));
  }

  function frontScreen(add: (el: Element | null) => void, scene: Scene, now: number): void {
    if (scene.kind === "empty") {
      add(text("mag", "--", 2, 1, "extra_large", GREY));
      add(text("sub", scene.word, 16, 4, "small", GREY));
    } else if (scene.kind === "world") {
      const list = sortedQuakes().slice(0, MAX_DOTS);
      add(bitmap(worldXpm(list.map((q) => ({ mag: q.mag, lon: q.lon, lat: q.lat, age: now - q.time })))));
      if (scene.aim && settings.zoom) {
        // The landing marks, moved from the close-up's centre onto the target.
        const p = project(scene.aim.lon, scene.aim.lat);
        if (p) add(animation("aim", "lock", "in", p.col - EPI_X, p.row - EPI_Y, 2));
      }
      scene.active.forEach((q, i) => {
        const p = project(q.lon, q.lat);
        if (p) add(animation(`w${i}`, "pulse", pulseSection(q.mag, q.depth), p.col - 7, p.row - 4, 1));
      });
      if (scene.marked) {
        const p = project(scene.marked.lon, scene.marked.lat);
        if (p) {
          // A square mark around the dot, one dark LED between them.
          add(rect("sel_t", p.col - 2, p.row - 2, 5, 1, WHITE, 2));
          add(rect("sel_b", p.col - 2, p.row + 2, 5, 1, WHITE, 2));
          add(rect("sel_l", p.col - 2, p.row - 1, 1, 3, WHITE, 2));
          add(rect("sel_r", p.col + 2, p.row - 1, 1, 3, WHITE, 2));
        }
        wheelGlow(add);
      }
    } else if (scene.kind === "zoom") {
      // Only the picture moves: the number and the waves come when the camera lands.
      const { frames, step } = flightPlan(scene.quake, scene.dir);
      add(bitmap(frames[Math.min(frames.length - 1, Math.floor(scene.into / step))]));
    } else if (scene.kind === "settle") {
      add(bitmap(cameraFrame(scene.quake, FRAMES)));
    } else if (scene.kind === "reach" || scene.kind === "burst") {
      const q = scene.quake;
      add(bitmap(cameraFrame(q, FRAMES)));
      if (scene.kind === "reach" && scene.lock && settings.zoom) add(animation("lock", "lock", "in", 0, 0, 2, false));
      add(scene.kind === "burst"
        ? animation("wave", "waves", "burst", 0, 0, 1, false)
        : animation("wave", "waves", waveSection(q.mag, q.depth), 0, 0, 1));
      hero(add, q);
      if (scene.kind === "reach") {
        add(text("sub", reachLabel(reachKm(q.mag, q.depth)), 72, 7, "small", rampFor(q.mag).num + "FF", { align: "top_right" }));
      }
    } else if (scene.kind === "card") {
      const q = scene.quake;
      add(bitmap(reachRulerXpm(reachKm(q.mag, q.depth), rampFor(q.mag))));
      hero(add, q);
      const x = 1 + magWidth(magText(q.mag)) + 4;
      const room = 71 - x;
      // The exact place: the town, with the country under it (or a near alert's distance).
      const other = scene.label !== q.region;
      if (q.town && (other || q.town !== q.region)) {
        const first = fitWords(q.town, room);
        const rest = fitWords(q.town.slice(first.length).trim(), room);
        add(text("sub", first, x, 0, "small", WHITE));
        // A long town takes both lines (the country is on the back); a near alert's distance is never left out.
        if (rest && !other) add(text("sub2", rest, x, 6, "small", WHITE));
        else add(text("sub2", fitWords(scene.label, room), x, 6, "small", rampFor(q.mag).num + "FF"));
      } else if (widthNormal(scene.label) <= room) {
        add(text("sub", scene.label, x, 2, "normal", WHITE));
      } else {
        // Two small lines for a long name; whole words only.
        const first = fitWords(scene.label, room);
        const second = fitWords(scene.label.slice(first.length).trim(), room);
        add(text("sub", first, x, second ? 0 : 3, "small", WHITE));
        if (second) add(text("sub2", second, x, 6, "small", WHITE));
      }
    } else {
      add(bitmap(barsXpm(sortedQuakes().slice(0, MAX_BARS).map((q) => q.mag), scene.selected)));
      wheelGlow(add);
    }
  }

  /** Quiet and plain: grey captions, the quake the front shows in white and the others grey. */
  function backScreen(add: (el: Element | null) => void, now: number, st: Status, focus: Quake | null): void {
    const b = (el: Element | null) => {
      if (el) add({ ...el, display: "back" } as Element);
    };
    b(text("B_hdr", "QUAKE PULSE", 2, 1, "small", GREY));
    b(text("B_st", st === "ok" ? "LIVE" : st === "offline" ? "OFFLINE" : "LOADING", 112, 1, "small", GREY));
    b(rect("B_div1", 0, 10, 148, 1, DIVIDER, 0));
    const list = sortedQuakes();
    const at = focus ? list.findIndex((q) => q.id === focus.id) : -1;
    // Three rows, scrolled so the marked quake is among them.
    const first = Math.min(Math.max(0, at - BACK_ROWS + 1), Math.max(0, list.length - BACK_ROWS));
    for (let i = 0; i < BACK_ROWS; i++) {
      const q = list[first + i];
      const y = 12 + i * 10;
      if (!q) {
        if (i === 0) b(text("B_r0_p", st === "offline" ? "NO DATA" : "NO QUAKES IN 24 H", 2, y, "small", GREY));
        continue;
      }
      const c = first + i === at ? WHITE : GREY;
      b(text(`B_r${i}_m`, magText(q.mag), 2, y, "small", c));
      b(text(`B_r${i}_p`, fitWords(q.region, 66), 22, y, "small", c));
      b(text(`B_r${i}_a`, ago(now - q.time), 94, y, "small", c));
      b(text(`B_r${i}_d`, `${Math.round(q.depth)} KM`, 120, y, "small", c));
    }
    b(rect("B_div2", 0, 43, 148, 1, DIVIDER, 0));
    if (focus) {
      const where = focus.town ? `${focus.off} OF ${focus.town}` : focus.region;
      b(text("B_where", fitWords(where, 144), 2, 46, "small", WHITE));
      const km = reachKm(focus.mag, focus.depth);
      const line = km < 10 ? `M${magText(focus.mag)} FELT FAINTLY, IF AT ALL` : `M${magText(focus.mag)} FELT UP TO ABOUT ${reachLabel(km)}`;
      b(text("B_felt", line, 2, 57, "small", WHITE));
    }
    const near = settings.near ? "NEAR ME ON" : "NEAR ME OFF";
    b(text("B_foot", `24 H: ${list.length} QUAKES M4.5+  ${near}`, 2, 68, "small", GREY));
  }

  /** The whole frame as elements by id; ids missing from it are cleared. */
  function buildFrame(now: number, scene: Scene, focus: Quake | null): Map<string, Element> {
    const out = new Map<string, Element>();
    const add = (el: Element | null) => {
      if (el) out.set(el.id, el);
    };
    frontScreen(add, scene, now);
    backScreen(add, now, status(now), focus);
    return out;
  }

  /** The inputs that decide the frame: it is rebuilt only when this changes, so a steady screen costs nothing. */
  function frameKey(now: number, scene: Scene, focus: Quake | null): string {
    const what =
      scene.kind === "world" ? `${scene.active.map((q) => q.id).join()}:${scene.marked ? spark : ""}:${scene.aim ? scene.aim.id : ""}`
      : scene.kind === "bars" ? `${scene.selected}:${spark}`
      : scene.kind === "zoom" ? `${scene.quake.id}:${scene.dir}`
      : scene.kind === "reach" ? `${scene.quake.id}:${scene.lock}`
      : scene.kind === "empty" ? scene.word
      : scene.quake.id;
    return [scene.kind, what, focus ? focus.id : "", dataVersion, status(now), Math.floor(now / 60_000)].join("|");
  }

  /**
   * An invisible element of the same kind (the bar refuses an id that changes type). Animations and bitmaps have none:
   * they are only deleted.
   */
  function blank(id: string, type: string, display: string): Element | null {
    const el = type === "text" ? text(id, " ", 0, 0, "small", CLEAR) : type === "rectangle" ? rect(id, 0, 0, 1, 1, CLEAR, 0) : null;
    return el && display === "back" ? ({ ...el, display: "back" } as Element) : el;
  }

  /** Takes away what is no longer part of the frame and sends what changed since the last accepted one. */
  async function flush(): Promise<void> {
    if (stopped) return;
    if (sending) {
      dirty = true;
      return;
    }
    let now = Date.now();
    if (now < retryAt) return;
    pruneQuakes(now);
    let { scene, focus } = sceneAt(now);
    // A flight in waits, the camera aimed at its target, until its frames are built.
    if (scene.kind === "zoom" && scene.dir === "in" && !ready(scene.quake)) {
      prepare(scene.quake);
      now = Date.now();
      ({ scene, focus } = sceneAt(now));
      if (scene.kind === "zoom" && scene.dir === "in" && !ready(scene.quake)) {
        holdBack(scene.into + 1);
        ({ scene, focus } = sceneAt(now));
      }
    }
    const key = frameKey(now, scene, focus);
    if (key === lastKey) {
      // Nothing to draw: a quiet moment to build the next camera frame.
      if (focus && scene.kind !== "zoom" && scene.kind !== "bars") prepare(scene.kind === "world" && scene.marked ? scene.marked : focus);
      return;
    }

    sending = true;
    try {
      // Once a minute everything is sent again, in case another owner of the screen dropped it.
      const minute = Math.floor(now / 60_000);
      if (minute !== lastMinute) {
        for (const id of shown.keys()) shown.set(id, "");
        lastMinute = minute;
      }
      const frame = buildFrame(now, scene, focus);
      const changed: Element[] = [];
      const json = new Map<string, string>();
      for (const [id, el] of frame) {
        const s = JSON.stringify(el);
        json.set(id, s);
        if (shown.get(id) !== s) changed.push(el);
      }
      // What leaves the screen. Text and marks are blanked in the same request as the new picture, so there is never an
      // empty frame between two scenes, nor old text on a new map; they are deleted after it. Animations and bitmaps
      // can't be blanked, so they go first, or a wave would run on over the new text.
      const first: string[] = [];
      const after: string[] = [];
      const blanks: Element[] = [];
      for (const id of shown.keys()) {
        if (json.has(id)) continue;
        const was = kinds.get(id);
        const el = was ? blank(id, was.type, was.display) : null;
        if (el) {
          blanks.push(el);
          after.push(id);
        } else first.push(id);
      }
      changed.unshift(...blanks);
      if (first.length > 0) await removeElements(first);
      for (const id of first) {
        shown.delete(id);
        kinds.delete(id);
      }
      const led = pendingLed;
      // Batches of at most DRAW_BATCH elements per request: one big request is refused by the firmware. The LED goes
      // on the first one only.
      const batches: string[] = [];
      for (let start = 0; start < changed.length; start += DRAW_BATCH) {
        batches.push(
          JSON.stringify({
            application_name: APP,
            priority: 50,
            ...(led && start === 0 ? { led_notification_color: led } : {}),
            elements: changed.slice(start, start + DRAW_BATCH),
          }),
        );
      }
      const ok = await sendFrame(batches, postDraw, drawState, console.log.bind(console));
      if (ok && !stopped) {
        if (pendingLed === led) pendingLed = null;
        if (after.length > 0) await removeElements(after);
        for (const id of after) {
          shown.delete(id);
          kinds.delete(id);
        }
        for (const [id, el] of frame) kinds.set(id, { type: el.type, display: el.display ?? "front" });
        for (const [id, s] of json) shown.set(id, s);
        lastKey = key;
        onScreen = scene;
        if (scene.kind === "zoom") await fly(scene);
      } else {
        // Refused: resend the whole frame on a later attempt, and not at once while the screen is busy.
        for (const id of shown.keys()) shown.set(id, "");
        lastKey = "";
        retryAt = now + RETRY_MS;
      }
    } catch (err) {
      report(err);
      lastKey = "";
      retryAt = now + RETRY_MS;
    } finally {
      sending = false;
      if (dirty) {
        dirty = false;
        void flush().catch(report);
      }
    }
  }

  // ---------- Data ----------

  /** Chooses the strongest new quake that alerts: global threshold, or near me. */
  function pickAlert(fresh: Quake[], now: number): Alert | null {
    let best: Alert | null = null;
    for (const q of fresh) {
      const d = settings.near ? distanceKm(settings.near.lat, settings.near.lon, q.lat, q.lon) : null;
      let label: string | null = null;
      if (q.mag >= settings.minAlertMag) label = q.region;
      else if (d !== null && q.mag >= NEAR_MIN_MAG && d <= settings.nearKm) label = `${Math.round(d)} KM AWAY`;
      if (label !== null && (best === null || q.mag > best.quake.mag)) best = { start: now, quake: q, label };
    }
    return best;
  }

  function onHour(fresh: Quake[]): void {
    const now = Date.now();
    dataVersion += 1;
    const baseline = seen === null;
    const known = seen ?? new Set<string>();
    const added: Quake[] = [];
    for (const q of fresh) {
      if (!known.has(q.id)) {
        known.add(q.id);
        if (!baseline) added.push(q);
      }
      if (q.mag >= 4.5) quakes.set(q.id, q);
    }
    sorted = null;
    seen = known.size > 400 ? new Set(fresh.map((q) => q.id)) : known;
    if (added.length === 0) return;

    // A new quake: an alert for a big or near one; otherwise the live cycle starts again on the world, where it pulses.
    const a = pickAlert(added, now);
    if (a) {
      alert = a;
      leaving = null;
      wakeFlight?.();
      pendingLed = rampFor(a.quake.mag).hot + "FF";
    } else {
      // A new quake on the map: the tour goes to it next, from the world, where it pulses.
      const big = added.filter((q) => q.mag >= 4.5).sort((a, b) => b.time - a.time)[0];
      if (big) restartCycle(now, big);
    }
  }

  function onDay(fresh: Quake[]): void {
    dataVersion += 1;
    for (const q of fresh) if (q.mag >= 4.5) quakes.set(q.id, q);
    sorted = null;
  }

  async function refresh(feed: "hour" | "day"): Promise<void> {
    try {
      const res = await fetch(feed === "hour" ? HOUR_URL : DAY_URL);
      if (!res.ok) throw new Error(`${feed} feed answered ${res.status}`);
      const body = res.body;
      if (!body) throw new Error(`${feed} feed has no body`);
      // Streamed: only the fields the app keeps are read, so the heap never holds the whole feed.
      const fresh: Quake[] = [];
      await readFeed(body.getReader(), (q) => {
        if (fresh.length < MAX_QUAKES) fresh.push(q);
      });
      if (stopped) return;
      // The first data: the cycle starts here, so the camera's frames have the whole world view to be built in.
      if (lastOkAt === 0) restartCycle(Date.now());
      lastOkAt = Date.now();
      failCount = 0;
      if (feed === "hour") onHour(fresh);
      else onDay(fresh);
      void flush().catch(report);
    } catch (err) {
      if (stopped) return;
      failCount += 1;
      report(err);
      void flush().catch(report);
    }
  }

  // ---------- Input ----------

  const unbind = listen("input", (event) => {
    if (stopped) return;
    const now = Date.now();

    if (event.key === "encoder") {
      const count = sortedQuakes().length;
      if (count === 0) return;
      if (mode === "live") {
        mode = "select";
        selected = 0;
        spark = SPARK_START;
      } else {
        const limit = mode === "list" ? Math.min(count, MAX_BARS) : count;
        selected = Math.min(limit - 1, Math.max(0, selected + event.delta));
        spark = (spark + event.delta + SPARK_STEPS) % SPARK_STEPS;
      }
      turnedAt = now;
      leaving = null;
      inputs += 1;
      wakeFlight?.();
      void flush().catch(report);
      return;
    }

    if (event.action !== "short") return;
    inputs += 1;
    leaving = null;
    wakeFlight?.();

    if (event.key === "ok") {
      mode = mode === "list" ? "live" : "list";
      if (mode === "live") restartCycle(now);
      void flush().catch(report);
    } else if (event.key === "start") {
      // Straight to the waves of the newest quake, from their first frame, while both feeds are fetched again.
      if (mode !== "select") {
        mode = "live";
        restartCycle(now - WORLD_MS + aimMs(), sortedQuakes()[0] ?? null);
      } else {
        turnedAt = now - TURN_MS;
      }
      // Only an element that is on the screen: the bar refuses to clear one that is not.
      if (shown.has("wave")) shown.set("wave", "");
      dataVersion += 1;
      void flush().catch(report);
      // The feeds are read after the flight: parsing them would stall its frames.
      if (startTimer !== null) clearTimeout(startTimer);
      startTimer = setTimeout(() => {
        startTimer = null;
        void refresh("hour").catch(report);
        void refresh("day").catch(report);
      }, aimMs() + inMs() + LOCK_MS);
    } else if (event.key === "back") {
      if (mode !== "live") {
        // Out of a close-up the camera pulls back to the world, so it is clear where the quake was.
        const seenClose = onScreen !== null && (onScreen.kind === "reach" || onScreen.kind === "card");
        if (mode === "select" && seenClose && settings.zoom && camera) {
          const id = camera.id;
          const quake = quakes.get(id);
          if (quake) leaving = { quake, start: now };
        }
        mode = "live";
        restartCycle(now);
        // Send everything again: firmware 1.3.1 clears the screen on a short Back.
        for (const id of shown.keys()) shown.set(id, "");
        dataVersion += 1;
        void flush().catch(report);
        return;
      }
      // Back from the live view quits: stop timers, then detach the handler once it has returned.
      stopped = true;
      for (const t of [frameTimer, hourTimer, dayTimer]) if (t !== null) clearInterval(t);
      if (startTimer !== null) clearTimeout(startTimer);
      startTimer = null;
      frameTimer = null;
      hourTimer = null;
      dayTimer = null;
      setTimeout(unbind, 0);
    }
  });

  async function init(): Promise<void> {
    try {
      const answer = await device.AppsSettingsGet({ app_id: APP });
      settings = parseSettings((answer as { values?: unknown } | null)?.values ?? null);
    } catch (err) {
      report(err);
    }
    if (stopped) return;
    if (!settings.near) console.log(`${APP}: no fixed location set, near-me alerts are off`);

    cycleStart = Date.now();
    frameTimer = setInterval(() => void flush().catch(report), FRAME_MS);
    hourTimer = setInterval(() => void refresh("hour").catch(report), HOUR_POLL_MS);
    dayTimer = setInterval(() => void refresh("day").catch(report), DAY_POLL_MS);
    void refresh("day").catch(report);
    void refresh("hour").catch(report);
    void flush().catch(report);
  }

  void init().catch(report);
}

main();
