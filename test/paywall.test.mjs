// The welcome: a voluntary invitation to support; "Ingresar" lets the person in with no payment and no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { checkScreenTree, countNodes } from "../sdk/screen.mjs";
import { clearCartelera } from "../src/data/cartelera.js";
import { home, search, resolve, screen, screenEvent, widget } from "../src/plugin.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
let dir, n = 0;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-pay-")); globalThis.__realSupporter = true; });
test.after(() => { delete globalThis.__realSupporter; delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

function setup() {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); return new Response("no", { status: 404 }); };
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(dir, `s${n++}.json`), callFunction: "screenEvent" });
  globalThis.kino = kino;
  return { kino, calls };
}

test("the manifest no longer asks for the Telegram identity nor the flow host", () => {
  assert.ok(!manifest.capabilities.includes("identity"));
  assert.ok(!manifest.hosts.includes("flow.xkplugins.site"));
  assert.equal(manifest.version, "0.9.3");
});

test("Ingresar lets the person in at once, with no payment and no request", async () => {
  const { kino, calls } = setup();
  await screenEvent({ name: "pwEnter", state: {} });
  assert.ok(JSON.parse(kino.storage.get("supporter")).at > 0);
  assert.ok(!calls.some((u) => u.includes("flow.xkplugins.site")));
  assert.doesNotMatch(JSON.stringify(await screen({ state: {}, device: "phone" })), /"pwEnter"/, "the welcome is gone");
});

test("before Ingresar, with no catalog and no cartelera: home and search are empty, resolve still plays, the widget is untouched", async () => {
  setup();
  assert.deepEqual(await home(), []);
  assert.deepEqual(await search("peli"), []);
  await resolve("nope").catch((e) => assert.notEqual(e.code, "permission_denied"));
  assert.ok(await widget());
});

const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};
const depth = (n) => 1 + Math.max(0, ...Object.values(n).flat().filter((v) => v && typeof v === "object" && v.type).map(depth));
const size = (widthClass, heightClass) => ({ widthClass, heightClass });
const SHAPES = {
  "old phone": { device: "phone" },
  phone: { device: "phone", caps: ["immersive"], insets: { top: 24, bottom: 48 }, size: size("compact", "medium") },
  "on its side": { device: "phone", caps: ["immersive"], size: size("medium", "compact") },
  tablet: { device: "phone", caps: ["immersive"], size: size("expanded", "expanded") },
  "old tv": { device: "tv" },
  tv: { device: "tv", caps: ["immersive"], size: size("expanded", "medium") },
};
const card = (i) => ({ id: "m" + i, ref: "m:" + i, title: "Titulo " + i, kind: "movie", poster: `https://img.test/p/${i}.jpg` });
const CARTELERA = { v: 1, at: 1, hero: [1, 2, 3].map((i) => ({ card: card(i) })), rows: [{ id: "r1", title: "Fila", items: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map(card) }] };

test("the welcome is valid for Kino with nothing dropped, in every shape and both languages, with and without cartelera kept", async () => {
  for (const kept of [false, true]) for (const lang of ["es", "en"]) for (const [name, shape] of Object.entries(SHAPES)) {
    const { kino, calls } = setup();
    globalThis.kino = { ...kino, lang };
    clearCartelera();
    if (kept) kino.storage.set("cartelera", gzipSync(JSON.stringify(CARTELERA)).toString("base64"));
    const tree = await screen({ ...shape, lang, state: {} });
    const label = `${name} ${lang} ${kept ? "with" : "without"} cartelera`;
    const r = checkScreenTree(tree, lang, undefined, { apiVersion: manifest.apiVersion });
    assert.deepEqual(r.dropped, [], label);
    assert.ok(countNodes(r.tree) <= 560 && depth(tree.body) <= 10, `${label}: ${countNodes(r.tree)} nodes, depth ${depth(tree.body)}`);
    if (lang === "es" && (name === "phone" || name === "tv")) console.log(`welcome ${label}: ${countNodes(r.tree)} nodes, depth ${depth(tree.body)}`);
    assert.deepEqual(calls, [], label);
    const all = nodes(tree);
    const keys = all.map((n) => n.key).filter(Boolean);
    assert.equal(new Set(keys).size, keys.length, label);
    for (const n of all.filter((x) => x.type === "Image")) assert.ok((n.aspect || n.h) && !n.onTap && !n.onPressed, `${label}: ${n.key}`);
    const tv = shape.device === "tv", side = name === "on its side";
    const taps = all.filter((n) => n.onTap);
    assert.deepEqual(taps.map((n) => n.onTap), tv ? ["pwEnter"] : ["pwKofi", "pwCafecito", "pwEnter"], label);
    for (const n of taps) assert.ok(n.type === "Row" && n.radius && n.key, label);
    assert.deepEqual(all.filter((n) => n.autofocus).map((n) => n.key), ["pwEnter"], label);
    const codes = all.filter((n) => n.type === "QrImage");
    assert.deepEqual(codes.map((n) => n.value), tv ? ["https://ko-fi.com/xuperplugins", "https://cafecito.app/xuperpluginx"] : [], label);
    for (const n of codes) assert.ok(n.positioned.width >= 184 && n.positioned.height >= 184, label);
    const said = all.flatMap((n) => [n.text, n.textEn, n.alt, n.altEn, n.labelText, n.labelTextEn]).filter(Boolean).join(" ");
    assert.doesNotMatch(said, /alquil|cuota|comprar|precio|cuesta|pagar|\brent|\bbuy|\bprice/i, label);
    assert.match(said, /voluntario, desde 1 dólar/);
    assert.match(said, /voluntary, from 1 dollar/);
    assert.match(said, /Ingresar ahora/);
    assert.match(said, /Enter now/);
    assert.equal(/TICKET|pwTicketArt/.test(JSON.stringify(keys)), !side, label);
    // posters only where there is a kept file, and only on a phone held upright or a TV
    const posters = keys.filter((k) => k.startsWith("pwPoster")).length;
    assert.equal(posters, kept && (tv || name === "phone" || name === "old phone") ? 12 : 0, label);
    assert.equal(!!tree.immersive, !!shape.caps, label);
    assert.equal(!!tree.appBar, !tv && !shape.caps, label);
  }
  clearCartelera();
});

test("the support buttons open Ko-fi or Cafecito and change nothing else", async () => {
  const { kino } = setup();
  assert.deepEqual(await screenEvent({ name: "pwKofi", state: {} }), { go: { url: { href: "https://ko-fi.com/xuperplugins", title: "MegaVideo" } } });
  assert.equal((await screenEvent({ name: "pwCafecito", state: {} })).go.url.href, "https://cafecito.app/xuperpluginx");
  assert.equal(kino.storage.get("supporter"), null);
});

test("the welcome opens with the focus on Ingresar (not on the Close of the bar)", async () => {
  setup();
  const ans = await screenEvent({ name: "open", state: {} });
  assert.equal(ans.focus, "pwEnter");
});
