// "La cartelera", the phone's Inicio: a hero of posters, the Top 10, the premieres by date and the file's rows
// (src/data/cartelera.js, else the plain rows: carteleraFromRows), then today's moods and categories. With neither, its loading or
// failure page. A pure view; the sizes are the drawing's, in its dp.
import { caps } from "./caps.js";
import { snap, sp, searchGo } from "./shell.js";
import { watchAction, heroSlides, trendingOf } from "./hero.js";
import { railNode, moodsNode, top10 } from "./rows.js";
import { scrimTop } from "./brand.js";
import { CLEAR, HERO_SHADE, BIG_NUMBERS, DOTS, WORDMARK_HERO } from "./art.js";
import { hiddenSet } from "../data/rows.js";

const HERO_W = 398, HERO_H = 610;
const POSTER_W = 108, POSTER_H = 162, WIDE_W = 236, WIDE_H = 134, GAP = 10;
const TOP_POSTER_W = 112, TOP_POSTER_H = 168, TOP_H = 200; // the cell's height is on Kino's size scale (the drawing's 190 and the rail's 196)
const ROW_MAX = 12, WIDE_MAX = 10; // a sideways scroll draws all it holds: these keep the screen under Kino's 600 nodes
/** On a tablet, or a phone on its side, the hero stays a phone wide, in the middle. */
const PHONE = { fill: true, alignSelf: "center", maxWidth: { medium: 480, expanded: 480 } };
const FILL = { top: 0, left: 0, right: 0, bottom: 0 };
const WEEKDAYS = [["Domingo", "Sunday"], ["Lunes", "Monday"], ["Martes", "Tuesday"], ["Miércoles", "Wednesday"], ["Jueves", "Thursday"], ["Viernes", "Friday"], ["Sábado", "Saturday"]];

const twin = (es, en, k = "text") => ({ [k]: es, [k + "En"]: en });
const titleGo = (c) => ({ go: { title: { ref: c.ref, kind: c.kind, id: c.id, title: c.title } } });
const img = (key, url, alt, aspect, extra) => ({ type: "Image", key, url, fit: "cover", aspect, alt, altEn: alt, ...extra });
const pct = (v) => `${Math.min(100, Math.round(v * 1e6) / 1e4)}%`;
/** The cards the person has not seen fail lately. */
export const shown = () => { let h; try { h = hiddenSet(); } catch { h = new Set(); } return (c) => !h.has(c.id.slice(1)); };

/** A data row's badge is a list (`badges`), the file's is one text (`badge`). */
const badged = (c) => (c.badge || !(c.badges && c.badges[0]) ? c : { ...c, badge: c.badges[0] });

/**
 * The plain rows in the file's shape, for when there is no file: the hero from the featured titles (never the history: Seguir
 * viendo is right under it), the Top 10, and Nuevos capítulos, Estrenos and the newest with their own titles. No premieres by
 * date (the rows have none) and no minimums; seen, moods and categories are drawn from the data itself.
 */
export function carteleraFromRows(data) {
  const rows = data.rows.filter((r) => r.id !== "seen");
  const pool = new Map([...data.fresh, ...trendingOf(data)].map((c) => [c.id, c]));
  const hero = heroSlides({ ...data, rows }).map((s) => {
    const c = pool.get(s.id);
    return { card: { ...c, poster: c.poster || c.backdrop }, tag: s.tag, tagEn: s.tagEn, line: s.sub, lineEn: s.subEn };
  });
  const order = (r) => (r.id === "home.4" ? 0 : r.id === "home.5" ? 1 : 2);
  const own = rows.filter((r) => r.items.length && (order(r) < 2 || !/^(home|sec|cat)[.]/.test(r.id))).sort((a, b) => order(a) - order(b));
  return { hero, top10: top10(data).map(badged), topTitle: ["Top 10 de la semana", "This week's Top 10"], dates: [],
    rows: own.map((r) => ({ id: r.id.replace(".", "_"), title: r.title, titleEn: r.titleEn || r.title, ref: r.ref, items: r.items.map(badged) })) };
}

/** The wordmark, search and menu over the top of the hero, on a dark ramp; Kino's Close stays at the corner. */
function bar(c) {
  const { top, left, right } = c.insets;
  const button = (key, icon, es, en, onPressed) => ({ type: "IconButton", key, icon, ...twin(es, en, "labelText"), ...twin(es, en, "tooltip"), onPressed });
  return [
    img("carTopShade", scrimTop(), "", `${HERO_W}:${top + 96}`, { positioned: { top: 0, left: 0, right: 0, height: top + 96 } }),
    img("carMark", WORDMARK_HERO, "MegaVideo", "239:64", { fit: "contain", positioned: { top: top + 12, left: left + 15, width: 134, height: 36 } }),
    { type: "Row", key: "carBar", positioned: { top: top + 6, right: right + 56 }, children: [
      button("searchButton", "search", "Buscar", "Search", searchGo(c)),
      button("menuButton", "more_vert", "Menú", "Menu", "nav.menu"),
    ] },
  ];
}

