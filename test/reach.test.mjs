// The felt-reach model in src/reach.ts, and that the baked animations hold every section the app can ask for.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { decodeAnim } from "../tools/bicycle.mjs";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = fs.readFileSync(path.join(APP_DIR, "src/reach.ts"), "utf8");
const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;
const exports = {};
new Function("exports", js)(exports);
const { intensity, feltAt, reachKm, reachLabel, waveSection, pulseSection } = exports;

test("the felt reach grows with magnitude and shrinks with depth", () => {
  let last = 0;
  for (let mag = 4.5; mag <= 9; mag += 0.5) {
    const km = reachKm(mag, 10);
    assert.ok(km > last, `M${mag}: ${km} km`);
    last = km;
  }
  assert.ok(reachKm(6, 10) > reachKm(6, 150));
  assert.equal(reachKm(4.5, 600), 0, "a small deep quake is not predicted to be felt");
});

test("the reach ends where the predicted intensity reaches the felt edge", () => {
  const km = reachKm(6.5, 20);
  assert.ok(Math.abs(intensity(6.5, Math.hypot(km, 20)) - feltAt(6.5)) < 0.01);
  assert.deepEqual([feltAt(4.5), feltAt(5), feltAt(5.5), feltAt(6), feltAt(8)], [2.5, 2.5, 2.75, 3, 3]);
  // Against USGS felt reports: under 100 km at M4.5, a few hundred at M6, past 1500 at M8.
  assert.ok(reachKm(4.5, 10) > 50 && reachKm(4.5, 10) < 100);
  assert.ok(reachKm(6, 10) > 200 && reachKm(6, 10) < 400);
  assert.ok(reachKm(8, 10) > 1500 && reachKm(8, 10) < 3000);
  assert.equal(reachLabel(0), "FAINT");
  assert.equal(reachLabel(243), "240 KM");
  assert.equal(reachLabel(1132), "1150 KM");
});

test("every section the app can name is in the animation files", () => {
  const names = (file) => new Set(decodeAnim(new Uint8Array(fs.readFileSync(path.join(APP_DIR, "src/animations", file)))).sections.map((s) => s.name));
  const waves = names("waves.anim");
  const pulses = names("pulse.anim");
  for (let mag = 2.5; mag <= 9.5; mag += 0.1) {
    for (const depth of [0, 10, 35, 70, 150, 300, 700]) {
      assert.ok(waves.has(waveSection(mag, depth)), `waves ${waveSection(mag, depth)}`);
      assert.ok(pulses.has(pulseSection(mag, depth)), `pulse ${pulseSection(mag, depth)}`);
    }
  }
  assert.ok(waves.has("burst"));
  assert.ok(names("glow.anim").has("wheel"));
  assert.ok(names("lock.anim").has("in"), "the marks that close on the epicentre as the camera lands");
});
