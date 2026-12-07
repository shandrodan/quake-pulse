import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createBar } from "../../../tools/mockbar/index.mjs";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOUR_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_hour.geojson";
const DAY_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson";
const START = Date.parse("2026-11-30T12:00:00Z");
/** The LED and number colours of a quake of M6 or more. */
const RED_HOT = "#E5484DFF";
const RED_NUM = "#FFC4C6FF";

function quake(id, mag, place, minutesAgo, lon, lat, depth = 10) {
  return {
    type: "Feature",
    id,
    properties: { mag, place, time: START - minutesAgo * 60_000 },
    geometry: { type: "Point", coordinates: [lon, lat, depth] },
  };
}

const TOKYO = quake("us_tokyo", 5.8, "35 km NE of Hanamaki, Japan", 12, 141.6, 39.7);
const CALIF = quake("ci_calif", 4.6, "10 km SW of Ridgecrest, California", 95, -117.6, 35.5);
const CHILE = quake("us_chile", 4.9, "60 km N of Antofagasta, Chile", 300, -70.4, -23.6);

function feed(features) {
  return { type: "FeatureCollection", features };
}

/** A fake USGS: serves the two feeds from mutable fixtures, and fails when `failing` is set. */
function makeUsgs(initial = { hour: [], day: [] }) {
  const data = { hour: [...initial.hour], day: [...initial.day] };
  const state = { failing: false, calls: [] };
  const net = async (url) => {
    state.calls.push(url);
    if (state.failing) throw new TypeError("socket error");
    if (url === HOUR_URL) return { status: 200, body: JSON.stringify(feed(data.hour)) };
    if (url === DAY_URL) return { status: 200, body: JSON.stringify(feed(data.day)) };
    return { status: 404, body: "Not found" };
  };
  return { net, data, state };
}

/** The element as the screen shows it: a cleared element (transparent) counts as absent. */
function el(bar, display, id) {
  const found = bar.elements(display).find((e) => e.id === id);
  if (!found || (found.x ?? 0) <= -1000 || (found.y ?? 0) <= -1000) return undefined;
  if (found.fill_colors?.[0] === "#00000000" || found.color === "#00000000") return undefined;
  if (typeof found.data === "string" && found.data.startsWith("! XPM2\n1 1 1 1")) return undefined;
  return found;
}

const textOf = (bar, id) => el(bar, "front", id)?.text;
const sectionOf = (bar, id) => el(bar, "front", id)?.section;
const isWorld = (bar) => el(bar, "front", "bg") !== undefined && el(bar, "front", "mag") === undefined;

async function wait(bar, ms) {
  await bar.advance(ms);
  await bar.flush();
}

test("first run draws the world with a pulse on the newest quake, no alert, and Back quits", async () => {
  const usgs = makeUsgs({ hour: [TOKYO], day: [TOKYO, CALIF, CHILE] });
  const bar = createBar({ appDir: APP_DIR, settings: { min_alert_mag: "6.0" }, net: usgs.net });

  await bar.start();
  await bar.flush();
  await wait(bar, 600);
  assert.ok(usgs.state.calls.includes(HOUR_URL));
  assert.ok(usgs.state.calls.includes(DAY_URL));
  assert.ok(isWorld(bar), "the world is drawn");
  assert.equal(el(bar, "front", "w0")?.type, "animation", "the newest quake pulses");
  assert.equal(bar.leds.length, 0, "the baseline is not an alert");
  assert.equal(el(bar, "back", "B_hdr")?.text, "QUAKE PULSE");
  assert.equal(el(bar, "back", "B_r0_m")?.text, "5.8");
  assert.match(el(bar, "back", "B_felt").text, /^M5\.8 FELT UP TO ABOUT \d+ KM$/);

  await bar.press("back");
  await bar.flush();
  assert.deepEqual(bar.alive(), { listeners: 0, timers: 0, pendingFetches: 0 });
});

/** The camera: a picture alone, none of the world's pulses or marks, no number. */
const isFlying = (bar) => el(bar, "front", "bg") !== undefined && ["mag", "w0", "sel_t", "aim"].every((id) => el(bar, "front", id) === undefined);

/** Lets time pass in short steps until `ok`. */
async function until(bar, ok, what, limit = 20_000) {
  for (let t = 0; t <= limit; t += 25) {
    if (ok()) return;
    await wait(bar, 25);
  }
  assert.fail(`never: ${what}`);
}