/** One page: the poster, the shade and, at the bottom, the tag, the title, "Ver ahora" and this page's dots. */
function page(h, i, n) {
  const c = h.card, k = c.id;
  return { type: "Stack", key: "carSlide-" + k, fill: true, onTap: titleGo(c), children: [
    img("carPage-" + k, CLEAR, "", `${HERO_W}:${HERO_H}`),
    img("carImg-" + k, c.poster, c.title, `${HERO_W}:${HERO_H}`, { positioned: FILL }),
    img("carShade-" + k, HERO_SHADE, "", `${HERO_W}:${HERO_H}`, { positioned: FILL }),
    // 16 dp under the dots: 12 here and 4 in their picture
    { type: "Column", key: "carText-" + k, crossAxisAlignment: "center", positioned: { left: 16, right: 16, bottom: n > 1 ? 12 : 16 }, children: [
      { type: "Text", key: "carTag-" + k, style: "p", bold: true, color: "secondary", textAlign: "center", ...twin(h.tag, h.tagEn) },
      { type: "Text", key: "carName-" + k, style: "h2", bold: true, textAlign: "center", maxLines: 2, padding: { top: 4, bottom: 12 }, ...twin(c.title, c.title) },
      { type: "ElevatedButton", key: "carWatch-" + k, alignSelf: "center", icon: "play", ...twin("Ver ahora", "Watch now", "labelText"), onPressed: watchAction(c) },
      // the 14 dp over the dots are in the picture itself
      ...(n > 1 ? [img("carDots-" + k, DOTS[n - 2][i], "", "120:24", { fit: "contain", h: 24, alignSelf: "center" })] : []),
    ] },
  ] };
}

function hero(c, slides) {
  const n = slides.length;
  // the pager's place is one page high: Kino's own dots fall past it
  const pages = n > 1 ? [{ type: "PageView", key: "carPages" + n, autoPlayMs: 6000, positioned: FILL, children: slides.map((h, i) => page(h, i, n)) }]
    : n ? [{ ...page(slides[0], 0, 1), positioned: FILL }] : [];
  return { type: "Stack", key: "carHero", ...PHONE, children: [
    img("carBox", CLEAR, "", `${HERO_W}:${n ? HERO_H : 120}`), ...pages, ...(c.immersive ? bar(c) : [])] };
}

/**
 * A sideways row of posters (108 x 162), or of wide cards (236 x 134) with their title under them: one Stack as wide as the whole
 * row, each card placed in it (a picture's own size is on Kino's scale, a placed one is not).
 */
function strip(c, key, items, wide = false, more = null) {
  const w = wide ? WIDE_W : POSTER_W, h = wide ? WIDE_H : POSTER_H;
  const start = 16 + c.insets.left, total = start + (items.length + (more ? 1 : 0)) * (w + GAP) - GAP + 16 + c.insets.right;
  const nodes = items.flatMap((it, i) => {
    const x = start + i * (w + GAP), id = `${key}-${it.id}`;
    const at = (top, height) => ({ top, height, left: pct(x / total), width: pct(w / total) });
    const badge = it.badge ? [{ type: "Row", key: id + "-b", background: "primary", justify: "center", crossAxisAlignment: "center",
      radius: { bottomStart: "large", bottomEnd: "large", topStart: "none", topEnd: "none" }, positioned: at(h - 24, 24), children: [
        { type: "Text", key: id + "-bt", style: "caption", bold: true, maxLines: 1, ...twin(it.badge, it.badge.replace(/^T(?=\d)/, "S")) }] }] : [];
    return [
      // the press on a box around the picture: Kino takes none on an Image
      { type: "Stack", key: id, radius: "large", onTap: titleGo(it), positioned: at(0, h), children: [
        img(id + "-i", (wide && it.backdrop) || it.poster, it.title, `${w}:${h}`, { radius: "large", positioned: FILL })] },
      ...badge,
      ...(wide ? [{ type: "Text", key: id + "-t", style: "h5", maxLines: 1, positioned: { top: h + 6, left: pct(x / total), width: pct(w / total) }, ...twin(it.title, it.title) }] : []),
    ];
  });
  // a plain row opens whole from a last box
  if (more) nodes.push({ type: "Stack", key: key + "-more", radius: "large", background: "surface", onTap: { go: { browse: more } },
    positioned: { top: 0, height: h, left: pct((start + items.length * (w + GAP)) / total), width: pct(w / total) }, children: [
      { type: "Text", key: key + "-more-t", style: "h5", textAlign: "center", positioned: { left: 8, right: 8, top: h / 2 - 12 }, ...twin("Ver más", "See more") }] });
  // What gives the Stack its size: clear pictures 160 high (on Kino's size scale; 4 more make room for the 162 of a poster), as many
  // as it takes for Kino's widest aspect, 5:1
  const parts = Math.ceil(total / 800);
  return { type: "SingleChildScrollView", key: key + "-row", direction: "horizontal", children: [{ type: "Stack", key: key + "-strip", children: [
    { type: "Row", key: key + "-size", gap: 0, padding: { bottom: 4 }, children: Array.from({ length: parts }, (_, i) => img(`${key}-box${i}`, CLEAR, "", `${total}:${160 * parts}`, { h: 160 })) },
    ...nodes,
  ] }] };
}

