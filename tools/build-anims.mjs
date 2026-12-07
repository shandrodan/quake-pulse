#!/usr/bin/env node
// Bakes the app's motion into firmware animation files, which the BUSY Bar plays smoothly by itself (JavaScript
// redraws only about 3.5 times a second).
//
//   node tools/build-anims.mjs             writes src/animations/*.anim
//   node tools/build-anims.mjs --preview   also writes previews/*.png (frames at 10x, left to right)
//
// waves.anim  72x16  the close-up: waves leaving the epicentre and stopping at the felt radius. Sections <colour><px>,
//                    plus "burst", the one sweep for an alert.
// pulse.anim  15x9   the world map: a glow on the quake's LED, rippling out when the reach is wider than an LED.
//                    Sections <colour><km>.
// lock.anim   72x16  four marks closing on the epicentre as the camera lands. Section "in", played once.
// glow.anim   72x16  the light under the wheel while it chooses (DESIGN.md rule 2).

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { encodeAnim, decodeAnim } from "./bicycle.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FPS = 30;

// DESIGN.md ramps, by magnitude. Keep in step with src/reach.ts (a test checks the section names).
const RAMPS = {
  a: { mid: "#7A5200", hot: "#FFC23A", num: "#FFE2A0" },
  m: { mid: "#8A3800", hot: "#FF8A2A", num: "#FFD2B0" },
  r: { mid: "#8C2226", hot: "#E5484D", num: "#FFC4C6" },
};
const WAVE_PX = { a: [1, 2, 3, 4, 6], m: [1, 2, 3, 4, 6, 8, 11, 14], r: [1, 2, 3, 4, 6, 8, 11, 14, 18, 23, 29, 36, 48, 64] };
const PULSE_KM = [0, 400, 800, 1500, 2500];

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
const clamp = (v) => Math.max(0, Math.min(1, v));

/** A frame from a function of the pixel: returns [colour, alpha] or null for see-through. */
function frame(w, h, at) {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = at(x, y);
      if (!p || p[1] < 0.02) continue;
      const o = (y * w + x) * 4;
      out[o] = Math.round(p[0][0]);
      out[o + 1] = Math.round(p[0][1]);
      out[o + 2] = Math.round(p[0][2]);
      out[o + 3] = Math.round(clamp(p[1]) * 255);
    }
  }
  return out;
}

// ---------- Close-up waves ----------

const EPI = [38, 8]; // src/reach.ts EPI_X, EPI_Y: left of the reach label
const SPEED = 24; // LEDs per second: the same for every quake, about 600 km of ground per second of animation
const EVERY = 1.2; // a new wave leaves the epicentre this often; also the length of the seamless loop
const MIN_TRAVEL = 0.6; // so a one-LED wave can still be seen

/** The number sits on the left, so the light dims under it. */
const underText = (x) => 0.3 + 0.7 * clamp((x - 20) / 8);

function waveFrame(ramp, R, t) {
  const mid = rgb(ramp.mid), hot = rgb(ramp.hot), tip = rgb(ramp.num);
  const travel = Math.max(MIN_TRAVEL, R / SPEED);
  const speed = R / travel;
  const trail = Math.max(1.5, Math.min(7, R * 0.6));
  const r0 = Math.max(0.8, R * 0.12);
  const fronts = [];
  for (let age = t % EVERY; age <= travel + trail / speed; age += EVERY) fronts.push(age * speed);

  return frame(72, 16, (x, y) => {
    const d = Math.hypot(x - EPI[0], y - EPI[1]);
    // The shaking left on the ground: strongest at the epicentre, falling off as the equation's does, with distance.
    const f = d <= R + 0.5 ? clamp(1 - Math.log(1 + d / r0) / Math.log(1 + (R + 0.5) / r0)) : 0;
    let alpha = d <= R + 0.5 ? 0.05 + 0.4 * f : 0;
    let colour = mix(mid, hot, f);
    // The edge of the felt area stays as a faint line.
    const edge = clamp(1 - Math.abs(d - R)) * 0.3;
    if (edge > alpha) [colour, alpha] = [hot, edge];
    // The waves: a hot front 1 LED wide and a trail behind it, losing strength on the way out.
    for (const front of fronts) {
      if (d > R + 0.7) break;
      const strength = 0.7 + 0.3 * (1 - clamp(front / R));
      const behind = front - d;
      let a = 0, c = hot;
      if (Math.abs(behind) < 1 && front <= R + 0.5) {
        a = Math.min(1, 1.35 * (1 - Math.abs(behind))) * strength;
        c = mix(hot, tip, a);
      }
      if (behind > 0 && behind < trail) {
        const tail = Math.pow(1 - behind / trail, 2) * 0.6 * strength * clamp(1 - (front - R) / trail);
        if (tail > a) [a, c] = [tail, hot];
      }
      if (a > alpha) [colour, alpha] = [c, a];
    }
    // The epicentre flashes as each wave leaves.
    if (d < 0.5) return [mix(tip, [255, 255, 255], 0.5), 0.75 + 0.25 * (1 - (t % EVERY) / EVERY)];
    return [colour, alpha * underText(x)];
  });
}

