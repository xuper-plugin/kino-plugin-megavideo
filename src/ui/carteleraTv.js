// "La cartelera" on the TV: a fixed, faint backdrop and, over it, one page that scrolls: the hero (the section bar inside it),
// Seguir viendo, the Top 10, the premieres by date, the file's rows, today's moods and categories. A pure view; the sizes are
// the drawing's, in its 960 x 540 dp. Focus is the point: every stop is a box with its own stable key, and what opens a page
// puts the focus back on that key.
import { caps } from "./caps.js";
import { searchGo } from "./shell.js";
import { sectionRoot, importingRows } from "./home.js";
import { lineOf, watchAction } from "./hero.js";
import { moodTiles } from "./rows.js";
import { dayLabel, shown, SAME } from "./cartelera.js";
import { scrimDown } from "./brand.js";
import { CLEAR, BIG_NUMBERS, DOTS, WORDMARK_HERO, TV_SHADE, TV_GLOW, TV_BACK_SHADE } from "./art.js";
import { nameOf } from "../genres.js";

const W = 960, HERO_H = 384, SIDE = 48;
const POSTER_W = 104, POSTER_H = 156, WIDE_W = 214, WIDE_H = 120;
// every row draws all it holds: these keep the screen under Kino's 600 nodes
const ROW_MAX = 8, WIDE_MAX = 5, SEEN_MAX = 5, CAT_MAX = 5, DAY_MAX = 5, DAYS_MAX = 5;
const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FILL = { top: 0, left: 0, right: 0, bottom: 0 };

const twin = (es, en, k = "text") => ({ [k]: es, [k + "En"]: en });
const pct = (v) => `${Math.min(100, Math.round(v * 1e6) / 1e4)}%`;
const cut = (s) => (s.length > 80 ? s.slice(0, 79) + "…" : s); // Kino's tooltip limit
const slug = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, "_");
const img = (key, url, alt, aspect, extra) => ({ type: "Image", key, url, fit: "cover", aspect, alt, altEn: alt, ...extra });
const label = (key, es, en, extra) => ({ type: "Text", key, style: "caption", bold: true, maxLines: 1, ...twin(es, en), ...extra });
/** A press that opens a page: the focus is put on the pressed box first, so coming back lands on it. */
const open = (key, go) => ({ ui: [{ focus: key }], go });
const titleGo = (c) => ({ title: { ref: c.ref, kind: c.kind, id: c.id, title: c.title } });

/** What the faint backdrop and the hint say of a card. */
function about(data, c) {
  const l = lineOf(data, c);
  const extra = c.badge || (c.badges && c.badges[0]);
  const sub = [l.sub, extra].filter(Boolean).join(" · "), subEn = [l.subEn, extra && extra.replace(/^T(?=\d)/, "S")].filter(Boolean).join(" · ");
  return { focusData: { ...(c.backdrop ? { backdrop: c.backdrop } : {}), title: c.title, titleEn: c.title, subtitle: sub, subtitleEn: subEn },
    tooltip: cut(`${c.title} · ${sub}`), tooltipEn: cut(`${c.title} · ${subEn}`) };
}

/** A focusable box of exactly the picture: the poster alone, or the wide picture with its name on a ramp. */
function card(data, key, c, positioned, wide = false) {
  const art = (wide ? c.backdrop || c.poster : c.poster || c.backdrop) || CLEAR;
  const radius = wide ? "large" : "medium";
  return { type: "Stack", key, radius, positioned, onTap: open(key, titleGo(c)), ...about(data, c), children: [
    img(key + "-i", art, c.title, wide ? `${WIDE_W}:${WIDE_H}` : `${POSTER_W}:${POSTER_H}`, { radius, positioned: FILL }),
    ...(wide ? [
      img(key + "-s", scrimDown(), "", `${WIDE_W}:72`, { radius, positioned: { left: 0, right: 0, bottom: 0, height: 72 } }),
      label(key + "-t", c.title, c.title, { positioned: { left: 13, right: 13, bottom: 9 } }),
    ] : []),
  ] };
}

/**
 * A sideways row: one Stack [total] dp wide with its pieces placed in it (a picture's own size is on Kino's scale, a placed one
 * is not). Clear pictures [h] high give it its size, as many as Kino's widest aspect (5:1) takes; [pad] adds under them.
 */
