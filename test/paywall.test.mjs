// The paywall: verify() against the server's contract, the identity errors, the block outside the screen, and the screen tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { checkScreenTree } from "../sdk/screen.mjs";
import { home, search, resolve, screen, screenEvent, widget } from "../src/plugin.js";
import { verify, whoami } from "../src/paywall.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
let dir, n = 0;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-pay-")); globalThis.__realSupporter = true; });
test.after(() => { delete globalThis.__realSupporter; delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const CH = "A".repeat(32);
/** A kino whose server answers `verifyAnswer`; `env` tunes the fake Telegram account; `calls` records the POSTs. */
function setup({ verifyAnswer = json(200, { supporter: true }), env = {}, lang, callFunction = "screenEvent" } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push([String(url), init.body ? JSON.parse(init.body) : null]);
    if (String(url).endsWith("/megavideo/challenge")) return json(200, { challenge: CH });
    if (String(url).endsWith("/megavideo/verify")) return typeof verifyAnswer === "function" ? verifyAnswer() : verifyAnswer.clone();
    return new Response("no", { status: 404 });
  };
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(dir, `s${n++}.json`), callFunction, env: { ...process.env, ...env }, ...(lang ? { lang } : {}) });
  globalThis.kino = kino;
  return { kino, calls };
}
const tok = (payload) => Buffer.from(JSON.stringify(payload)).toString("base64url") + ".sig";

test("the manifest declares identity and the flow host", () => {
  assert.ok(manifest.capabilities.includes("identity"));
  assert.ok(manifest.hosts.includes("flow.xkplugins.site"));
  assert.equal(manifest.version, "0.5.6");
});

test("the first tap only asks to confirm again (no request); the second one verifies", async () => {
  const { kino, calls } = setup();
  const first = await screenEvent({ name: "pwVerify", state: { pwClicked: true } });
  assert.deepEqual(first.state, { pwAsked: true, pwMsg: "confirmAgain" });
  assert.equal(calls.length, 0, "nothing is sent on the first tap");
  assert.equal(kino.storage.get("supporter"), null);
  const second = await screenEvent({ name: "pwVerify", state: { pwClicked: true, ...first.state } });
  assert.ok(JSON.parse(kino.storage.get("supporter")).at > 0);
  assert.ok(second.toast);
});

test("a supporter answer is stored; the POST carries the attestation", async () => {
  const { kino, calls } = setup();
  const ev = await screenEvent({ name: "pwVerify", state: { pwAsked: true, pwClicked: true } });
  assert.ok(JSON.parse(kino.storage.get("supporter")).at > 0);
  assert.equal(calls[0][0], "https://flow.xkplugins.site/megavideo/challenge");
  const [, body] = calls[1];
  assert.equal(body.challenge, CH);
  for (const k of ["token", "deviceKey", "signature", "author", "codeHash"]) assert.ok(k in body, k);
  assert.ok(ev.toast);
});

test("supporter:false keeps the paywall and names the username", async () => {
  const { kino } = setup({ verifyAnswer: json(200, { supporter: false, username: "juan", code: "MV-1A2B3C" }) });
  const ev = await screenEvent({ name: "pwVerify", state: { pwAsked: true, pwClicked: true } });
  assert.equal(kino.storage.get("supporter"), null);
  assert.equal(ev.state.pwMsg, "notYet");
  const tree = await screen({ state: { ...ev.state }, device: "phone" });
  assert.match(JSON.stringify(tree), /Aún no vemos tu aporte con @juan/);
});

test("server and network failures give a clear message", async () => {
  setup({ verifyAnswer: json(429, { error: "rate_limited" }) });
  assert.equal((await screenEvent({ name: "pwVerify", state: { pwAsked: true, pwClicked: true } })).state.pwMsg, "rate_limited");
  setup({ verifyAnswer: json(401, { error: "bad_token" }) });
  assert.equal((await screenEvent({ name: "pwVerify", state: { pwAsked: true, pwClicked: true } })).state.pwMsg, "server");
  setup({ verifyAnswer: () => { throw new Error("offline"); } });
  assert.equal((await screenEvent({ name: "pwVerify", state: { pwAsked: true, pwClicked: true } })).state.pwMsg, "network");
});

