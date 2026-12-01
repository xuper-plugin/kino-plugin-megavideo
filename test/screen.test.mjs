// MegaVideo's screen around the standard one (src/std): the resolver gate, the catalog gate (sync's step), the tabs; and the
// setup and the settings status.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { key, release } from "./helpers.mjs";
import { screen, screenEvent, setupStatus, setupRun, settingsStatus, section } from "../src/plugin.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const RESOLVER = "xuper-plugin/kino-plugin-kino-resolver";
const installed = { [RESOLVER]: true };
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/"];
const movie = (n) => ({ i: String(n), k: "m", t: `Peli ${n}`, y: 2000, g: "Drama", p: [0, `${n}.jpg`], s: [[0, `m${n}`, "L8"]] });
const serie = (n) => ({ i: String(n), k: "s", t: `Serie ${n}`, y: 2010, g: "Drama", p: [0, `${n}.jpg`], e: [[1, 1, [[0, `s${n}`, "L8"]]]] });
const TITLES = [...Array.from({ length: 9 }, (_, n) => movie(n + 1)), serie(10), serie(11)];

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-screen-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

/** A kino with the release published but nothing downloaded; `lang` es by default. */
function fresh({ lang, broken = false } = {}) {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles: TITLES }, { titles: TITLES.length });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const fetchImpl = broken ? async () => new Response("no", { status: 500 }) : rel.fetchImpl;
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`), ...(lang ? { lang } : {}) });
  globalThis.kino = { ...kino, secret: () => key };
  return { rel };
}

const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};
const main = { name: "main", params: {} };
const open = (state = {}) => screenEvent({ name: "open", state, route: main, device: "phone" });
/** Runs the gate's timer until the catalog is ready; returns the last state. */
async function tickUntilReady(state) {
  for (let n = 0; n < 200; n++) {
    const r = await screenEvent({ name: "syncTick", state, route: main, device: "phone" });
    state = { ...state, ...r.state };
    if (!state.syncing) return { state, ticks: n + 1 };
  }
  assert.fail("never ready");
}

test("without the resolver: std's install gate first, whatever the catalog state", async () => {
  fresh();
  const all = nodes(await screen({ state: { ready: true, syncing: true }, device: "phone", installed: { [RESOLVER]: false } }));
  assert.ok(all.some((n) => n.onPressed && n.onPressed.go && n.onPressed.go.installPlugin));
});

test("with the resolver and no catalog: `open` starts the preparation by itself, the gate shows its progress", async () => {
  fresh();
  const r = await open();
  assert.equal(r.state.ready, true);
  assert.equal(r.state.syncing, true);
  const tree = await screen({ state: { ...r.state, progress: 0.4 }, device: "phone", installed, route: main });
  const all = nodes(tree);
  const bar = all.find((n) => n.type === "LinearProgressIndicator");
  assert.ok(bar && bar.value === 0.4);
  assert.equal(bar.labelText, "Preparando el catálogo… 40 %");
  assert.equal(bar.labelTextEn, "Preparing the catalog… 40 %");
  assert.ok(JSON.stringify(tree).includes('"event":"syncTick"'), "the timer ticks syncTick");
});

test("the timer's ticks advance the preparation until the tabs show", async () => {
  fresh();
  let state = (await open()).state;
  const first = await screenEvent({ name: "syncTick", state, route: main, device: "phone" });
  assert.ok(first.state && typeof first.state.progress === "number", "a tick reports progress");
  const { state: end } = await tickUntilReady(state);
  assert.equal(end.syncing, false);
  assert.equal(end.ready, true);
  const all = nodes(await screen({ state: end, device: "phone", installed, route: main }));
  assert.ok(!all.some((n) => n.type === "LinearProgressIndicator"), "no gate");
  assert.ok(all.some((n) => n.type === "Text" && n.text === "MegaVideo"), "the bar's name");
});

test("with the catalog ready, `open` loads the tab rows from it (movies, then series on its tab)", async () => {
  fresh();
  const { state } = await tickUntilReady((await open()).state);
  const r = await open();
  assert.equal(r.state.ready, true);
  assert.ok(!r.state.syncing);
  const sec = await section();
  assert.ok(sec.rows.length > 0, "section answers the first tab's content, not empty");
});

test("a failed preparation offers Retry; Retry starts it again", async () => {
  fresh({ broken: true });
  let state = (await open()).state;
  const r = await screenEvent({ name: "syncTick", state, route: main, device: "phone" });
  assert.equal(r.state.syncing, false);
  assert.equal(r.state.syncFailed, true);
  const all = nodes(await screen({ state: { ...state, ...r.state }, device: "phone", installed, route: main }));
  assert.ok(all.some((n) => n.onPressed === "download"));
  const again = await screenEvent({ name: "download", state: { ...state, ...r.state }, route: main });
  assert.equal(again.state.syncing, true);
  assert.equal(again.state.syncFailed, false);
});

test("setupStatus: not ready with its text until the catalog is there, then ready; setupRun goes up to 1", async () => {
  fresh();
  const s0 = await setupStatus();
  assert.equal(s0.ready, false);
  assert.equal(s0.label, "Catálogo sin preparar");
  let last = -1, r;
  for (let n = 0; n < 200; n++) {
    r = await setupRun();
    assert.ok(r.progress >= last - 1e-9 && r.progress <= 1, "progress " + r.progress);
    last = r.progress;
    if (r.done) break;
    assert.equal(typeof r.label, "string");
    const s = await setupStatus();
    assert.equal(s.ready, false);
    assert.ok(typeof s.label === "string" && s.label.length);
  }
  assert.equal(r.done, true);
  assert.equal(r.progress, 1);
  assert.deepEqual(await setupStatus(), { ready: true });
});

test("setupRun with the release unreachable throws a readable error", async () => {
  fresh({ broken: true });
  await assert.rejects(setupRun(), (e) => typeof e.userMessage === "string" && e.userMessage.length > 0);
});

test("settingsStatus indexStatus: how many movies and series", async () => {
  fresh();
  await tickUntilReady((await open()).state);
  assert.deepEqual(await settingsStatus("indexStatus"), { text: "9 películas, 2 series", textEn: "9 movies, 2 series" });
});

test("the manifest has its own theme and color", () => {
  assert.match(manifest.color, /^#[0-9A-Fa-f]{6}$/);
  for (const k of ["accent", "onAccent", "background", "surface", "highlight"]) assert.match(manifest.theme[k], /^#[0-9A-Fa-f]{6}$/);
});