function strip(key, total, h, pad, pieces) {
  const parts = Math.ceil(total / (5 * h));
  return { type: "SingleChildScrollView", key: key + "-row", direction: "horizontal", children: [{ type: "Stack", key: key + "-strip", children: [
    { type: "Row", key: key + "-size", gap: 0, ...(pad ? { padding: { bottom: pad } } : {}), children: Array.from({ length: parts }, (_, i) => img(`${key}-box${i}`, CLEAR, "", `${total}:${h * parts}`, { h })) },
    ...pieces,
  ] }] };
}
/** Where a piece goes in a strip [total] wide. */
const at = (total, x, width, top, height) => ({ top, height, left: pct(x / total), width: pct(width / total) });

/** A strip of cards of one shape. */
function cards(data, prefix, items, wide = false) {
  const w = wide ? WIDE_W : POSTER_W, gap = wide ? 12 : 8;
  const total = SIDE * 2 + items.length * (w + gap) - gap;
  return strip(prefix, total, wide ? WIDE_H : 160, 0, items.map((c, i) => card(data, `${prefix}-${c.id}`, c, at(total, SIDE + i * (w + gap), w, 0, wide ? WIDE_H : POSTER_H), wide)));
}

const heading = (key, es, en) => ({ type: "Text", key, style: "h4", bold: true, padding: { top: 8, bottom: 4, start: SIDE, end: SIDE }, ...twin(es, en) });

/** The section bar, inside the hero so it scrolls away with it: the wordmark left, the sections as text right. */
function bar(c) {
  const search = searchGo(c);
  const items = [
    ["search", 548, 58, "Buscar", "Search", typeof search === "string" ? search : open("tvNav-search", search.go)],
    ["home", 612, 50, "Inicio", "Home", "nav.home"],
    ["movies", 668, 71, "Películas", "Movies", "nav.kind.m"],
    ["series", 745, 53, "Series", "Series", "nav.kind.s"],
    ["anime", 804, 57, "Anime", "Anime", "nav.cat.1"],
    ["menu", 867, 53, "Menú", "Menu", "nav.menu"],
  ];
  return [
    img("tvMark", WORDMARK_HERO, "MegaVideo", "239:64", { fit: "contain", positioned: at(W, 46, 140, 19, 36) }),
    { type: "Row", key: "tvNavLine", background: "primary", positioned: at(W, 620, 34, 50, 3) },
    ...items.map(([id, x, width, es, en, onTap]) => ({ type: "Row", key: "tvNav-" + id, radius: "medium", justify: "center", crossAxisAlignment: "center",
      positioned: at(W, x, width, 21, 28), onTap, children: [label("tvNav-" + id + "-t", es, en, id === "home" ? {} : { opacity: 0.7 })] })),
  ];
}

/** One page of the hero: its backdrop, its words and two buttons on the left, its poster and the next two's on the right. */
function page(data, slides, i) {
  const h = slides[i], c = h.card, k = c.id, n = slides.length;
  const langs = lineOf(data, c);
  const focusData = about(data, c).focusData;
  const button = (key, x, width, background, es, en, go, extra) => ({ type: "Row", key, radius: "full", background, gap: 4, justify: "center", crossAxisAlignment: "center",
    positioned: at(W, x, width, 284, 40), onTap: open(key, go), focusData, ...extra,
    children: [label(key + "-t", es, en)] });
  // the next two peek behind, the far one first
  const peek = [[2, 834, 112, 150, 225, 0.4], [1, 752, 96, 172, 258, 0.7]].filter(([d]) => d < n).map(([d, x, top, width, height, opacity]) =>
    img(`tvPeek${d}-${k}`, slides[(i + d) % n].card.poster, "", "2:3", { radius: "medium", opacity, positioned: at(W, x, width, top, height) }));
  return { type: "Stack", key: "tvSlide-" + k, children: [
    img("tvPage-" + k, CLEAR, "", `${W}:${HERO_H}`),
    img("tvBack-" + k, c.backdrop || c.poster, "", `${W}:${HERO_H}`, { opacity: 0.55, positioned: FILL }),
    img("tvShade-" + k, TV_SHADE, "", `${W}:${HERO_H}`, { positioned: FILL }),
    // anchored by its foot: a title of one line sits on the line about it, not apart from it
    { type: "Column", key: "tvText-" + k, gap: 4, positioned: { left: pct(SIDE / W), width: pct(470 / W), bottom: 116 }, children: [
      label("tvTag-" + k, h.tag, h.tagEn, { color: "muted" }),
      { type: "Text", key: "tvName-" + k, style: "h1", bold: true, maxLines: 2, ...twin(c.title, c.title) },
      { type: "Text", key: "tvLine-" + k, style: "caption", maxLines: 1, ...twin([h.line, langs.langs].filter(Boolean).join(" · "), [h.lineEn, langs.langsEn].filter(Boolean).join(" · ")) },
    ] },
    button("tvWatch-" + k, SIDE, 136, "primary", "\u25b6\ufe0e Ver ahora", "\u25b6\ufe0e Watch now", watchAction(c).go, i === 0 ? { autofocus: true } : {}),
    button("tvInfo-" + k, 200, 167, "surfaceVariant", "Más información", "More info", titleGo(c)),
    // the dots' picture is centred in 120 dp: moved left so the first dot starts at 48
    ...(n > 1 ? [img("tvDots-" + k, DOTS[n - 2][i], "", "120:24", { positioned: at(W, SIDE - (120 - 22 - 12 * (n - 1)) / 2, 120, 330, 24) })] : []),
    ...peek,
    img("tvGlow-" + k, TV_GLOW, "", "286:352", { positioned: at(W, 560, 286, 32, 352) }),
    img("tvPoster-" + k, c.poster, c.title, "2:3", { radius: "large", positioned: at(W, 600, 206, 72, 309) }),
  ] };
}