/** Every different picture the camera draws from now until `ok`. */
async function flight(bar, ok, what) {
  const frames = [];
  await until(bar, () => {
    const data = isFlying(bar) ? el(bar, "front", "bg").data : null;
    if (data && data !== frames[frames.length - 1]) frames.push(data);
    return ok();
  }, what);
  return frames;
}

test("the live view aims, dives to the quake, shows reach and place, then pulls back out", async () => {
  const usgs = makeUsgs({ hour: [], day: [TOKYO] });
  const bar = createBar({ appDir: APP_DIR, net: usgs.net });
  await bar.start();
  await bar.flush();
  await wait(bar, 600);
  assert.ok(el(bar, "front", "w0"), "the world, with its pulse");
  assert.equal(el(bar, "front", "aim"), undefined);

  await until(bar, () => el(bar, "front", "aim") !== undefined, "the marks on the target");
  const aim = el(bar, "front", "aim");
  assert.equal(aim.section, "in");
  assert.deepEqual([aim.x + 38, aim.y + 8], [64, 4], "centred on Hanamaki's LED");

  const dive = await flight(bar, () => textOf(bar, "mag") !== undefined, "landing");
  assert.ok(dive.length >= 16, `${dive.length} frames on the way in`);
  assert.equal(textOf(bar, "mag"), "5.8");
  assert.match(textOf(bar, "sub"), /^\d+ KM$/, "how far it is felt");
  assert.match(sectionOf(bar, "wave"), /^m\d+$/, "waves in the M5 colour");
  assert.equal(sectionOf(bar, "lock"), "in", "marks close on the epicentre as the camera lands");
  assert.equal(el(bar, "front", "w0"), undefined, "the world's pulse is gone");
  const closeUp = el(bar, "front", "bg").data;
  await wait(bar, 1000);
  assert.equal(el(bar, "front", "lock"), undefined);

  await until(bar, () => textOf(bar, "sub2") !== undefined, "the card");
  assert.equal(textOf(bar, "sub"), "HANAMAKI", "the town USGS measures from");
  assert.equal(textOf(bar, "sub2"), "JAPAN");
  assert.equal(el(bar, "front", "wave"), undefined, "the waves are gone from the card");
  assert.equal(el(bar, "back", "B_where")?.text, "35 KM NE OF HANAMAKI");

  await until(bar, () => textOf(bar, "mag") === undefined, "the card leaving");
  assert.equal(el(bar, "front", "bg").data, closeUp, "the map is back before the camera moves");
  const out = await flight(bar, () => el(bar, "front", "w0") !== undefined, "the world again");
  assert.ok(out.length >= 11, `${out.length} frames on the way out`);
  assert.deepEqual(out.slice(1), dive.slice(0, 17).reverse().filter((f) => out.includes(f)), "the way in, backwards");
  assert.equal(el(bar, "front", "sub2"), undefined);
  await bar.press("back");
  await bar.flush();
});

test("the live view visits every quake of the day in turn, and a restart carries on from where it was", async () => {
  const usgs = makeUsgs({ hour: [], day: [TOKYO, CALIF, CHILE] });
  const bar = createBar({ appDir: APP_DIR, net: usgs.net });
  await bar.start();
  await bar.flush();
  const landing = async () => {
    await until(bar, () => textOf(bar, "mag") === undefined, "the world", 40_000);
    await until(bar, () => textOf(bar, "mag") !== undefined, "a close-up", 40_000);
    return textOf(bar, "mag");
  };
  assert.equal(await landing(), "5.8", "the newest first");
  assert.equal(await landing(), "4.6", "then the next");
  await bar.press("ok");
  await bar.flush();
  await bar.press("back");
  await bar.flush();
  assert.equal(await landing(), "4.9", "OK and Back do not send it back to the newest; five hours old is still visited");
  assert.equal(await landing(), "5.8", "and round again");
  await bar.press("back");
  await bar.flush();
});

test("Back from a close-up pulls the camera out to the world", async () => {
  const usgs = makeUsgs({ hour: [], day: [TOKYO, CALIF] });
  const bar = createBar({ appDir: APP_DIR, net: usgs.net });
  await bar.start();
  await bar.flush();
  await wait(bar, 600);
  await bar.up();
  await until(bar, () => textOf(bar, "mag") !== undefined, "the close-up");
  await bar.press("back");
  await bar.flush();
  const out = await flight(bar, () => el(bar, "front", "w0") !== undefined, "the world again");
  assert.ok(out.length >= 8, `${out.length} frames on the way out`);
  assert.equal(bar.alive().listeners, 1);
  await bar.press("back");
  await bar.flush();
  assert.deepEqual(bar.alive(), { listeners: 0, timers: 0, pendingFetches: 0 });
});

