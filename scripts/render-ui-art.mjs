// Renders the small PNG pictures the Cine screens draw as data: images (Kino has no gradient, and no outlined text):
//   SCRIM_DOWN   1024 x 64   vertical ramp, transparent at the top to #0B0A10 at the bottom (phone hero, TV rows)
//   SCRIM_TOP    1024 x 64     vertical ramp, #0B0A10 (0.88) at the top to transparent at the bottom (TV: behind the top nav)
//   SCRIM_RIGHT  64 x 256    horizontal ramp, #0B0A10 at the left to transparent at the right (TV backdrop)
//   NUMBERS      "1" to "10" outlined digits (outline #6E6690, fill #0B0A10), for the Top 10
// and for La cartelera (the phone's Inicio): HERO_SHADE (398 x 610 ramp), CLEAR (one transparent pixel), BIG_NUMBERS (each a
// whole Top 10 cell, outline #8d71ff), DOTS (the hero's page dots) and WORDMARK_HERO (brand.js's wordmark, VIDEO in #a894ff);
// for its TV screen also TV_SHADE, TV_GLOW and TV_BACK_SHADE.
// Node built-ins only (zlib). Run `node scripts/render-ui-art.mjs` to rewrite src/ui/art.js; the test compares it with this output.
// The scrims are wide (or tall) on purpose: Kino's Image has `cover` and `contain` but no stretch, and a ramp whose lines are all
// the same looks the same however `cover` crops it, so it fills any box.
import { deflateSync, inflateSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const BG = [0x0b, 0x0a, 0x10];
const OUTLINE = [0x6e, 0x66, 0x90];

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, "ascii");
  const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
};

/** An indexed PNG: `palette` = [[r,g,b,a], ...], `pixel(x, y)` = its index. 1, 2, 4 or 8 bits per pixel by the palette's size. */
function png(w, h, palette, pixel) {
  const bits = palette.length <= 2 ? 1 : palette.length <= 4 ? 2 : palette.length <= 16 ? 4 : 8;
  const stride = Math.ceil((w * bits) / 8);
  const raw = Buffer.alloc((stride + 1) * h);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const line = Buffer.alloc(stride);
    for (let x = 0; x < w; x++) {
      const v = pixel(x, y);
      if (bits === 8) line[x] = v;
      else { const at = x * bits; line[at >> 3] |= v << (8 - bits - (at & 7)); }
    }
    // filter "Up" when the line equals the one above (a run of zeros deflates to almost nothing), else "None"
    const same = y > 0 && line.equals(prev);
    raw[y * (stride + 1)] = same ? 2 : 0;
    if (!same) line.copy(raw, y * (stride + 1) + 1);
    prev = line;
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = bits; ihdr[9] = 3;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr),
    chunk("PLTE", Buffer.from(palette.flatMap((c) => [c[0], c[1], c[2]]))), chunk("tRNS", Buffer.from(palette.map((c) => c[3]))),
    chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
const dataUrl = (buf) => "data:image/png;base64," + buf.toString("base64");

/** A ramp of alpha over `stops` ([[position 0..1, alpha 0..1], ...]) in colour BG. `across`: along x (else along y). */
function ramp(w, h, stops, across) {
  const at = (t) => {
    for (let i = 1; i < stops.length; i++) if (t <= stops[i][0]) { const [a, p] = stops[i - 1], [b, q] = stops[i]; return p + ((q - p) * (t - a)) / (b - a || 1); }
    return stops[stops.length - 1][1];
  };
  const n = across ? w : h;
  const alphas = Array.from({ length: n }, (_, i) => Math.round(at(n === 1 ? 0 : i / (n - 1)) * 255));
  const levels = [...new Set(alphas)].sort((a, b) => a - b);
  return png(w, h, levels.map((a) => [...BG, a]), (x, y) => levels.indexOf(alphas[across ? x : y]));
}