function hero(c, data, slides) {
  const n = slides.length;
  // the pager's place is one page high: Kino's own dots fall past it. No autoPlayMs: with a remote nothing moves on its own.
  const pages = n > 1 ? [{ type: "PageView", key: "tvPages" + n, positioned: FILL, children: slides.map((_, i) => page(data, slides, i)) }]
    : n ? [{ ...page(data, slides, 0), positioned: FILL }] : [];
  return { type: "Stack", key: "tvHero", children: [img("tvBox", CLEAR, "", `${W}:${n ? HERO_H : 80}`), ...pages, ...bar(c)] };
}

/** The Top 10: the giant outlined number (the phone's picture, smaller) behind each poster; the poster alone takes the focus. */
function top10(data, items) {
  const K = 6 / 7, STEP = 158, FIRST = 84;
  const x = (i) => FIRST + i * STEP + (i === 9 ? 54 : 0); // "10" is wider: its poster moves along
  const total = x(items.length - 1) + POSTER_W - 4 + SIDE;
  const pieces = items.map((c, i) => {
    const [url, width] = BIG_NUMBERS[i];
    const lead = i === 0 ? 60 : width - 112; // where the phone's cell has its poster
    return img("tvTopN-" + c.id, url, String(i + 1), `${width}:200`, { positioned: at(total, x(i) - lead * K, width * K, 0, 166) });
  });
  const posters = items.map((c, i) => card(data, "tvTop-" + c.id, c, at(total, x(i), 100, 20, 150)));
  return [heading("tvTopT", "Top 10 de hoy", "Today's Top 10"), strip("tvTop", total, 160, 16, [...pieces, ...posters])];
}

/** The premieres: one group a day, side by side in one row, each under its own header. */
function byDate(data, dates) {
  let x = SIDE;
  const boxes = dates.flatMap((d) => {
    const width = d.items.length * (POSTER_W + 8) + 4;
    const [es, en] = dayLabel(d.day);
    const [, m, day] = d.day.split("-").map(Number);
    const left = x;
    x += width + 12;
    return [
      [[left, width, 0, 30], { type: "Row", key: "tvDay-" + d.day, radius: "medium", background: es === "Hoy" ? "primary" : "surfaceVariant", justify: "center", crossAxisAlignment: "center",
        children: [label("tvDayT-" + d.day, `${es} · ${day} ${MONTHS[m - 1]}`, `${en} · ${MONTHS_EN[m - 1]} ${day}`)] }],
      ...d.items.map((c, i) => [[left + 2 + i * (POSTER_W + 8), POSTER_W, 40, POSTER_H], card(data, "tvDate-" + c.id, c)]),
    ];
  });
  const total = x - 12 + SIDE;
  return [heading("tvDatesT", "Estrenos por fecha", "Releases by date"),
    strip("tvDate", total, 200, 0, boxes.map(([box, node]) => ({ ...node, positioned: at(total, ...box) })))];
}