const heading = (c, key, es, en) => ({ type: "Text", key, style: "h3", bold: true, padding: { top: 16, bottom: 8, start: sp(16 + c.insets.left), end: sp(16 + c.insets.right) }, ...twin(es, en) });

/** The Top 10: a giant outlined number (a picture as big as its cell) behind each poster. */
function topTen(c, items, title = ["Top 10 de hoy", "Today's Top 10"]) {
  const cell = (it, i) => {
    const [url, width] = BIG_NUMBERS[i];
    const left = i === 0 ? 60 : width - TOP_POSTER_W;
    return { type: "Stack", key: "carTop-" + it.id, onTap: titleGo(it), children: [
      img("carTopN-" + it.id, url, String(i + 1), `${width}:${TOP_H}`, { h: TOP_H }),
      img("carTopP-" + it.id, it.poster, it.title, "2:3", { radius: "large", positioned: { top: 8, left, width: TOP_POSTER_W, height: TOP_POSTER_H } }),
    ] };
  };
  return [heading(c, "carTopT", ...title),
    { type: "SingleChildScrollView", key: "carTopRow", direction: "horizontal", gap: 0, padding: { start: sp(16 + c.insets.left), end: sp(16 + c.insets.right) }, children: items.map(cell) }];
}

/** "Hoy", "Ayer" or the weekday of an ISO day, against today in Bogotá (UTC-5). */
export function dayLabel(day, now = Date.now()) {
  const ago = Math.round((Date.parse(new Date(now - 5 * 3600e3).toISOString().slice(0, 10)) - Date.parse(day)) / 86400e3);
  return ago === 0 ? ["Hoy", "Today"] : ago === 1 ? ["Ayer", "Yesterday"] : WEEKDAYS[new Date(day + "T00:00:00Z").getUTCDay()];
}

function byDate(c, dates, picked) {
  const day = dates.find((d) => d.day === picked) || dates[0];
  const pill = (d) => ({ type: "Row", key: "carDay-" + d.day, radius: "full", padding: { x: 16, y: 8 }, background: d === day ? "primary" : "surface", onTap: "carDay." + d.day, children: [
    { type: "Text", key: "carDayT-" + d.day, style: "p", bold: true, ...twin(...dayLabel(d.day)) }] });
  return [heading(c, "carDatesT", "Estrenos por fecha", "Releases by date"),
    { type: "SingleChildScrollView", key: "carPills", direction: "horizontal", gap: 8, padding: { start: sp(16 + c.insets.left), end: sp(16 + c.insets.right), bottom: 12 }, children: dates.map(pill) },
    strip(c, "carDate", day.items)];
}

/** Today's categories that no row of the file already is. */
export const SAME = { "cat.1": "anime", "cat.2": "kdramas" };

/**
 * A grey block where a picture or a line of text will be, at [positioned] in its box. It needs an `h` (on Kino's scale): without
 * one Kino draws a block 80 dp high whatever its box; the box's own size is what wins.
 */
export const grey = (key, positioned, h) => ({ type: "Skeleton", key, shape: "block", h, positioned });

/** A sign over its sideways row of grey posters. */
function waitingRow(c, key, es, en) {
  const box = (i) => ({ type: "Stack", key: `${key}-${i}`, children: [img(`${key}-${i}-b`, CLEAR, "", "2:3", { h: 160 }), grey(`${key}-${i}-g`, FILL, 160)] });
  return [heading(c, key + "-t", es, en), { type: "Row", key, gap: 8, padding: { start: sp(16 + c.insets.left) }, children: [0, 1, 2].map(box) }];
}