// ---- the digits: strokes (centre lines in a 40 x 80 box) thickened to a rounded stroke, with an outline around ----
const R = 8; // half the stroke
const O = 3; // outline width
const S = 1.9; // pixels per unit
const PAD = R + O + 1;
const ADVANCE = 62; // from one digit to the next
const arc = (cx, cy, rx, ry, a0, a1, n = 24) => Array.from({ length: n + 1 }, (_, i) => { const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180; return [cx + rx * Math.cos(a), cy - ry * Math.sin(a)]; });
const flip = (pts) => pts.map(([x, y]) => [40 - x, 80 - y]);
const SIX = [...arc(20, 58, 20, 58, 60, 180), ...arc(20, 58, 20, 22, 180, 540)];
const GLYPH = {
  0: [arc(20, 40, 20, 40, 0, 360, 40)],
  1: [[[24, 0], [24, 80]], [[24, 0], [6, 16]]],
  2: [[...arc(20, 22, 20, 22, 160, -35), [0, 80], [40, 80]]],
  3: [arc(20, 20, 17, 20, 150, -90), arc(20, 60, 20, 20, 90, -150)],
  4: [[[30, 80], [30, 0], [0, 56], [40, 56]]],
  5: [[[36, 2], [6, 2], [4, 36], ...arc(20, 58, 20, 22, 125, -150)]],
  6: [SIX],
  7: [[[0, 2], [40, 2], [14, 80]]],
  8: [arc(20, 20, 16, 18, 90, 450, 32), arc(20, 58, 20, 22, 90, 450, 32)],
  9: [flip(SIX)],
};
const dist = (px, py, [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

/** A w x h PNG of the strokes [segs] thickened to R with an outline [o] units wide; `unit(x, y)`: a pixel in units, [s] pixels per unit. */
function outlined(w, h, segs, unit, s, o, outline) {
  const q = (v) => Math.round(Math.max(0, Math.min(1, v)) * 4); // quarters: the edge's anti-aliasing in 5 steps
  const cell = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [ux, uy] = unit(x + 0.5, y + 0.5);
    let d = Infinity;
    for (const [a, b] of segs) d = Math.min(d, dist(ux, uy, a, b));
    cell[y * w + x] = q((R - d) * s + 0.5) * 5 + q((R + o - d) * s + 0.5);
  }
  const used = [...new Set(cell)].sort((a, b) => a - b);
  const palette = used.map((c) => {
    const f = Math.floor(c / 5) / 4, edge = (c % 5) / 4;
    const a = f + (1 - f) * edge;
    if (a === 0) return [0, 0, 0, 0];
    return [0, 1, 2].map((k) => Math.round((BG[k] * f + outline[k] * edge * (1 - f)) / a)).concat(Math.round(a * 255));
  });
  return dataUrl(png(w, h, palette, (x, y) => used.indexOf(cell[y * w + x])));
}
const segments = (lines, dx) => lines.flatMap((line) => line.slice(1).map((p, k) => [[line[k][0] + dx, line[k][1]], [p[0] + dx, p[1]]]));

/** The outlined digits of [text] ("1" to "10") as `{ url, aspect }`. */
function number(text) {
  const segs = [...text].flatMap((ch, i) => segments(GLYPH[ch], i * ADVANCE));
  const w = Math.ceil((40 + (text.length - 1) * ADVANCE + 2 * PAD) * S), h = Math.ceil((80 + 2 * PAD) * S);
  return { url: outlined(w, h, segs, (x, y) => [x / S - PAD, y / S - PAD], S, O, OUTLINE), aspect: `${w}:${h}` };
}

// ---- La cartelera ----

const BIG_OUTLINE = [0x8d, 0x71, 0xff];
const BIG_O = 2.4; // 3 dp
const BIG_U = 126 / (80 + 2 * (R + BIG_O)); // dp per unit: the drawing's digit is 126 dp high
const BIG_K = 2; // pixels per dp
/** The wider digits of the big numbers; "1" gets a longer flag, to reach its poster as the drawing's does. */
const bigGlyph = (ch) => (ch === "1" ? [[[34, 0], [34, 80]], [[34, 0], [4, 20]]] : GLYPH[ch].map((line) => line.map(([x, y]) => [x * 1.25, y])));
/** A whole Top 10 cell, [width dp, 200]: the number where the drawing has it, the rest clear (the poster goes over it). */
function bigNumber(text) {
  const width = text === "1" ? 172 : text === "10" ? 248 : 184;
  const segs = [...text].flatMap((ch, i) => segments(bigGlyph(ch), i * 52));
  const left = text === "1" ? 4 : 8, top = 40; // of the digit's visible edge, in the cell
  const unit = (x, y) => [(x / BIG_K - left) / BIG_U - R - BIG_O, (y / BIG_K - top) / BIG_U - R - BIG_O];
  return [outlined(width * BIG_K, 200 * BIG_K, segs, unit, BIG_U * BIG_K, BIG_O, BIG_OUTLINE), width];
}

/** The dots under the hero's button, 120 x 24 dp (the dots at 14..20): page [at] of [n] is 22 x 6 in #a894ff, the others 6 x 6 white at 40 %. */
function dots(n, at) {
  const K = 3, w = 120 * K, h = 24 * K;
  const shapes = [];
  let x = (120 - (22 + 12 * (n - 1))) / 2;
  for (let i = 0; i < n; i++) { const len = i === at ? 22 : 6; shapes.push([x, len, i === at]); x += len + 6; }
  const palette = [[0, 0, 0, 0], ...[1, 2, 3, 4].map((l) => [0xa8, 0x94, 0xff, Math.round((l * 255) / 4)]), ...[1, 2, 3, 4].map((l) => [255, 255, 255, l * 25])];
  return dataUrl(png(w, h, palette, (px, py) => {
    const ux = (px + 0.5) / K, uy = (py + 0.5) / K;
    for (const [left, len, on] of shapes) {
      const d = dist(ux, uy, [left + 3, 17], [left + len - 3, 17]);
      const level = Math.round(Math.max(0, Math.min(1, (3 - d) * K + 0.5)) * 4);
      if (level) return on ? level : 4 + level;
    }
    return 0;
  }));
}

/** brand.js's wordmark (an 8-bit RGBA PNG) with its purple letters in #a894ff. */
function wordmarkHero() {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "ui", "brand.js"), "utf8");
  const buf = Buffer.from(/const WORDMARK = "data:image\/png;base64,([^"]+)"/.exec(src)[1], "base64");
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20), stride = w * 4;
  const idat = [];
  for (let at = 8; at < buf.length; at += 12 + buf.readUInt32BE(at)) if (buf.toString("ascii", at + 4, at + 8) === "IDAT") idat.push(buf.subarray(at + 8, at + 8 + buf.readUInt32BE(at)));
  const raw = inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(stride * h);
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < h; y++) for (let x = 0; x < stride; x++) {
    const filter = raw[y * (stride + 1)], at = y * stride + x;
    const a = x >= 4 ? px[at - 4] : 0, b = y ? px[at - stride] : 0, c = y && x >= 4 ? px[at - stride - 4] : 0;
    px[at] = raw[y * (stride + 1) + 1 + x] + [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
  }
  // a purple pixel (red well under white) moves to the lighter purple by how purple it was
  for (let at = 0; at < px.length; at += 4) {
    const t = Math.max(0, Math.min(1, (255 - px[at]) / (255 - 0x6b)));
    if (t > 0) [0xa8, 0x94, 0xff].forEach((v, k) => { px[at + k] = Math.round(255 + t * (v - 255)); });
  }
  const lines = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) px.copy(lines, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return dataUrl(Buffer.concat([buf.subarray(0, 8), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(lines, { level: 9 })), chunk("IEND", Buffer.alloc(0))]));
}

