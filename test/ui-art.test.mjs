// The small PNGs the Cine screens draw (src/ui/art.js, rendered by scripts/render-ui-art.mjs) and what they replace:
// stacked scrim boxes in the hero, muted Text numbers in the Top 10, "Ver ahora" playing a series, the hero's language line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkScreenTree } from "../sdk/screen.mjs";
import { art } from "../scripts/render-ui-art.mjs";
import { SCRIM_DOWN, SCRIM_RIGHT, NUMBERS } from "../src/ui/art.js";
import { scrimDown, scrimRight, numberArt } from "../src/ui/brand.js";
import { heroView, heroSlides, watchAction, langLine } from "../src/ui/hero.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bytes = (url) => Buffer.from(url.split(",")[1], "base64");
const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};
const ctx = { device: "phone", caps: ["immersive"], insets: { top: 30, bottom: 20, left: 0, right: 0 } };
const check = (tree) => checkScreenTree(tree, "es", undefined, { apiVersion: 35 });
const card = (i, o = {}) => ({ id: (o.kind === "series" ? "s" : "m") + i, ref: (o.kind === "series" ? "s:" : "m:") + i, title: `Titulo ${i}`, kind: o.kind || "movie", year: 2020, poster: `https://img.test/p/${i}.jpg`, backdrop: `https://img.test/b/${i}.jpg` });
const data = (items, extra = {}) => ({ at: 1, seenAt: 0, hidden: 0, genre: {}, fresh: [], rows: [{ id: "home.1", title: "Tendencias", items }], ...extra });

/** A PNG's IHDR, and whether its chunks are all there and the data inflates to the size the header says. */
function decode(buf) {
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let at = 8;
  const idat = [];
  let head = null;
  while (at < buf.length) {
    const len = buf.readUInt32BE(at), type = buf.toString("ascii", at + 4, at + 8);
    if (type === "IHDR") head = { w: buf.readUInt32BE(at + 8), h: buf.readUInt32BE(at + 12), bits: buf[at + 16], color: buf[at + 17] };
    if (type === "IDAT") idat.push(buf.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  assert.equal(at, buf.length);
  const raw = inflateSync(Buffer.concat(idat));
  assert.equal(raw.length, (Math.ceil((head.w * head.bits) / 8) + 1) * head.h);
  return head;
}

test("art: the scrims fit 2048 PNG bytes each; each number is at most 3072 data-URL characters (the whole \"data:image/png;base64,...\" string) and all together 30720; all valid PNGs", () => {
  assert.ok(bytes(SCRIM_DOWN).length <= 2048 && bytes(SCRIM_RIGHT).length <= 2048, "scrims: PNG bytes");
  let total = 0;
  for (const [url, aspect] of NUMBERS) {
    const n = url.length; // data-URL characters, as Kino counts an image's size
    assert.ok(n <= 3072, "number: " + n + " data-URL characters");
    total += n;
    const h = decode(bytes(url));
    assert.equal(aspect, `${h.w}:${h.h}`);
  }
  assert.equal(NUMBERS.length, 10);
  assert.ok(total <= 30 * 1024, "total: " + total + " data-URL characters");
  assert.deepEqual(decode(bytes(SCRIM_DOWN)), { w: 1024, h: 64, bits: 8, color: 3 });
  assert.equal(decode(bytes(SCRIM_RIGHT)).w, 64);
});

test("art: src/ui/art.js is what the script renders (run node scripts/render-ui-art.mjs after changing it)", () => {
  assert.equal(readFileSync(join(root, "src", "ui", "art.js"), "utf8").replace(/\r\n/g, "\n"), art());
});

test("brand: the scrims and the numbers 1 to 10 come from the constants; nothing outside 1..10", () => {
  assert.equal(scrimDown(), SCRIM_DOWN);
  assert.equal(scrimRight(), SCRIM_RIGHT);
  assert.equal(numberArt(10).url, NUMBERS[9][0]);
  assert.equal(numberArt(1).aspect, NUMBERS[0][1]);
  assert.equal(numberArt(0), null);
  assert.equal(numberArt(11), null);
  for (const url of [SCRIM_DOWN, SCRIM_RIGHT, ...NUMBERS.map((n) => n[0])]) assert.ok(url.length <= 200000);
});

test("hero: the scrim is one stretched picture, not stacked surface boxes; the tree is valid", () => {
  const tree = heroView(ctx, heroSlides(data([card(1), card(2)])));
  const all = nodes(tree);
  assert.ok(!all.some((n) => n.type === "Stack" && n.background === "surface"), "no stacked surface scrims");
  const scrims = all.filter((n) => n.key && n.key.startsWith("scrim-"));
  assert.equal(scrims.length, 2);
  assert.ok(scrims.every((n) => n.type === "Image" && n.url === SCRIM_DOWN && n.positioned.left === 0 && n.positioned.right === 0 && n.positioned.bottom === 0));
  assert.deepEqual(check({ type: "Scaffold", body: { type: "Column", children: [tree] } }).dropped, []);
});

test("watchAction: a movie plays; a series opens its title page by its own s: ref, with or without history (a go cannot start an e: episode)", () => {
  const m = heroSlides(data([card(1)]))[0];
  assert.deepEqual(watchAction(m), { go: { play: { ref: "m:1", kind: "movie", id: "m1", title: "Titulo 1" } } });
  const s = heroSlides(data([card(7, { kind: "series" })]))[0];
  assert.deepEqual(watchAction(s), { go: { title: { ref: "s:7", kind: "series", id: "s7", title: "Titulo 7" } } });
  const r = heroSlides(data([card(7, { kind: "series" })], { resume: { s7: [2, 5] } }))[0];
  assert.deepEqual(watchAction(r), { go: { title: { ref: "s:7", kind: "series", id: "s7", title: "Titulo 7" } } });
  const all = nodes(heroView(ctx, [s]));
  assert.ok(all.find((n) => n.key === "watch-s7").onPressed.go.title, "the button of a series with no history opens its page");
});

test("hero line: languages in the fixed order, in both languages, beside type, year and genre", () => {
  assert.equal(langLine("SEL"), "Latino · Castellano · Subtitulado");
  assert.equal(langLine("SEL", false), "Latin Spanish · Castilian · Subtitled");
  assert.equal(langLine(undefined), "");
  assert.equal(langLine("x"), "");
  const s = heroSlides(data([card(1)], { genre: { m1: 15 }, lang: { m1: "LE" } }))[0];
  assert.equal(s.sub, "Película · 2020 · Drama");
  assert.equal(s.langs, "Latino · Castellano");
  assert.equal(s.langsEn, "Latin Spanish · Castilian");
  const t = nodes(heroView(ctx, [s]));
  assert.equal(t.find((n) => n.key === "slideLangs-m1").textEn, "Latin Spanish · Castilian");
});
