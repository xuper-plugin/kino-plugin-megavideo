// The Reload button: on phone (floating and plain bar) and TV, and its event takes in what famili published since, with a toast.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { step, status } from "../src/catalog/sync.js";
import { key, release } from "./helpers.mjs";
import { shell } from "../src/ui/shell.js";
import { importingRows } from "../src/ui/home.js";
import { screenEvent, search } from "../src/plugin.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/"];
const movie = (n) => ({ i: String(n), k: "m", t: `Peli ${n}`, y: 2000, g: [15], p: [0, `${n}.jpg`], s: [[0, `m${n}`, "L8"]] });
const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-refresh-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

test("the Reload button is next to Search on phone (floating and plain bar) and on TV", () => {
  const BODY = { type: "Text", key: "b", text: "x" };
  const immersive = nodes(shell({ device: "phone", caps: ["immersive"], insets: { top: 30, bottom: 0, left: 0, right: 0 } }, { body: BODY }));
  assert.ok(immersive.some((n) => n.key === "refreshHolder") && immersive.some((n) => n.key === "refreshButton" && n.onPressed === "refreshCatalog"));
  const plain = nodes(shell({ device: "phone" }, { body: BODY }).appBar);
  assert.ok(plain.some((n) => n.key === "refreshButton" && n.icon === "refresh"));
  const tv = nodes(shell({ device: "tv" }, { body: BODY }));
  assert.ok(tv.some((n) => n.key === "nav-refresh" && n.onPressed === "refreshCatalog"));
});

test("Reload takes in a published change and says so; a second one says it is up to date", async () => {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles: [1, 2, 3].map(movie) }, { titles: 3 });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`), callFunction: "screenEvent" });
  globalThis.kino = { ...kino, secret: () => key };
  for (let n = 0; n < 20 && !status().ready; n++) await step({ key });
  assert.equal((await search("Nueva")).length, 0);
  const c = rel.put("chunk-1-6-7.json.gz.enc", { v: 1, type: "chunk", n: 1, from: 6, to: 7, pre: PRE, img: IMG, titles: [{ i: "99", k: "m", t: "Peli Nueva 99", y: 2026, g: [15], p: [0, "99.jpg"] }], servers: [["99", null, null, 0, "m99", "L8", 1]] }, { n: 1, from: 6, to: 7, sealed: false });
  const c2 = rel.put("chunk-2-8-9.json.gz.enc", { v: 1, type: "chunk", n: 2, from: 8, to: 9, pre: PRE, img: IMG, titles: [{ i: "98", k: "m", t: "Peli Nueva 98", y: 2026, g: [15], p: [0, "98.jpg"] }], servers: [["98", null, null, 0, "m98", "L8", 1]] }, { n: 2, from: 8, to: 9, sealed: false });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 9, at: "2026-12-02T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [c, c2], oldest: 6 });

  const run = async () => {
    const ask = await screenEvent({ name: "refreshCatalog", state: {} });
    assert.deepEqual(ask.dialog.buttons.map((b) => b.event || null), ["refreshNew", "refreshAll", null], "Actualizar, Recargar todo, Cancelar");
    const first = await screenEvent({ name: "refreshNew", state: {} });
    assert.equal(first.toast.role, "info");
    let state = { ...first.state }, last;
    for (let n = 0; n < 10 && state.catchUp; n++) {
      last = await screenEvent({ name: "catchUp", state }); state = { ...state, ...last.state };
      if (state.updating) sawUpdating = true;
    }
    assert.equal(state.catchUp, false);
    assert.equal(state.updating, false, "the line goes away at the end");
    return last.toast;
  };
  let sawUpdating = false;
  assert.match((await run()).text, /Catálogo actualizado/);
  assert.ok(sawUpdating, "two changes to apply: the line said Actualizando catálogo while they came in");
  assert.match(JSON.stringify(importingRows({ updating: true })), /Descargando catálogo…/, "the banner while the changes come in");
  assert.equal((await search("Nueva")).length, 2, "the new titles are there");
  sawUpdating = false;
  assert.match((await run()).text, /última versión/);
  assert.ok(!sawUpdating, "nothing new: no line");

  // Recargar todo: the gate imports the base again (the old catalog stays until the first part is in), then the chunk on top
  const all = await screenEvent({ name: "refreshAll", state: {} });
  assert.equal(all.state.syncing, true);
  let state = { ...all.state };
  for (let n = 0; n < 30 && (state.syncing || state.catchUp); n++) {
    const r = await screenEvent({ name: state.syncing ? "syncTick" : "catchUp", state });
    state = { ...state, ...r.state };
  }
  assert.equal(status().ready, true, "installed again");
  assert.equal((await search("Peli")).length, 5, "the base's 3 and the chunks' 2 new ones, once each");
});
