import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createBar } from "../../../tools/mockbar/index.mjs";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(APP_DIR, "screenshots", "mock");
fs.mkdirSync(OUT_DIR, { recursive: true });

const HOUR_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_hour.geojson";
const DAY_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson";
const START = Date.parse("2026-11-30T12:00:00Z");

const quake = (id, mag, place, minutesAgo, lon, lat, depth = 10) => ({
  type: "Feature",
  id,
  properties: { mag, place, time: START - minutesAgo * 60_000 },
  geometry: { type: "Point", coordinates: [lon, lat, depth] },
});
const DAY = [
  quake("us_tokyo", 5.8, "35 km NE of Hanamaki, Japan", 12, 141.6, 39.7, 35),
  quake("ci_calif", 4.6, "10 km SW of Ridgecrest, California", 95, -117.6, 35.5, 8),
  quake("us_chile", 4.9, "60 km N of Antofagasta, Chile", 300, -70.4, -23.6, 70),
  quake("us_turk", 5.1, "12 km E of Sindirgi, Turkiye", 660, 28.3, 39.5, 12),
  quake("us_png", 4.7, "150 km NE of Kokopo, Papua New Guinea", 2880, 152.1, -4.3, 40),
  quake("us_hawaii", 4.5, "5 km S of Pahala, Hawaii", 900, -155.5, 19.2, 5),
  quake("us_india", 4.8, "40 km NW of Kathmandu, Nepal", 1200, 85.2, 27.9, 14),
];

let hourFeed = [];
const usgsNet = (hour, day) => async (url) => {
  if (url === HOUR_URL) return { status: 200, body: JSON.stringify({ features: hourFeed }) };
  if (url === DAY_URL) return { status: 200, body: JSON.stringify({ features: day }) };
  return { status: 404, body: "Not found" };
};

function save(bar, name) {
  bar.screenshot("front", path.join(OUT_DIR, `${name}-front.png`), { scale: 8 });
  bar.screenshot("back", path.join(OUT_DIR, `${name}-back.png`), { scale: 4 });
}

async function open(name, opts = {}) {
  hourFeed = opts.hour ?? [];
  const bar = createBar({ appDir: APP_DIR, net: usgsNet(opts.hour ?? [], opts.day ?? DAY), settings: opts.settings ?? {} });
  await bar.start();
  await bar.flush();
  if (opts.steps) await opts.steps(bar);
  return bar;
}

// Resting: map, then card, in the live cycle.
let bar = await open("map");
save(bar, "map");
await bar.advance(6500);
await bar.flush();
save(bar, "card");
await bar.press("back");
await bar.flush();

// Wheel: selected quake ringed on the map.
bar = await open("select", { steps: async (b) => { await b.up(); await b.flush(); } });
save(bar, "select");

// List view.
bar = await open("list", { steps: async (b) => { await b.press("ok"); await b.flush(); } });
save(bar, "list");

// Storyboard of a new M6.4 quake: flash (0-2 s), resting alert frame (2-6 s), then the map with a ripple
// (from 6 s, one frame every 300 ms for 1.2 s). Frames are drawn every 300 ms, so the steps land on those ticks.
const big = quake("us_big", 6.4, "230 km SE of Kuril Islands, Russia", 2, 152.0, 45.0);
const board = [
  ["1-flash", 0],
  ["2-alert", 2100],
  ["3-ripple0", 3900],
  ["4-ripple1", 300],
  ["5-ripple2", 300],
  ["6-ripple3", 300],
];
hourFeed = [];
bar = createBar({ appDir: APP_DIR, net: usgsNet([], DAY), settings: {} });
await bar.start();
await bar.flush();
hourFeed = [big];
await bar.advance(120_000);
await bar.flush();
for (const [name, step] of board) {
  if (step) await bar.advance(step);
  await bar.flush();
  save(bar, `storyboard-${name}`);
}

// Loading and offline.
const failing = createBar({ appDir: APP_DIR, net: async () => { throw new TypeError("socket error"); } });
await failing.start();
await failing.flush();
await failing.advance(6500);
await failing.flush();
save(failing, "offline");
await failing.press("back");
await failing.flush();

console.log(`screens written to ${OUT_DIR}`);
