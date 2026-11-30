// The sealed catalog read the way the plugin will (README "Sealed files"), through the SDK's kino shim and the live release.
// The kit can never open a seal: it takes the plain key from .kino-secrets.json ({ "catalogKey": "<64 hex>" }, gitignored),
// which only exists on the machine that keeps the key. Skipped anywhere else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const secretsFile = join(root, ".kino-secrets.json");
const INDEX = "https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/index.json";

test("a sealed catalog file downloads, verifies, decrypts and unzips", { skip: !existsSync(secretsFile) && "no .kino-secrets.json here" }, async () => {
  const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
  const { kino } = createKino(manifest, { secretsFile, filesDir: join(root, ".kino-files") });
  const index = (await kino.fetch(INDEX, { timeoutMs: 30000 })).json();
  assert.equal(index.cipher, "aes-256-gcm");
  // the smallest file: a chunk when there is one, else the smallest base part
  const files = [...index.chunks, ...index.base.parts].sort((a, b) => a.bytes - b.bytes);
  const file = process.env.MV_FILE ? files.find((f) => f.name === process.env.MV_FILE) : files[0];
  const r = await kino.fetch(file.url, { timeoutMs: 120000 });
  assert.ok(r.ok, "download " + r.status);
  const body = r.base64();
  assert.equal(kino.crypto.hash("sha256", body, { inputEncoding: "base64" }), file.sha256, "sha256");
  const gz = kino.crypto.decrypt("aes-256-gcm", { key: kino.secret("catalogKey"), iv: file.iv, ivEncoding: "hex", data: body, outputEncoding: "base64" });
  const doc = JSON.parse(kino.crypto.gunzip(gz));
  assert.ok(doc.type === "base" || doc.type === "chunk");
  assert.ok(doc.titles.length > 0);
  const t = doc.titles.find((x) => x.s && x.s.length) || doc.titles.find((x) => x.e && x.e.length);
  const sv = t.s ? t.s[0] : t.e[0][2][0];
  const url = doc.pre[sv[0]][0] + sv[1];
  assert.match(url, /^https:\/\//);
  console.log(`${file.name}: ${doc.titles.length} títulos; "${t.t}" -> ${url} (${sv[2]})`);
});
