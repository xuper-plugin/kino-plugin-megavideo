// Renders the small PNG pictures the Cine screens draw as data: images (Kino has no gradient, and no outlined text):
//   SCRIM_DOWN   1024 x 64   vertical ramp, transparent at the top to #0B0A10 at the bottom (phone hero, TV rows)
//   SCRIM_TOP    1024 x 64     vertical ramp, #0B0A10 (0.88) at the top to transparent at the bottom (TV: behind the top nav)
//   SCRIM_RIGHT  64 x 256    horizontal ramp, #0B0A10 at the left to transparent at the right (TV backdrop)
//   NUMBERS      "1" to "10" outlined digits (outline #6E6690, fill #0B0A10), for the Top 10
// Node built-ins only (zlib). Run `node scripts/render-ui-art.mjs` to rewrite src/ui/art.js; the test compares it with this output.
// The scrims are wide (or tall) on purpose: Kino's Image has `cover` and `contain` but no stretch, and a ramp whose lines are all
// the same looks the same however `cover` crops it, so it fills any box.
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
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

/** The outlined digits of [text] ("1" to "10") as `{ url, aspect }`. */
function number(text) {
  const segs = [];
  [...text].forEach((ch, i) => { for (const line of GLYPH[ch]) for (let k = 1; k < line.length; k++) segs.push([[line[k - 1][0] + i * ADVANCE, line[k - 1][1]], [line[k][0] + i * ADVANCE, line[k][1]]]); });
  const w = Math.ceil((40 + (text.length - 1) * ADVANCE + 2 * PAD) * S), h = Math.ceil((80 + 2 * PAD) * S);
  const q = (v) => Math.round(Math.max(0, Math.min(1, v)) * 4); // quarters: the edge's anti-aliasing in 5 steps
  const cell = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const ux = (x + 0.5) / S - PAD, uy = (y + 0.5) / S - PAD;
    let d = Infinity;
    for (const [a, b] of segs) d = Math.min(d, dist(ux, uy, a, b));
    cell[y * w + x] = q((R - d) * S + 0.5) * 5 + q((R + O - d) * S + 0.5);
  }
  const used = [...new Set(cell)].sort((a, b) => a - b);
  const palette = used.map((c) => {
    const f = Math.floor(c / 5) / 4, o = (c % 5) / 4;
    const a = f + (1 - f) * o;
    if (a === 0) return [0, 0, 0, 0];
    return [0, 1, 2].map((k) => Math.round((BG[k] * f + OUTLINE[k] * o * (1 - f)) / a)).concat(Math.round(a * 255));
  });
  return { url: dataUrl(png(w, h, palette, (x, y) => used.indexOf(cell[y * w + x]))), aspect: `${w}:${h}` };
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
    "",
  ].join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "ui", "art.js"), art());
}
