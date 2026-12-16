// The welcome: a voluntary invitation to support; "Ingresar" lets the person in with no payment and no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { checkScreenTree } from "../sdk/screen.mjs";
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
  assert.equal(manifest.version, "0.5.36");
});

test("Ingresar lets the person in at once, with no payment and no request", async () => {
  const { kino, calls } = setup();
  await screenEvent({ name: "pwEnter", state: {} });
  assert.ok(JSON.parse(kino.storage.get("supporter")).at > 0);
  assert.ok(!calls.some((u) => u.includes("flow.xkplugins.site")));
  assert.doesNotMatch(JSON.stringify(await screen({ state: {}, device: "phone" })), /"pwEnter"/, "the welcome is gone");
});

test("before Ingresar: home and search are empty, resolve points to the screen, the widget is untouched", async () => {
  setup();
  assert.deepEqual(await home(), []);
  assert.deepEqual(await search("peli"), []);
  await assert.rejects(() => resolve("m:1"), (e) => /Abre MegaVideo desde el menú de Kino/.test(e.userMessage || e.message));
  assert.ok(await widget());
});

test("the welcome passes the SDK check, phone and TV: voluntary support, Ko-fi, Cafecito, QR on TV, and Ingresar", async () => {
  setup();
  for (const device of ["phone", "tv"]) {
    const tree = await screen({ device, state: {} });
    const bad = checkScreenTree(tree, "es");
    assert.ok(bad === undefined || bad === null || bad === true || (Array.isArray(bad) ? bad.length === 0 : !bad.error), JSON.stringify(bad));
    const s = JSON.stringify(tree);
    // TV: no Ko-fi/Cafecito buttons nor wordmark (the QR codes instead), Ingresar focused above them
    if (device === "tv") { assert.doesNotMatch(s, /"pwKofi"|"pwCafecito"|"pwMark"/); assert.ok(s.indexOf('"pwEnter"') < s.indexOf('"pwQrs"')); }
    else { assert.match(s, /"pwKofi"/); assert.match(s, /"pwCafecito"/); }
    assert.match(s, /Apoyar es voluntario/);
    assert.match(s, /"labelText":"Ingresar"/);
    assert.doesNotMatch(s, /"enabled":false/, "Ingresar is always on");
    assert.doesNotMatch(s, /Verificar aporte|Paso \d/);
    assert.equal(/QrImage/.test(s), device === "tv");
    if (device === "tv") { assert.equal((s.match(/"type":"QrImage"/g) || []).length, 2); assert.ok(!/"type":"QrImage"[^}]*"size":140/.test(s)); assert.equal((s.match(/"type":"QrImage"[^}]*"size":"medium"/g) || []).length, 2); }
  }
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