/** A row of plain boxes (moods) that Kino sizes itself. */
const moods = () => [heading("tvMoodsT", "¿Qué te provoca?", "What are you in the mood for?"),
  { type: "SingleChildScrollView", key: "tvMoods", direction: "horizontal", gap: 8, padding: { start: SIDE, end: SIDE }, children: moodTiles().map((m) => {
    const key = "tvMood-" + m.code;
    return { type: "Row", key, w: 160, h: 80, radius: "medium", background: "surfaceVariant", justify: "center", crossAxisAlignment: "center",
      onTap: open(key, { browse: { ref: "browse:g:a:" + m.code, title: nameOf(m.code, true), titleEn: nameOf(m.code, false) } }),
      children: [label(key + "-t", m.label, m.labelEn)] };
  }) }];

/** One of today's rows (Seguir viendo, a category): its cards and, for a category, "Ver más" at the end. */
function today(data, r, wide, max) {
  const key = "tv-" + slug(r.id);
  const items = r.items.slice(0, max);
  const title = [r.title, r.titleEn || r.title];
  const head = heading(key + "-title", ...title);
  if (r.ref && !wide) {
    const total = SIDE * 2 + (items.length + 1) * (POSTER_W + 8) - 8;
    const x = SIDE + items.length * (POSTER_W + 8);
    return [head, strip(key, total, 160, 0, [
      ...items.map((c, i) => card(data, `${key}-${c.id}`, c, at(total, SIDE + i * (POSTER_W + 8), POSTER_W, 0, POSTER_H))),
      { type: "Stack", key: key + "-more", radius: "medium", background: "surfaceVariant", positioned: at(total, x, POSTER_W, 0, POSTER_H),
        onTap: open(key + "-more", { browse: { ref: r.ref, title: title[0], titleEn: title[1] } }),
        children: [label(key + "-more-t", "Ver más", "See more", { textAlign: "center", positioned: { left: 8, right: 8, top: 68 } })] },
    ])];
  }
  return [head, cards(data, key, items, wide)];
}

/** The TV's Inicio from [car] (the file) and [data] (today's home, null while it loads); [ask]: the file is still to be asked for. */
export function carteleraTvView(ctx, car, data, { ask = false } = {}) {
  const c = caps(ctx);
  const state = (ctx && ctx.state) || {};
  const ok = shown();
  const rows = data ? data.rows : [];
  const slides = car.hero.filter((h) => ok(h.card));
  const seen = rows.find((r) => r.id === "seen" && r.items.length);
  const best = car.top10.filter(ok);
  const dates = car.dates.map((d) => ({ day: d.day, items: d.items.filter(ok).slice(0, DAY_MAX) })).filter((d) => d.items.length).slice(0, DAYS_MAX);
  const files = car.rows.map((r) => ({ ...r, items: r.items.filter(ok).slice(0, r.wide ? WIDE_MAX : ROW_MAX) })).filter((r) => r.items.length);
  const cats = rows.filter((r) => /^cat\./.test(r.id) && r.items.length && !files.some((f) => f.id === SAME[r.id]));
  const failed = !data && state.homeFailed === true;
  const view = { type: "SingleChildScrollView", key: "tvHome", gap: 0, positioned: FILL, children: [
    hero(c, data, slides),
    ...(seen ? today(data, seen, true, SEEN_MAX) : []),
    ...(best.length ? top10(data, best) : []),
    ...(dates.length ? byDate(data, dates) : []),
    ...files.flatMap((r) => [heading("tvRowT-" + r.id, r.title, r.titleEn), cards(data, "tv-" + r.id, r.items, r.wide)]),
    ...(data ? moods() : []),
    ...cats.flatMap((r) => today(data, r, false, CAT_MAX)),
    ...(failed ? [{ type: "MaterialBanner", key: "loadFailed", role: "error", text: "No pudimos cargar el catálogo.", textEn: "We could not load the catalog.",
      action: { label: "Reintentar", labelEn: "Retry", onTap: "homeRetry" } }] : []),
    { type: "Spacer", key: "tvEnd", h: 24 },
  ] };
  const first = slides[0] && slides[0].card;
  return { type: "Scaffold", ...(c.immersive ? { immersive: true } : {}), ...sectionRoot(state, "home", (!data && !failed) || ask), body: { type: "Stack", key: "cine", children: [
    ...(first ? [img("tvBackdrop", first.backdrop || first.poster, "", "16:9", { opacity: 0.22, focusSlot: "backdrop", positioned: FILL })] : []),
    img("tvBackShade", TV_BACK_SHADE, "", "16:9", { positioned: FILL }),
    view,
    // a thin line fixed at the bottom right: no focus, over no title
    ...importingRows(state, { slim: true }).map((n) => ({ ...n, positioned: { right: SIDE, bottom: 8, width: 240 } })),
  ] } };
}
