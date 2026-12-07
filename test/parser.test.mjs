// Tests the streaming feed parser and the text fitting from src/main.ts, against a real 4.5_day USGS sample.
// The section is transpiled from the source here, so the test runs exactly the code the app ships.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import * as busy from "@busy-app/busy-lib";
import { small } from "@busy-app/busy-lib/fonts";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = fs.readFileSync(path.join(APP_DIR, "src/main.ts"), "utf8");
const begin = src.indexOf("// ---------- Feed parser");
const end = src.indexOf("/** Great-circle distance");
assert.ok(begin > 0 && end > begin, "parser section markers found in src/main.ts");
const js = ts.transpileModule(src.slice(begin, end), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None },
}).outputText;
const api = new Function(`${js}\nreturn { readFeed, parseFeature, fitSmall, fitWords, widthSmall, regionName, placeParts, deaccent, SMALL_ADV };`)();

const fixtureText = fs.readFileSync(path.join(APP_DIR, "test/fixtures/usgs-4.5_day.geojson"), "utf8");
const fixture = JSON.parse(fixtureText);

/** A reader that hands out the bytes in chunks of the given size, as the firmware's body reader does. */
function chunkedReader(text, size) {
  const bytes = Buffer.from(text, "utf8");
  let at = 0;
  return {
    async read() {
      if (at >= bytes.length) return { done: true, value: undefined };
      const value = new Uint8Array(bytes.subarray(at, at + size));
      at += size;
      return { done: false, value };
    },
  };
}

async function collect(reader) {
  const out = [];
  await api.readFeed(reader, (q) => out.push(q));
  return out;
}

test("the fixture is about 9 KB, as the brief says", () => {
  assert.ok(fixtureText.length > 8000 && fixtureText.length < 11000, `size ${fixtureText.length}`);
});

for (const size of [1, 3, 7, 64, 500, 2048, 100000]) {
  test(`streams every feature in ${size}-byte chunks with the same fields as JSON.parse`, async () => {
    const quakes = await collect(chunkedReader(fixtureText, size));
    assert.equal(quakes.length, fixture.features.length);
    fixture.features.forEach((f, i) => {
      const q = quakes[i];
      assert.equal(q.id, f.id);
      assert.equal(q.mag, f.properties.mag);
      assert.equal(q.time, f.properties.time);
      assert.equal(q.lon, f.geometry.coordinates[0]);
      assert.equal(q.lat, f.geometry.coordinates[1]);
      assert.equal(q.depth, f.geometry.coordinates[2]);
      assert.equal(q.region, api.regionName(f.properties.place));
    });
  });
}

test("the region is the last comma part, capitals, ASCII", () => {
  assert.equal(api.regionName("35 km NE of Hanamaki, Japan"), "JAPAN");
  assert.equal(api.regionName("249 km ESE of Tadine, New Caledonia"), "NEW CALEDONIA");
  assert.equal(api.regionName("Somewhere Ünïcode"), "SOMEWHERE ?N?CODE");
});

test("a stalled body (a string from the firmware) is an error, not a partial list", async () => {
  const reader = {
    calls: 0,
    async read() {
      this.calls += 1;
      if (this.calls === 1) return { done: false, value: new Uint8Array(Buffer.from(fixtureText.slice(0, 500))) };
      return { done: true, value: "Inactivity timeout" };
    },
  };
  await assert.rejects(api.readFeed(reader, () => {}), /Inactivity timeout/);
});

test("the small-font table matches busy-lib's textWidth", () => {
  busy.registerFontMaps(small);
  for (let c = 32; c < 127; c++) {
    const ch = String.fromCharCode(c);
    assert.equal(api.SMALL_ADV[c - 32], busy.textWidth(ch, "small"), `advance of ${JSON.stringify(ch)}`);
  }
});

test("fitSmall cuts a place so the real font fits the space", async () => {
  busy.registerFontMaps(small);
  const quakes = await collect(chunkedReader(fixtureText, 4096));
  for (const q of quakes) {
    for (const max of [40, 66]) {
      const cut = api.fitSmall(q.region, max);
      assert.ok(busy.textWidth(cut, "small") <= max, `${cut} is ${busy.textWidth(cut, "small")} px, max ${max}`);
      assert.ok(q.region.startsWith(cut));
    }
  }
  const long = "NEW CALEDONIA, A VERY LONG REGION NAME";
  assert.equal(api.fitSmall(long, 40), long.slice(0, api.fitSmall(long, 40).length));
  assert.ok(busy.textWidth(api.fitSmall(long, 40), "small") <= 40);
  assert.ok(api.fitSmall(long, 40).length < long.length);
});

test("fitWords cuts at whole words: TIMOR LESTE in 40 px is TIMOR, not TIMOR LES", () => {
  busy.registerFontMaps(small);
  assert.ok(busy.textWidth("TIMOR LESTE", "small") > 40, "the full name does not fit");
  assert.equal(api.fitWords("TIMOR LESTE", 40), "TIMOR");
  assert.equal(api.fitWords("NEW CALEDONIA", 40), "NEW");
  assert.equal(api.fitWords("JAPAN", 40), "JAPAN", "a name that fits is kept whole");
  assert.equal(api.fitWords("TIMOR LESTE", 200), "TIMOR LESTE");
});

test("fitWords cuts a first word that does not fit alone, and never exceeds the width", async () => {
  busy.registerFontMaps(small);
  const long = "ANTOFAGASTAANTOFAGASTA";
  const cut = api.fitWords(long, 20);
  assert.ok(cut.length > 0 && long.startsWith(cut));
  assert.equal(cut, api.fitSmall(long, 20));
  assert.ok(busy.textWidth(cut, "small") <= 20);
  const quakes = await collect(chunkedReader(fixtureText, 4096));
  for (const q of quakes) {
    for (const max of [40, 66]) {
      const out = api.fitWords(q.region, max);
      assert.ok(busy.textWidth(out, "small") <= max, out);
      const firstWord = q.region.split(" ")[0];
      const cutFirstWord = busy.textWidth(firstWord, "small") > max && out === api.fitSmall(firstWord, max);
      assert.ok(q.region === out || q.region.startsWith(out + " ") || cutFirstWord, `${out} is whole words of ${q.region}`);
    }
  }
});

test("the exact place: the town and how far it is from the epicentre", () => {
  assert.deepEqual(api.placeParts("35 km NE of Hanamaki, Japan"), { town: "HANAMAKI", off: "35 KM NE" });
  assert.deepEqual(api.placeParts("2 km ESE of Tarragona, Philippines"), { town: "TARRAGONA", off: "2 KM ESE" });
  assert.deepEqual(api.placeParts("D'Entrecasteaux Islands region"), { town: "", off: "" });
});

test("accented letters, read byte by byte from the feed, become plain letters", () => {
  const bytes = (s) => Buffer.from(s, "utf8").toString("latin1");
  assert.equal(api.deaccent(bytes("12 km E of S\u0131nd\u0131rg\u0131, T\u00fcrkiye")), "12 km E of Sindirgi, Turkiye");
  assert.equal(api.deaccent(bytes("D\u00fczce, Copiap\u00f3, \u014cfunato")), "Duzce, Copiapo, Ofunato");
});