test("with the zoom off the world cuts straight to the close-up", async () => {
  const usgs = makeUsgs({ hour: [], day: [TOKYO] });
  const bar = createBar({ appDir: APP_DIR, net: usgs.net, settings: { zoom: false } });
  await bar.start();
  await bar.flush();
  await wait(bar, 600);
  const frames = new Set();
  for (let i = 0; i < 60; i++) {
    await wait(bar, 100);
    if (el(bar, "front", "bg")) frames.add(el(bar, "front", "bg").data);
    assert.ok(!isFlying(bar), "no camera frame");
  }
  assert.equal(frames.size, 2, "the world and the close-up");
  assert.equal(textOf(bar, "mag"), "5.8");
  assert.equal(el(bar, "front", "lock"), undefined);
  await bar.press("back");
  await bar.flush();
});

test("turning the wheel mid-flight stops the camera at once, and Back leaves no timer behind", async () => {
  const usgs = makeUsgs({ hour: [], day: [TOKYO, CALIF] });
  const bar = createBar({ appDir: APP_DIR, net: usgs.net });
  await bar.start();
  await bar.flush();
  await wait(bar, 600);
  await bar.press("start");
  await until(bar, () => isFlying(bar), "the flight");
  await wait(bar, 200);
  await bar.up();
  await bar.flush();
  assert.ok(el(bar, "front", "sel_t"), "the mark is there at once");
  const marked = el(bar, "front", "bg").data;
  await wait(bar, 600);
  assert.equal(el(bar, "front", "bg").data, marked, "no frame of the old flight lands on top");
  await bar.press("back");
  await bar.flush();
  await bar.press("back");
  await bar.flush();
  assert.deepEqual(bar.alive(), { listeners: 0, timers: 0, pendingFetches: 0 });
});

