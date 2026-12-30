// The "add MegaVideo to your home screen" card: phone only, once, at the top of the home; Add pins the shortcut.
import { test } from "node:test";
import assert from "node:assert/strict";
import { homeView } from "../src/ui/home.js";
import { sectionTree, clearTreeCache } from "../src/ui/section.js";
import { screenEvent } from "../src/plugin.js";

const mem = new Map();
globalThis.kino = { storage: { get: (k) => (mem.has(k) ? mem.get(k) : null), set: (k, v) => mem.set(k, v) }, log() {} };
const data = { at: 1, seenAt: 0, hidden: 0, genre: {}, fresh: [], rows: [] };
const has = (t) => JSON.stringify(t).includes('"home-pin"');
const underImport = (t) => JSON.stringify(t).indexOf('"importing"') >= 0 && JSON.stringify(t).indexOf('"importing"') < JSON.stringify(t).indexOf('"home-pin"');

test("pin card: phone shows it once at the top, TV never", () => {
  mem.clear();
  const t = homeView({ device: "phone", state: { carTried: true } }, data);
  assert.equal(JSON.stringify(t).split('"home-pin"').length - 1, 1);
  assert.ok(underImport(homeView({ device: "phone", state: { carTried: true, importing: true } }, data)));
  assert.equal(has(homeView({ device: "tv", state: { carTried: true } }, data)), false);
  assert.equal(has(homeView({ device: "phone", state: { carTried: true } }, data, { section: "kind.m" })), false);
});

test("pin card: not while a homeTick is due or with no data yet (Kino would drop the shortcut of a tap queued behind it)", () => {
  mem.clear();
  assert.equal(has(homeView({ device: "phone", state: { carTried: true, homeLoad: true } }, data)), false);
  assert.equal(has(homeView({ device: "phone", state: { carTried: true, homeLogo: true } }, data)), false);
  assert.equal(has(homeView({ device: "phone", state: { carTried: true } }, null)), false);
  assert.equal(has(homeView({ device: "phone", state: { carTried: true } }, data)), true);
});

test("pinYes answers go.addShortcut and the card is gone next draw (cache cleared)", async () => {
  mem.clear();
  clearTreeCache();
  const ctx = { device: "phone", state: { carTried: true } };
  assert.ok(has(sectionTree(ctx, data, "home")));
  const r = await screenEvent({ name: "pinYes", state: {} });
  assert.deepEqual(r, { state: { pinDone: 1 }, go: { addShortcut: true } });
  assert.equal(mem.get("pin1"), "1");
  assert.equal(has(sectionTree(ctx, data, "home")), false);
});

test("pinNo answers a state patch without go and the card is gone", async () => {
  mem.clear();
  clearTreeCache();
  const ctx = { device: "phone", state: { carTried: true } };
  assert.ok(has(sectionTree(ctx, data, "home")));
  const r = await screenEvent({ name: "pinNo", state: {} });
  assert.deepEqual(r, { state: { pinDone: 1 } });
  assert.equal(has(sectionTree(ctx, data, "home")), false);
});
