// famili: the Home a phone with no catalog yet paints at once (README "famili's Home"). It runs the plugin's own import and
// loadHome through the kit's kino on the whole live catalog, as a new install with no history would read it, and writes the home
// data gzipped; megavideo-home-publish.sh uploads it to the `catalog` release as home-screen.json.gz.
//   node scripts/gen-home.mjs <out.json.gz> <file holding the catalog key in hex>
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { createKino } from "../sdk/kino-shim.mjs";
import { ensureFresh, step, status } from "../src/catalog/sync.js";
import { loadHome, resetHome } from "../src/data/home.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The home data of the whole catalog (the release `fetchImpl` serves), read in Spanish with no history. */
export async function generate({ key, fetchImpl = globalThis.fetch, maxSteps = 100000 }) {
  const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
  const { kino } = createKino(manifest, { fetchImpl, lang: "es-CO", catalogFreeBytes: 1e12 });
  globalThis.kino = { ...kino, secret: () => key, log: () => {} };
  resetHome();
  await ensureFresh({ force: true, key });
  for (let n = 0; n < maxSteps && !status().ready; n++) await step({ key });
  if (!status().ready) throw new Error("the catalog did not finish importing");
  const d = await loadHome();
  if (!d.rows.some((r) => r.items.length)) throw new Error("the home has no rows");
  return d;
}

if (process.argv[1] && process.argv[1].endsWith("gen-home.mjs")) {
  const [out, keyFile] = process.argv.slice(2);
  if (!out || !keyFile) { console.error("usage: node scripts/gen-home.mjs <out.json.gz> <key file>"); process.exit(2); }
  const t0 = Date.now();
  const d = await generate({ key: readFileSync(keyFile, "utf8").trim() });
  const text = JSON.stringify(d);
  writeFileSync(out, gzipSync(text));
  console.log(`${new Date().toISOString()} home: ${d.rows.filter((r) => r.items.length).length} rows, ${status().titles} titles, ${text.length} chars, ${Math.round((Date.now() - t0) / 1000)} s`);
}