/** With nothing to draw: the design with grey blocks while it loads; once it failed, one sentence and Retry. */
function emptyBody(c, ctx, notes, failed) {
  const head = hero(c, []);
  if (!failed) {
    // the hero's own shape: the poster, the title and "Ver ahora"
    head.children = [img("carBox", CLEAR, "", `${HERO_W}:${HERO_H}`), grey("carWaitPoster", { left: 0, right: 0, top: 0, bottom: 128 }, 480),
      grey("carWaitTitle", { left: 64, right: 64, bottom: 80, height: 24 }, 24), grey("carWaitButton", { left: 128, right: 128, bottom: 24, height: 40 }, 40), ...(c.immersive ? bar(c) : [])];
  }
  const wide = c.immersive && ctx.size && ctx.size.widthClass !== "compact";
  const { alignSelf, ...top } = head;
  return { type: "ListView", key: "home-scroll", ...(c.immersive ? { positioned: FILL } : { flex: 1 }), items: [
    wide ? { type: "Column", key: "carHeroRow", fill: true, children: [{ alignSelf, ...top }] } : top,
    ...(notes.length ? [{ type: "Column", key: "carNotes", padding: { top: 16, start: sp(16 + c.insets.left), end: sp(16 + c.insets.right) }, children: notes }] : []),
    ...(failed ? [{ type: "Column", key: "homeFailed", gap: 16, padding: 32, crossAxisAlignment: "center", children: [
      { type: "Text", key: "homeFailedText", style: "p", textAlign: "center", ...twin("No pudimos cargar la cartelera.", "We could not load what's on.") },
      { type: "ElevatedButton", key: "homeFailedRetry", icon: "refresh", ...twin("Reintentar", "Retry", "labelText"), onPressed: "homeRetry" }] }]
      : [...waitingRow(c, "carWaitTop", "Top 10 de hoy", "Today's Top 10"), ...waitingRow(c, "carWaitNew", "Estrenos", "New releases")]),
    { type: "Spacer", key: "homeEnd", h: snap(c.insets.bottom + 16) },
  ] };
}

/**
 * The body of Inicio. `data` is the home's (null while it loads); `notes`: the import's line and the invite, under the hero;
 * `tail`: what stands for the home's own rows while they are not in.
 */
export function carteleraBody(ctx, car, data, { notes = [], tail = [], failed = false } = {}) {
  const c = caps(ctx);
  if (!car) return emptyBody(c, ctx, notes, failed);
  const ok = shown();
  const state = (ctx && ctx.state) || {};
  const rows = data ? data.rows : [];
  const seen = rows.find((r) => r.id === "seen" && r.items.length);
  const best = car.top10.filter(ok);
  const dates = car.dates.map((d) => ({ day: d.day, items: d.items.filter(ok) })).filter((d) => d.items.length);
  const files = car.rows.map((r) => ({ ...r, items: r.items.filter(ok).slice(0, r.wide ? WIDE_MAX : ROW_MAX) })).filter((r) => r.items.length);
  const cats = rows.filter((r) => /^cat\./.test(r.id) && r.items.length && !files.some((f) => f.id === SAME[r.id]));
  const padded = (key, children) => ({ type: "Column", key, gap: 16, crossAxisAlignment: "stretch",
    padding: { top: 16, start: sp(16 + c.insets.left), end: sp(16 + c.insets.right) }, children });
  const under = [...(data ? [moodsNode(), ...cats.map((r) => railNode(r))] : []), ...tail];
  // a list places no item across itself: on a big screen a Column does it for the hero, which stays a phone wide
  const { alignSelf, ...top } = hero(c, car.hero.filter((h) => ok(h.card)));
  const wide = c.immersive && ctx.size && ctx.size.widthClass !== "compact";
  // a list: Kino draws only what shows. It loads four pictures at a time, first come first served: with every row drawn at once the
  // hero waited behind a hundred posters.
  return { type: "ListView", key: "home-scroll", ...(c.immersive ? { positioned: FILL } : { flex: 1 }), items: [
    wide ? { type: "Column", key: "carHeroRow", fill: true, children: [{ alignSelf, ...top }] } : top,
    ...(notes.length ? [padded("carNotes", notes)] : []),
    ...(seen ? [padded("carSeen", [railNode(seen, { wide: true })])] : []),
    ...(best.length ? topTen(c, best, car.topTitle) : []),
    ...(dates.length ? byDate(c, dates, state.carDay) : []),
    ...files.flatMap((r) => [heading(c, "carRowT-" + r.id, r.title, r.titleEn),
      strip(c, "car-" + r.id, r.items, r.wide, r.ref ? { ref: r.ref, title: r.title, titleEn: r.titleEn } : null)]),
    ...(under.length ? [padded("homeRows", under)] : []),
    { type: "Spacer", key: "homeEnd", h: snap(c.insets.bottom + 16) },
  ] };
}