/** The alert: one sweep from the epicentre across the whole front, with a wide bloom, then gone. */
function burstFrame(t) {
  const ramp = RAMPS.r, hot = rgb(ramp.hot), tip = rgb(ramp.num);
  const u = clamp(t / 1.0);
  const front = (1 - Math.pow(1 - u, 2)) * 74;
  return frame(72, 16, (x, y) => {
    const behind = front - Math.hypot(x - EPI[0], y - EPI[1]);
    if (behind < -1 || behind > 20) return null;
    if (behind < 3) return [mix(hot, tip, clamp(1 - Math.abs(behind - 1) / 2)), clamp(behind + 1) * (1 - 0.3 * u)];
    return [hot, Math.pow(1 - (behind - 3) / 17, 2) * 0.8 * (1 - 0.3 * u)];
  });
}

// ---------- World map pulse ----------

const CELL = [15, 9];
const KM_PER_COL = 550;
const KM_PER_ROW = 940;

function pulseFrame(ramp, km, t) {
  const hot = rgb(ramp.hot), tip = rgb(ramp.num);
  const u = (t % EVERY) / EVERY;
  const rx = km / KM_PER_COL, ry = km / KM_PER_ROW;
  return frame(CELL[0], CELL[1], (x, y) => {
    const dx = x - 7, dy = y - 4;
    if (dx === 0 && dy === 0) return [mix(hot, tip, 1 - u), 1];
    // A soft halo on the four neighbours, brightest as the wave leaves.
    let alpha = Math.abs(dx) + Math.abs(dy) === 1 ? 0.45 * Math.pow(1 - u, 2) + 0.08 : 0;
    if (km > 0) {
      // Distance as a share of the reach: 1 is the felt edge (an ellipse, as the map's LEDs are not square on the ground).
      const d = Math.hypot(dx / Math.max(0.6, rx), dy / Math.max(0.6, ry));
      if (d <= 1.15) {
        const front = clamp(1 - Math.abs(d - u) * Math.max(1.5, rx));
        alpha = Math.max(alpha, front * (1 - u * 0.5), 0.12 * clamp(1.15 - d));
      }
    }
    return [hot, alpha];
  });
}

// ---------- Wheel glow (DESIGN.md: columns 56-67, rows 0-3, breathing) ----------

const BREATH = [1, 0.9, 0.75, 0.6, 0.5, 0.6, 0.75, 0.9];
const SHADOW = [1, 0.4, 0.18, 0.08];

function glowFrame(factor) {
  const yellow = rgb("#FFD24A");
  return frame(72, 16, (x, y) => {
    if (y > 3) return null;
    const narrow = Math.max(0, y - 1);
    const a = 56 + narrow, b = 67 - narrow;
    if (x >= a && x <= b) return [yellow, SHADOW[y] * factor];
    if (x === a - 1 || x === b + 1) return [yellow, SHADOW[y] * factor * (y === 0 ? 0.35 : 0.5)];
    return null;
  });
}

// ---------- Lock-on ----------

