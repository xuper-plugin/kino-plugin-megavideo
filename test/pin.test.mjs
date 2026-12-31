// The shortcut to MegaVideo on the phone's home screen: the window that offers it once, and the menu's tile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { homeView } from "../src/ui/home.js";
import { menuView } from "../src/ui/menu.js";
import { offerPin, withPin } from "../src/ui/pin.js";
import { screen, screenEvent } from "../src/plugin.js";
import { checkScreenAnswer, checkScreenTree } from "../sdk/screen.mjs";

const REPO = "xuper-plugin/kino-plugin-kino-resolver";
const mem = new Map();
/** A device with its catalog in (so an opening goes straight to the home). */
function fresh() {
  mem.clear();
  mem.set("seq", "1"); mem.set("listsV", "3");
  globalThis.__realPin = true;
  globalThis.kino = { lang: "es", log() {}, fetch: async () => ({ ok: false, status: 404 }), storage: { get: (k) => mem.get(k) ?? null, set: (k, v) => mem.set(k, v), remove: (k) => mem.delete(k) } };
}
const open = (o = {}) => screenEvent({ name: "open", device: "phone", state: {}, ...o });
const nodes = (n, out = []) => { if (n && typeof n === "object") { if (n.type) out.push(n); for (const v of Object.values(n)) nodes(v, out); } return out; };

test("the window comes once, on a phone, and its buttons do not go through the plugin", async () => {
  fresh();
  assert.equal((await open({ device: "tv" })).dialog, undefined, "a TV has no home screen of icons");
  const out = await open();
  assert.equal(out.dialog.title, "Agrega MegaVideo a tu pantalla de inicio");
  assert.deepEqual(checkScreenAnswer(JSON.parse(JSON.stringify(out)), "es", { apiVersion: 35 }).dropped, []);
  // An event's answer waits behind whatever is loading and Kino drops the shortcut after 5 s: the button carries it.
  const taps = nodes(out.dialog.body).filter((n) => n.onPressed).map((n) => n.onPressed);
  assert.deepEqual(taps.map((t) => [t.event, t.go]), [[undefined, { addShortcut: true }], [undefined, undefined]]);
  // Both close it, with a declared window that has to be in the tree under it.
  const off = taps[0].ui[0].open;
  for (const t of taps) assert.deepEqual(t.ui, [{ open: off }, { close: off }]);
  const ctx = { device: "phone", installed: { [REPO]: true }, state: { ...out.state, homeLoad: false } };
  const tree = await screen(ctx);
  assert.ok(nodes(tree).some((n) => n.key === off && n.type === "AlertDialog"));
  assert.deepEqual(checkScreenTree(tree, "es", undefined, { apiVersion: 35 }).dropped, []);
  assert.equal((await open()).dialog, undefined, "once");
});

test("not in the opening that just passed the welcome, nor over Telegram's, nor on the gate, nor for who answered the old card", async () => {
  fresh();
  assert.equal((await open({ tgAfterPaywall: true })).dialog, undefined);
  assert.equal(mem.has("pin1"), false, "and it still has its turn");
  const ev = { device: "phone" };
  for (const state of [{ tg: { welcome: true } }, { syncing: true }]) assert.equal(offerPin({ state }, ev).dialog, undefined);
  assert.equal(mem.has("pin1"), false);
  mem.set("pin1", "1");
  assert.equal((await open()).dialog, undefined);
});

test("the home has no card any more, and the menu can always add it (phone only)", () => {
  fresh();
  const data = { at: 1, seenAt: 0, hidden: 0, genre: {}, fresh: [], rows: [] };
  const home = homeView({ device: "phone", state: { carTried: true, worldsTried: true } }, data);
  assert.ok(!JSON.stringify(home).includes("pin-"));
  assert.equal(withPin(home, {}), home);
  const tile = (device) => nodes(menuView({ device, state: {} })).find((n) => n.key === "menu-pin");
  assert.deepEqual(tile("phone").onTap, { go: { addShortcut: true } });
  assert.equal(tile("tv"), undefined);
});