test("every draw request is small and every element is valid for the firmware", async () => {
  const usgs = makeUsgs({ hour: [TOKYO], day: [TOKYO, CALIF, CHILE] });
  const bar = createBar({ appDir: APP_DIR, net: usgs.net });
  await bar.start();
  await bar.flush();
  for (let i = 0; i < 20; i++) await wait(bar, 1000);
  const draws = bar.requests.filter((r) => r.url.includes("display/draw") && r.method === "POST");
  assert.ok(draws.length > 0);
  for (const r of draws) {
    const body = typeof r.body === "string" ? JSON.parse(r.body) : r.body;
    assert.ok(body.elements.length <= 24, `${body.elements.length} elements in one request`);
    for (const e of body.elements) {
      assert.match(e.id, /^[A-Za-z0-9_]+$/);
      if (e.type === "text") assert.ok(e.text.length > 0, "text is never empty");
      if (e.type === "xpmbitmap") {
        const [, header, ...rest] = e.data.split("\n");
        const colours = Number(header.split(" ")[2]);
        assert.ok(colours <= 32, `${colours} colours`);
        assert.equal(rest.length, colours + 16);
        for (const row of rest.slice(colours)) assert.equal(row.length, 72);
      }
      if (e.type === "rectangle") {
        assert.ok(e.width >= 1 && e.height >= 1, `${e.id} size ${e.width}x${e.height}`);
        assert.ok(Number.isInteger(e.x) && Number.isInteger(e.y), `${e.id} on whole pixels`);
        for (const c of e.fill_colors) assert.match(c, /^#[0-9A-F]{8}$/, `${e.id} colour ${c}`);
      }
    }
  }
  await bar.press("back");
  await bar.flush();
});

test("a new quake at or above the threshold sweeps the screen, blinks the LEDs, then shows reach and place", async () => {
  const usgs = makeUsgs({ hour: [TOKYO], day: [TOKYO] });
  const bar = createBar({ appDir: APP_DIR, settings: { min_alert_mag: "6.0" }, net: usgs.net });
  await bar.start();
  await bar.flush();

  usgs.data.hour = [TOKYO, quake("us_big", 6.4, "230 km SE of Kuril Islands, Russia", 2, 152.0, 45.0)];
  await wait(bar, 120_000);
  assert.ok(bar.leds.some((l) => l.color === RED_HOT), "LED blink requested at once");
  await until(bar, () => sectionOf(bar, "wave") === "burst", "the sweep");
  assert.equal(textOf(bar, "mag"), "6.4");
  assert.equal(el(bar, "front", "mag").color, RED_NUM);

  await until(bar, () => /^r\d+$/.test(sectionOf(bar, "wave") ?? ""), "the waves");
  assert.match(textOf(bar, "sub"), /KM$/);

  await until(bar, () => textOf(bar, "sub2") !== undefined, "the card");
  assert.deepEqual([textOf(bar, "sub"), textOf(bar, "sub2")], ["KURIL", "ISLANDS"], "a long town takes both lines");
  assert.equal(el(bar, "back", "B_where")?.text, "230 KM SE OF KURIL ISLANDS");

  await until(bar, () => el(bar, "front", "w0") !== undefined, "the world follows the alert");
  await bar.press("back");
  await bar.flush();
});

test("a quake below the threshold, with no location, does not alert", async () => {
  const usgs = makeUsgs({ hour: [TOKYO], day: [TOKYO] });
  const bar = createBar({ appDir: APP_DIR, settings: { min_alert_mag: "6.0", location: { mode: "auto", name: "Not set" } }, net: usgs.net });
  await bar.start();
  await bar.flush();

  usgs.data.hour = [TOKYO, quake("us_mid", 5.1, "Somewhere", 3, 10.0, 45.0)];
  await wait(bar, 120_000);
  assert.equal(bar.leds.length, 0);
  assert.notEqual(sectionOf(bar, "wave"), "burst");
  assert.ok(isWorld(bar), "the cycle restarts on the world, where the new quake pulses");
  await bar.press("back");
  await bar.flush();
});

test("near-me alert uses a fixed location; auto gives none and turns near-me off", async () => {
  const nearQuake = quake("us_near", 4.2, "5 km N of Hanamaki, Japan", 4, 141.5, 39.8);
  const fixed = makeUsgs({ hour: [], day: [] });
  const bar = createBar({
    appDir: APP_DIR,
    settings: { min_alert_mag: "7.0", location: { mode: "fixed", name: "Home", lat: 39.7, lon: 141.6 }, near_km: 300 },
    net: fixed.net,
  });
  await bar.start();
  await bar.flush();
  fixed.data.hour = [nearQuake];
  await wait(bar, 120_000);
  await until(bar, () => sectionOf(bar, "wave") === "burst", "the sweep");
  await until(bar, () => textOf(bar, "sub2") !== undefined, "the card");
  assert.equal(textOf(bar, "sub"), "HANAMAKI", "near alert names the town");
  assert.match(textOf(bar, "sub2"), /^\d+ KM AWAY$/, "and shows the distance");
  await bar.press("back");
  await bar.flush();
  assert.deepEqual(bar.alive(), { listeners: 0, timers: 0, pendingFetches: 0 });

  const auto = makeUsgs({ hour: [], day: [] });
  const bar2 = createBar({ appDir: APP_DIR, settings: { min_alert_mag: "7.0", location: { mode: "auto", name: "Not set" } }, net: auto.net });
  await bar2.start();
  await bar2.flush();
  auto.data.hour = [nearQuake];
  await wait(bar2, 120_000);
  assert.equal(bar2.leds.length, 0, "no coordinates: no near-me alert");
  assert.match(el(bar2, "back", "B_foot").text, /NEAR ME OFF/);
  await bar2.press("back");
  await bar2.flush();
});

test("the wheel lights under itself and marks a quake, then shows it close up; OK lists; Back returns", async () => {
  const usgs = makeUsgs({ hour: [], day: [TOKYO, CALIF, CHILE] });
  const bar = createBar({ appDir: APP_DIR, net: usgs.net });
  await bar.start();
  await bar.flush();

  await bar.up();
  await bar.flush();
  assert.ok(el(bar, "front", "sel_t"), "selected quake is marked on the world");
  assert.equal(sectionOf(bar, "glow"), "wheel");
  const spark = el(bar, "front", "spark").x;
  await bar.up();
  await bar.flush();
  assert.equal(el(bar, "front", "spark").x, spark + 2, "the spark moves with a turn");

  await until(bar, () => textOf(bar, "mag") !== undefined, "the close-up");
  assert.equal(textOf(bar, "mag"), "4.6", "the second newest, close up");
  assert.equal(el(bar, "front", "glow"), undefined);
  assert.equal(el(bar, "front", "sel_t"), undefined);

  await bar.press("ok");
  await bar.flush();
  assert.equal(el(bar, "front", "bg")?.type, "xpmbitmap", "list view draws bars");
  assert.equal(sectionOf(bar, "glow"), "wheel");
  assert.equal(el(bar, "front", "mag"), undefined);

  await bar.press("back");
  await bar.flush();
  await wait(bar, 300);
  assert.equal(el(bar, "front", "glow"), undefined);
  assert.ok(isWorld(bar));
  assert.equal(bar.alive().listeners, 1, "still running after a Back that only leaves a mode");

  await bar.press("back");
  await bar.flush();
  assert.deepEqual(bar.alive(), { listeners: 0, timers: 0, pendingFetches: 0 });
});

test("Start flies straight to the waves", async () => {
  const usgs = makeUsgs({ hour: [], day: [TOKYO] });
  const bar = createBar({ appDir: APP_DIR, net: usgs.net });
  await bar.start();
  await bar.flush();
  await wait(bar, 600);
  await bar.press("start");
  await bar.flush();
  assert.ok(el(bar, "front", "aim"), "at once: the marks on the target");
  await until(bar, () => /^m\d+$/.test(sectionOf(bar, "wave") ?? ""), "the waves", 4000);
  await bar.press("back");
  await bar.flush();
});

test("network failure shows OFFLINE, never a stale good state, and recovers", async () => {
  const usgs = makeUsgs({ hour: [], day: [] });
  usgs.state.failing = true;
  const bar = createBar({ appDir: APP_DIR, net: usgs.net });
  await bar.start();
  await bar.flush();
  await wait(bar, 600);
  assert.equal(textOf(bar, "sub"), "OFFLINE");
  assert.equal(el(bar, "front", "bg"), undefined, "no data: no picture");
  assert.equal(el(bar, "back", "B_st")?.text, "OFFLINE");

  usgs.state.failing = false;
  usgs.data.day = [TOKYO];
  await wait(bar, 900_000);
  assert.equal(el(bar, "back", "B_st")?.text, "LIVE");
  assert.equal(el(bar, "back", "B_r0_m")?.text, "5.8");
  await bar.press("back");
  await bar.flush();
  assert.deepEqual(bar.alive(), { listeners: 0, timers: 0, pendingFetches: 0 });
});

test("stress: 150 quakes across the date line and both crops, fast keys and two hours of refreshes", async () => {
  const many = [];
  for (let i = 0; i < 150; i++) {
    const lon = i % 7 === 0 ? (i % 2 ? 179.9 : -179.9) : ((i * 73.7) % 360) - 180;
    const lat = ((i * 37.3) % 160) - 80;
    many.push(quake(`us_${i}`, 4.5 + (i % 35) / 10, `${i} km N of Somewhere Very Long Indeed, Country`, i * 9, lon, lat, (i * 13) % 600));
  }
  const usgs = makeUsgs({ hour: many.slice(0, 20), day: many });
  const bar = createBar({ appDir: APP_DIR, settings: { min_alert_mag: "5.0" }, net: usgs.net });
  await bar.start();
  await bar.flush();
  await wait(bar, 3000);
  for (let i = 0; i < 40; i++) await bar.up();
  for (let i = 0; i < 40; i++) await bar.down();
  await bar.flush();
  for (const key of ["ok", "back", "start", "start", "start", "back", "ok", "ok"]) {
    await bar.press(key);
    await wait(bar, 150);
  }
  // New quakes arrive while it runs: alerts on top of flights on top of the tour.
  for (let minute = 0; minute < 120; minute += 2) {
    usgs.data.hour = [quake(`new_${minute}`, 5 + (minute % 30) / 10, "Somewhere", 0, minute * 3 - 180, 10), ...usgs.data.hour.slice(0, 30)];
    await wait(bar, 120_000);
  }
  const draws = bar.requests.filter((r) => r.url.includes("display/draw") && r.method === "POST");
  for (const r of draws) {
    const body = typeof r.body === "string" ? JSON.parse(r.body) : r.body;
    assert.ok(body.elements.length <= 24);
    for (const e of body.elements) if (e.type === "xpmbitmap") assert.ok(Number(e.data.split("\n")[1].split(" ")[2]) <= 32);
  }
  assert.ok(el(bar, "front", "bg") || el(bar, "front", "mag"), "still drawing");
  await bar.press("back");
  await bar.flush();
  await bar.press("back");
  await bar.flush();
  assert.deepEqual(bar.alive(), { listeners: 0, timers: 0, pendingFetches: 0 });
});