// ---- La cartelera on the TV (960 x 540 dp) ----

/** The hero's page (960 x 384): the drawing's left-to-right ramp and its ramp to the page at the bottom, in one picture. */
function tvShade() {
  const at = (t, stops) => { for (let i = 1; i < stops.length; i++) if (t <= stops[i][0]) { const [a, p] = stops[i - 1], [b, q] = stops[i]; return p + ((q - p) * (t - a)) / (b - a || 1); } return stops[stops.length - 1][1]; };
  const L = 40; // alpha steps
  return dataUrl(png(160, 64, Array.from({ length: L + 1 }, (_, i) => [...BG, Math.round((i * 255) / L)]), (x, y) => {
    const side = at(x / 159, [[0, 0.95], [0.05, 0.95], [0.6, 0.4], [1, 0]]);
    const down = at(y / 63, [[0, 0], [0.5, 0], [0.97, 1], [1, 1]]);
    return Math.round((1 - (1 - side) * (1 - down)) * L);
  }));
}

/**
 * The ring and glow of the hero's poster (206 x 309 dp at 40,40 of a 286 x 352 canvas, 1 px a dp; cut under the hero's edge):
 * 2 dp of #a894ff, a purple glow of 46 dp over a black shadow of 40 dp. Clear under the poster.
 */
