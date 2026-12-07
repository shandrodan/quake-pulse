// The camera's pictures: valid bitmaps from the world to the close-up, and the world view is its first one.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cache = {};
function load(name) {
  if (cache[name]) return cache[name];
  const js = ts.transpileModule(fs.readFileSync(path.join(APP_DIR, "src", `${name}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", js)(mod, mod.exports, (r) => load(r.replace("./", "")));
  return (cache[name] = mod.exports);
}
const { cameraXpm, worldLand } = load("camera");

/** The picture as 1152 colours, "" where off. */
function pixels(xpm) {
  const [signature, header, ...rest] = xpm.split("\n");
  assert.equal(signature, "! XPM2");
  const colours = Number(header.split(" ")[2]);
  assert.ok(colours <= 32, `${colours} colours`);
  const palette = Object.fromEntries(rest.slice(0, colours).map((l) => [l[0], l.split(" ")[2] === "none" ? "" : l.split(" ")[2]]));
  const rows = rest.slice(colours);
  assert.equal(rows.length, 16);
  return rows.flatMap((row) => {
    assert.equal(row.length, 72);
    return [...row].map((c) => {
      assert.ok(c in palette, `"${c}" is in the palette`);
      return palette[c];
    });
  });
}

/** Places that stretch it: the date line, both crops of the world, open ocean. */
const PLACES = [[142.4, 39.7], [-69, -26], [179.9, -17], [-179.9, 52], [20, 78], [-60, -62], [-140, 0], [0, 0]];
const DAY = PLACES.map(([lon, lat]) => ({ lon, lat, mag: 6.2 }));

test("every picture on the way is a valid bitmap, with many quakes on it", () => {
  for (const [lon, lat] of PLACES) for (const e of [0.01, 0.2, 0.5, 0.8, 1]) pixels(cameraXpm(lon, lat, 6.2, e, DAY));
});

test("the close-up has the quake at its centre, and the same every time", () => {
  const xpm = cameraXpm(142.4, 39.7, 7.1, 1);
  const at = pixels(xpm);
  assert.equal(at[8 * 72 + 38], "#FFC4C6");
  assert.ok(at.some((c, i) => c && i !== 8 * 72 + 38), "with land around it");
  assert.equal(cameraXpm(142.4, 39.7, 7.1, 1), xpm);
});

test("the flight takes off from the world view without the land shifting", () => {
  const world = worldLand();
  const first = pixels(cameraXpm(-69, -26, 5, 0));
  let different = 0;
  for (let i = 0; i < 1152; i++) if (world[i] !== first[i]) different++;
  assert.ok(different <= 5, `${different} LEDs differ: only the quake's own cross`);
});
