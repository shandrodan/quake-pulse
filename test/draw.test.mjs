// Tests the draw sender from src/main.ts: a 409 (screen busy) waits and logs once; other refusals log once per status;
// the next success logs once. mockbar cannot fake a draw status, so the section is transpiled and run with a fake poster.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = fs.readFileSync(path.join(APP_DIR, "src/main.ts"), "utf8");
const begin = src.indexOf("// ---------- Draw ----------");
const end = src.indexOf("// ---------- Feed parser");
assert.ok(begin > 0 && end > begin, "draw section markers found in src/main.ts");
const js = ts.transpileModule(src.slice(begin, end), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None },
}).outputText;
const { sendFrame } = new Function(`${js}\nreturn { sendFrame };`)();

/** A poster that answers from a script of statuses; the last one repeats. */
function poster(statuses, bodies = []) {
  let i = 0;
  return async (body) => {
    bodies.push(body);
    const status = statuses[Math.min(i, statuses.length - 1)];
    i += 1;
    return { status, text: async () => `reply ${status}` };
  };
}

test("a busy screen (409) waits without an error flood, then a full frame is sent", async () => {
  const logs = [];
  const state = { busy: false, reported: [] };
  const batches = ["b0", "b1", "b2"];
  const sent = [];
  // Three busy answers, then the screen frees up.
  const post = poster([409, 409, 409, 200, 200, 200, 200], sent);
  const log = (line) => logs.push(line);

  for (let tick = 0; tick < 3; tick++) {
    assert.equal(await sendFrame(batches, post, state, log), false, "refused while busy");
  }
  assert.equal(logs.length, 1, "one line when the screen goes busy");
  assert.match(logs[0], /busy/);

  // The screen is free: the whole frame goes out, every batch.
  const before = sent.length;
  assert.equal(await sendFrame(batches, post, state, log), true);
  assert.equal(sent.length - before, 3, "every batch of the frame is resent");
  assert.equal(logs.length, 2, "one line when drawing works again");
  assert.match(logs[1], /free again/);
  assert.equal(state.busy, false);
});

test("a refusal other than 409 is logged once per status, with the code and the text", async () => {
  const logs = [];
  const state = { busy: false, reported: [] };
  const post = poster([400]);
  for (let tick = 0; tick < 5; tick++) await sendFrame(["b0"], post, state, (l) => logs.push(l));
  assert.equal(logs.length, 1);
  assert.match(logs[0], /400 reply 400/);
});

test("a network error is logged once, not per frame", async () => {
  const logs = [];
  const state = { busy: false, reported: [] };
  const post = async () => {
    throw new TypeError("socket error");
  };
  for (let tick = 0; tick < 4; tick++) await sendFrame(["b0"], post, state, (l) => logs.push(l));
  assert.equal(logs.length, 1);
  assert.match(logs[0], /socket error/);
});

test("a refused batch stops the frame: later batches are not sent", async () => {
  const state = { busy: false, reported: [] };
  const sent = [];
  const post = poster([200, 409], sent);
  const ok = await sendFrame(["b0", "b1", "b2"], post, state, () => {});
  assert.equal(ok, false);
  assert.equal(sent.length, 2, "b0 accepted, b1 refused, b2 not sent");
});