/** Marks start wide and close in with a strong ease-out (a response, so fast at first), hold, then fade. */
function lockFrame(t) {
  const close = 1 - Math.pow(1 - clamp(t / 0.28), 4);
  const alpha = t < 0.45 ? 1 : clamp(1 - (t - 0.45) / 0.2);
  const gap = Math.round(12 - 9 * close);
  const ink = rgb("#FFF6D6");
  return frame(72, 16, (x, y) => {
    const dx = Math.abs(x - EPI[0]), dy = Math.abs(y - EPI[1]);
    // A 2-LED tick on each side, the nearer LED brighter.
    const along = dy === 0 ? dx : dx === 0 ? dy : -1;
    if (along === gap) return [ink, alpha];
    if (along === gap + 1) return [ink, alpha * 0.45];
    return null;
  });
}

// ---------- Files ----------

function build(width, height, list) {
  const frames = [];
  const sections = [];
  for (const [name, own] of list) {
    sections.push({ name, start: frames.length, end: frames.length + own.length - 1 });
    frames.push(...own);
  }
  return { width, height, fps: FPS, colorMode: "argb8888", frames, sections };
}
const times = (seconds) => Array.from({ length: Math.round(seconds * FPS) }, (_, i) => i / FPS);

const waves = [];
for (const [key, radii] of Object.entries(WAVE_PX)) {
  for (const R of radii) waves.push([`${key}${R}`, times(EVERY).map((t) => waveFrame(RAMPS[key], R, t))]);
}
waves.push(["burst", times(1.1).map(burstFrame)]);

const pulses = [];
for (const key of Object.keys(RAMPS)) {
  for (const km of PULSE_KM) pulses.push([`${key}${km}`, times(EVERY).map((t) => pulseFrame(RAMPS[key], km, t))]);
}

const glow = [["wheel", BREATH.flatMap((f) => Array(Math.round(0.15 * FPS)).fill(0).map(() => glowFrame(f)))]];

const lock = [["in", times(0.7).map(lockFrame)]];

// ---------- Preview ----------

function png(w, h, rgba) {
  const rows = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) Buffer.from(rgba.buffer, y * w * 4, w * 4).copy(rows, y * (w * 4 + 1) + 1);
  const crc = (buf) => zlib.crc32(buf) >>> 0;
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** One row per section, six frames each, on black at 8x. */
function sheet(anim, names) {
  const S = 8, N = 6, GAP = 8;
  const W = N * (anim.width * S + GAP), H = names.length * (anim.height * S + GAP);
  const out = new Uint8Array(W * H * 4);
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  names.forEach((name, row) => {
    const s = anim.sections.find((x) => x.name === name);
    for (let n = 0; n < N; n++) {
      const f = anim.frames[s.start + Math.floor((n * (s.end - s.start + 1)) / N)];
      for (let y = 0; y < anim.height * S; y++) {
        for (let x = 0; x < anim.width * S; x++) {
          if (x % S === S - 1 || y % S === S - 1) continue;
          const o = (Math.floor(y / S) * anim.width + Math.floor(x / S)) * 4;
          const q = ((row * (anim.height * S + GAP) + y) * W + n * (anim.width * S + GAP) + x) * 4;
          for (let c = 0; c < 3; c++) out[q + c] = Math.round((f[o + c] * f[o + 3]) / 255) || 10;
        }
      }
    }
  });
  return png(W, H, out);
}

// ---------- Write ----------

fs.mkdirSync(path.join(ROOT, "src/animations"), { recursive: true });
const files = {
  waves: build(72, 16, waves),
  pulse: build(CELL[0], CELL[1], pulses),
  glow: build(72, 16, glow),
  lock: build(72, 16, lock),
};
for (const [name, anim] of Object.entries(files)) {
  const bytes = encodeAnim(anim);
  const back = decodeAnim(bytes);
  anim.frames.forEach((f, i) => {
    if (!Buffer.from(f).equals(Buffer.from(back.frames[i]))) throw new Error(`${name}: frame ${i} does not round-trip`);
  });
  fs.writeFileSync(path.join(ROOT, "src/animations", `${name}.anim`), bytes);
  console.log(`${name}.anim: ${anim.frames.length} frames, ${anim.sections.length} sections, ${bytes.length} bytes`);
}
if (process.argv.includes("--preview")) {
  fs.mkdirSync(path.join(ROOT, "previews"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "previews/waves.png"), sheet(files.waves, ["a3", "m8", "r11", "r29", "r64", "burst"]));
  fs.writeFileSync(path.join(ROOT, "previews/pulse.png"), sheet(files.pulse, ["a0", "r800", "r2500"]));
}