function tvGlow() {
  const R16 = 16, W = 206, H = 309;
  const fade = (d, k) => k * Math.max(0, 1 - d / 40) ** 2; // gone at the canvas edge
  const PURPLE = [0x6b, 0x47, 0xf5], A = 12, M = 4; // alpha steps, black-to-purple steps
  const palette = [[0, 0, 0, 0], [0xa8, 0x94, 0xff, 255]];
  for (let m = 0; m <= M; m++) for (let a = 1; a <= A; a++) palette.push([...PURPLE.map((v) => Math.round((v * m) / M)), Math.round((a * 255) / A)]);
  return dataUrl(png(286, 352, palette, (x, y) => {
    const qx = Math.abs(x + 0.5 - (40 + W / 2)) - (W / 2 - R16), qy = Math.abs(y + 0.5 - (40 + H / 2)) - (H / 2 - R16);
    const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - R16;
    if (d <= 0) return 0;
    if (d <= 2) return 1;
    const p = fade(d - 2, 0.67), b = fade(d, 0.6) * (1 - p), a = p + b;
    const q = Math.round(Math.min(1, a) * A);
    return q ? 2 + Math.round((p / a) * M) * A + q - 1 : 0;
  }));
}

/** What src/ui/art.js holds. */
export function art() {
  const scrimDown = dataUrl(ramp(1024, 64, [[0, 0], [0.7, 1], [1, 1]], false));
  const scrimTop = dataUrl(ramp(1024, 64, [[0, 0.88], [0.55, 0.6], [1, 0]], false));
  const scrimRight = dataUrl(ramp(64, 256, [[0, 1], [0.38, 0.85], [0.7, 0], [1, 0]], true));
  const numbers = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"].map(number);
  return [
    "// Generated by scripts/render-ui-art.mjs (node scripts/render-ui-art.mjs). Do not edit by hand.",
    "// Kino draws no gradient and no outlined text: these are the small PNGs the Cine screens use instead (see brand.js).",
    `export const SCRIM_DOWN = ${JSON.stringify(scrimDown)};`,
    `export const SCRIM_TOP = ${JSON.stringify(scrimTop)};`,
    `export const SCRIM_RIGHT = ${JSON.stringify(scrimRight)};`,
    "export const NUMBERS = [",
    ...numbers.map((n) => `  [${JSON.stringify(n.url)}, ${JSON.stringify(n.aspect)}],`),
    "];",
    `export const CLEAR = ${JSON.stringify(dataUrl(png(1, 1, [[0, 0, 0, 0]], () => 0)))};`,
    `export const HERO_SHADE = ${JSON.stringify(dataUrl(ramp(199, 305, [[0, 0], [0.45, 0], [0.97, 1], [1, 1]], false)))};`,
    `export const WORDMARK_HERO = ${JSON.stringify(wordmarkHero())};`,
    `export const TV_SHADE = ${JSON.stringify(tvShade())};`,
    `export const TV_GLOW = ${JSON.stringify(tvGlow())};`,
    // the fixed backdrop's ramp (960 x 540): solid where the hero ends (384 dp), so the two meet with no line
    `export const TV_BACK_SHADE = ${JSON.stringify(dataUrl(ramp(240, 135, [[0, 0], [0.5, 0], [0.71, 1], [0.85, 0.5], [1, 0]], false)))};`,
    "export const BIG_NUMBERS = [",
    ...Array.from({ length: 10 }, (_, i) => `  ${JSON.stringify(bigNumber(String(i + 1)))},`),
    "];",
    "export const DOTS = [",
    ...[2, 3, 4, 5].map((n) => `  ${JSON.stringify(Array.from({ length: n }, (_, i) => dots(n, i)))},`),
    "];",
    "",
  ].join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "ui", "art.js"), art());
}