test("identity errors: not_available shows the relink button, permission_denied names the switch", async () => {
  setup({ env: { KINO_IDENTITY_TG: "none" } });
  const ev = await screenEvent({ name: "pwVerify", state: { pwAsked: true, pwClicked: true } });
  assert.equal(ev.state.pwMsg, "not_available");
  const tree = await screen({ state: ev.state, device: "tv" });
  assert.match(JSON.stringify(tree), /"relinkTelegram":true/);
  setup({ env: { KINO_IDENTITY_REVOKED: "1" } });
  const d = await screenEvent({ name: "pwVerify", state: { pwAsked: true, pwClicked: true } });
  assert.equal(d.state.pwMsg, "permission_denied");
  assert.match(JSON.stringify(await screen({ state: d.state })), /Dejar que sepa mi usuario de Telegram/);
});

test("verify() outside screen/screenEvent is refused by Kino (identity only answers there)", async () => {
  setup({ callFunction: "home" });
  await assert.rejects(async () => { await verify(); }, (e) => e.code === "permission_denied"); // outside screen/screenEvent the kit refuses
});

test("open shows the username from the token's payload, else the code, else nothing", async () => {
  setup({ env: { KINO_IDENTITY_TOKEN: tok({ u: "juan", id: 5 }) } });
  const a = await screenEvent({ name: "open", state: {} });
  assert.equal(a.state.pwU, "juan");
  assert.match(a.state.pwCode, /^MV-[0-9A-F]{6}$/);
  assert.match(JSON.stringify(await screen({ state: a.state })), /@juan/);
  setup({ env: { KINO_IDENTITY_TOKEN: tok({ id: 5 }) } });
  const b = await screenEvent({ name: "open", state: {} });
  assert.equal(b.state.pwU, "");
  assert.match(JSON.stringify(await screen({ state: b.state })), /MV-[0-9A-F]{6}/);
  setup({ env: { KINO_IDENTITY_TG: "none" } });
  const c = await screenEvent({ name: "open", state: {} });
  assert.equal(c.state.pwCode, "");
  assert.match(JSON.stringify(await screen({ state: c.state })), /usuario de Telegram en el mensaje\./);
});

test("without support: home and search are empty, resolve refuses, the widget is untouched", async () => {
  setup();
  assert.deepEqual(await home(), []);
  assert.deepEqual(await search("peli"), []);
  await assert.rejects(() => resolve("m:1"), (e) => /Apoya MegaVideo para ver este título/.test(e.userMessage || e.message));
  assert.ok(await widget());
});

test("the paywall tree passes the SDK check, phone and TV, with the Ko-fi button and a QR on TV", async () => {
  setup();
  for (const device of ["phone", "tv"]) {
    const tree = await screen({ device, state: { pwU: "juan" } });
    const bad = checkScreenTree(tree, "es");
    assert.ok(bad === undefined || bad === null || bad === true || (Array.isArray(bad) ? bad.length === 0 : !bad.error), JSON.stringify(bad));
    const s = JSON.stringify(tree);
    assert.match(s, /"pwKofi"/); assert.match(s, /"pwCafecito"/);
    assert.match(s, /"key":"pwStep1Card"/); assert.match(s, /"key":"pwStep2Card"/);
    assert.match(s, /"key":"pwCheck"[^}]*"enabled":false/, "step 2 is off until step 1 is tapped");
    assert.equal(/QrImage/.test(s), device === "tv");
    if (device === "tv") { assert.match(s, /ko-fi\.com\/xuperplugins/); assert.match(s, /cafecito\.app\/xuperpluginx/); }
  }
  const on = JSON.stringify(await screen({ device: "phone", state: { pwClicked: true } }));
  assert.doesNotMatch(on, /"key":"pwCheck"[^}]*"enabled":false/, "after step 1, step 2 is on");
});

test("step 1 opens Ko-fi or Cafecito and turns step 2 on; step 2 before step 1 does nothing", async () => {
  const { calls } = setup();
  const k = await screenEvent({ name: "pwKofi", state: {} });
  assert.deepEqual(k.state, { pwClicked: true });
  assert.equal(k.go.url.href, "https://ko-fi.com/xuperplugins");
  assert.equal((await screenEvent({ name: "pwCafecito", state: {} })).go.url.href, "https://cafecito.app/xuperpluginx");
  assert.deepEqual(await screenEvent({ name: "pwVerify", state: {} }), {});
  assert.equal(calls.length, 0);
});
