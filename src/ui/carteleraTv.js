// "La cartelera" on the TV: a fixed, faint backdrop and, over it, one page that scrolls: the hero (the section bar inside it),
// Seguir viendo, the Top 10, the premieres by date, the file's rows, today's moods and categories. A pure view; the sizes are
// the drawing's, in its 960 x 540 dp. Focus is the point: every stop is a box with its own stable key, and what opens a page
// puts the focus back on that key.
import { caps } from "./caps.js";
import { searchGo } from "./shell.js";
import { importingRows } from "./home.js";
import { lineOf, watchAction } from "./hero.js";
import { moodTiles } from "./rows.js";
import { dayLabel, shown, grey, SAME } from "./cartelera.js";
import { scrimDown } from "./brand.js";
import { CLEAR, BIG_NUMBERS, DOTS, WORDMARK_HERO, TV_SHADE, TV_GLOW, TV_BACK_SHADE } from "./art.js";
import { nameOf } from "../genres.js";

const W = 960, HERO_H = 384, SIDE = 48;
const POSTER_H = 160, WIDE_W = 214, WIDE_H = 120;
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

/** A focusable box of exactly the picture: the poster alone, or the wide picture with its name on a ramp. [positioned]: placed by hand. */
function card(data, key, c, { wide = false, positioned } = {}) {
  const art = (wide ? c.backdrop || c.poster : c.poster || c.backdrop) || CLEAR;
  const radius = wide ? "large" : "medium";
  const { tooltip, tooltipEn, focusData } = about(data, c);
  return { type: "Stack", key, radius, onTap: open(key, titleGo(c)), focusData, ...(positioned ? { positioned } : {}),
    ...(wide ? {} : { tooltip, tooltipEn }), children: [ // a wide card shows its name: the hint would only hide the row's title
    img(key + "-i", art, c.title, wide ? `${WIDE_W}:${WIDE_H}` : "2:3", { radius, ...(positioned ? { positioned: FILL } : { h: wide ? WIDE_H : POSTER_H }) }),
    ...(wide ? [
      img(key + "-s", scrimDown(), "", `${WIDE_W}:72`, { radius, positioned: { left: 0, right: 0, bottom: 0, height: 72 } }),
      label(key + "-t", c.title, c.title, { positioned: { left: 13, right: 13, bottom: 9 } }),
    ] : []),
  ] };
}

/**
 * A sideways row. Its cells are children of a real Row: only there does Kino keep the column when Up or Down goes from one row to
 * the next (cells placed by hand in a Stack count as one stop: Up then lands on the last one, far to the right).
 */
const strip = (key, gap, cells, padding = {}) => ({ type: "SingleChildScrollView", key: key + "-row", direction: "horizontal", children: [
  { type: "Row", key: key + "-strip", gap, padding: { start: SIDE, end: SIDE, ...padding }, children: cells }] });
/** Where a piece goes in a box [total] wide. */
const at = (total, x, width, top, height) => ({ top, height, left: pct(x / total), width: pct(width / total) });

/** A strip of cards of one shape. */
const cards = (data, prefix, items, wide = false) => strip(prefix, wide ? 12 : 8, items.map((c) => card(data, `${prefix}-${c.id}`, c, { wide })));

const heading = (key, es, en) => ({ type: "Text", key, style: "h4", bold: true, padding: { top: 8, bottom: 4, start: SIDE, end: SIDE }, ...twin(es, en) });

/** The section bar, inside the hero so it scrolls away with it: the wordmark left, the sections as text right. */
function bar(c) {
  const search = searchGo(c);
  const items = [
    ["search", "Buscar", "Search", typeof search === "string" ? search : open("tvNav-search", search.go)],
    ["home", "Inicio", "Home", "nav.home"],
    ["movies", "Películas", "Movies", "nav.kind.m"],
    ["series", "Series", "Series", "nav.kind.s"],
    ["anime", "Anime", "Anime", "nav.cat.1"],
    ["menu", "Menú", "Menu", "nav.menu"],
  ];
  return [
    img("tvMark", WORDMARK_HERO, "MegaVideo", "239:64", { fit: "contain", positioned: at(W, 46, 140, 19, 36) }),
    // a Row, for the same reason as the strips: Up from the row under the hero goes to its buttons, not to the bar's last word
    { type: "Row", key: "tvNav", gap: 4, positioned: { top: 18, right: SIDE - 8 }, children: items.map(([id, es, en, onTap]) => ({ type: "Stack", key: "tvNav-" + id, radius: "medium", onTap, children: [
      { type: "Row", key: `tvNav-${id}-b`, padding: { x: 8, y: 8 }, children: [label(`tvNav-${id}-t`, es, en, id === "home" ? {} : { opacity: 0.7 })] },
      ...(id === "home" ? [{ type: "Row", key: "tvNavLine", background: "primary", positioned: { left: 8, right: 8, bottom: 2, height: 3 } }] : []),
    ] })) },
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
  const peek = [[2, 834, 112, 150, 225, 0.4], [1, 752, 96, 172, 258, 0.7]].filter(([d]) => d < n).flatMap(([d, x, top, width, height, opacity]) => [
    // a ground under the near one: the far one's edge showed through it
    ...(d === 1 ? [{ type: "Row", key: "tvGround-" + k, radius: "medium", background: "surface", positioned: at(W, x, width, top, height) }] : []),
    img(`tvPeek${d}-${k}`, slides[(i + d) % n].card.poster, "", "2:3", { radius: "medium", opacity, positioned: at(W, x, width, top, height) })]);
  return { type: "Stack", key: "tvSlide-" + k, children: [
    img("tvPage-" + k, CLEAR, "", `${W}:${HERO_H}`),
    img("tvBack-" + k, c.backdrop || c.poster, "", `${W}:${HERO_H}`, { opacity: 0.55, positioned: FILL }),
    img("tvShade-" + k, TV_SHADE, "", `${W}:${HERO_H}`, { positioned: FILL }),
    // anchored by its foot: a title of one line sits on the line about it, not apart from it
    { type: "Column", key: "tvText-" + k, gap: 4, positioned: { left: pct(SIDE / W), width: pct(470 / W), bottom: 116 }, children: [
      label("tvTag-" + k, h.tag, h.tagEn, { color: "secondary" }),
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

function hero(c, data, slides, notice, waiting = false) {
  const n = slides.length;
  // the pager's place is one page high: Kino's own dots fall past it. No autoPlayMs: with a remote nothing moves on its own.
  const pages = n > 1 ? [{ type: "PageView", key: "tvPages" + n, positioned: FILL, children: slides.map((_, i) => page(data, slides, i)) }]
    : n ? [{ ...page(data, slides, 0), positioned: FILL }] : [];
  return { type: "Stack", key: "tvHero", children: [img("tvBox", CLEAR, "", `${W}:${n || waiting ? HERO_H : 192}`), ...pages, ...(waiting ? waitingHero() : []), ...notice, ...bar(c)] };
}

/** The hero's own shape while it loads: the poster on the right, the title, its line and the two buttons on the left. */
const waitingHero = () => [grey("tvWaitPoster", at(W, 600, 206, 72, 309), 320), grey("tvWaitTitle", at(W, SIDE, 400, 200, 40), 40), grey("tvWaitLine", at(W, SIDE, 280, 248, 16), 16),
  grey("tvWaitWatch", at(W, SIDE, 136, 284, 40), 40), grey("tvWaitInfo", at(W, 200, 167, 284, 40), 40)];
/** A sign over its row of grey posters. */
const waitingRow = (key, es, en) => [heading(key + "-t", es, en), { type: "Row", key, gap: 8, padding: { start: SIDE }, children: [0, 1, 2, 3, 4, 5].map((i) => (
  { type: "Stack", key: `${key}-${i}`, children: [img(`${key}-${i}-b`, CLEAR, "", "2:3", { h: POSTER_H }), grey(`${key}-${i}-g`, FILL, POSTER_H)] })) }];
/** Once it failed with nothing to draw: one sentence and Retry. */
const nothing = () => ({ type: "Column", key: "homeFailed", gap: 16, padding: 48, crossAxisAlignment: "center", children: [
  { type: "Text", key: "homeFailedText", style: "p", textAlign: "center", ...twin("No pudimos cargar la cartelera.", "We could not load what's on.") },
  { type: "ElevatedButton", key: "homeFailedRetry", icon: "refresh", autofocus: true, ...twin("Reintentar", "Retry", "labelText"), onPressed: "homeRetry" }] });

/** The Top 10: the giant outlined number (the phone's picture, smaller) behind each poster; the poster alone takes the focus. */
function top10(data, items, title = ["Top 10 de hoy", "Today's Top 10"]) {
  const K = 6 / 7, STEP = 158;
  const cells = items.map((c, i) => {
    const [url, width] = BIG_NUMBERS[i];
    const lead = Math.max(0, (i === 0 ? 60 : width - 112) * K); // where the phone's cell has its poster
    const total = i === 0 ? lead + 100 : Math.max(STEP, lead + 100);
    return { type: "Stack", key: "tvTopC-" + c.id, children: [
      img("tvTopB-" + c.id, CLEAR, "", `${Math.round(total)}:160`, { h: 160 }),
      img("tvTopN-" + c.id, url, String(i + 1), `${width}:200`, { positioned: at(total, total - 100 - lead, width * K, 0, 166) }),
      card(data, "tvTop-" + c.id, c, { positioned: at(total, total - 100, 100, 10, 150) }),
    ] };
  });
  return [heading("tvTopT", ...title), strip("tvTop", 0, cells, { start: 32, bottom: 8 })];
}

/** The premieres: one group a day, side by side in one row, each under its own header. */
function byDate(data, dates) {
  const groups = dates.map((d) => {
    const [es, en] = dayLabel(d.day);
    const [, m, day] = d.day.split("-").map(Number);
    return { type: "Stack", key: "tvDate-" + d.day, children: [
      { type: "Row", key: "tvDate-" + d.day + "-row", gap: 8, padding: { top: 32 }, children: d.items.map((c) => card(data, "tvDate-" + c.id, c)) },
      { type: "Row", key: "tvDay-" + d.day, radius: "medium", background: es === "Hoy" ? "primary" : "surfaceVariant", justify: "center", crossAxisAlignment: "center", positioned: { top: 0, left: 0, right: 0, height: 26 },
        children: [label("tvDayT-" + d.day, `${es} · ${day} ${MONTHS[m - 1]}`, `${en} · ${MONTHS_EN[m - 1]} ${day}`)] },
    ] };
  });
  return [heading("tvDatesT", "Estrenos por fecha", "Releases by date"), strip("tvDate", 12, groups)];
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
    return [head, strip(key, 8, [
      ...items.map((c) => card(data, `${key}-${c.id}`, c)),
      { type: "Stack", key: key + "-more", radius: "medium", background: "surfaceVariant",
        onTap: open(key + "-more", { browse: { ref: r.ref, title: title[0], titleEn: title[1] } }),
        children: [img(key + "-more-b", CLEAR, "", "2:3", { h: POSTER_H }), label(key + "-more-t", "Ver más", "See more", { textAlign: "center", positioned: { left: 8, right: 8, top: 68 } })] },
    ])];
  }
  return [head, cards(data, key, items, wide)];
}

/** The TV's Inicio from [car] (the file, else the rows; null: nothing yet) and [data] (today's home, null while it loads). */
export function carteleraTvView(ctx, car, data, { root = {} } = {}) {
  const c = caps(ctx);
  const state = (ctx && ctx.state) || {};
  const frame = (body) => ({ type: "Scaffold", ...(c.immersive ? { immersive: true } : {}), ...root, body: { type: "Stack", key: "cine", children: body } });
  const shade = img("tvBackShade", TV_BACK_SHADE, "", "16:9", { positioned: FILL });
  const notice = importingRows(state, { slim: true }).map((n) => ({ ...n, positioned: at(W, 200, 240, 334, 20) }));
  if (!car) {
    const failed = state.homeFailed === true;
    return frame([shade, { type: "SingleChildScrollView", key: "tvHome", gap: 0, positioned: FILL, children: [
      hero(c, data, [], notice, !failed),
      ...(failed ? [nothing()] : [...waitingRow("tvWaitTop", "Top 10 de hoy", "Today's Top 10"), ...waitingRow("tvWaitNew", "Estrenos", "New releases")]),
    ] }]);
  }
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
    // beside the dots: it scrolls away with the hero, over no title
    hero(c, data, slides, notice),
    ...(seen ? today(data, seen, true, SEEN_MAX) : []),
    ...(best.length ? top10(data, best, car.topTitle) : []),
    ...(dates.length ? byDate(data, dates) : []),
    // a plain row (it has a ref) ends in "Ver más", as the categories
    ...files.flatMap((r) => (r.ref ? today(data, r, false, ROW_MAX) : [heading("tvRowT-" + r.id, r.title, r.titleEn), cards(data, "tv-" + r.id, r.items, r.wide)])),
    ...(data ? moods() : []),
    ...cats.flatMap((r) => today(data, r, false, CAT_MAX)),
    ...(failed ? [{ type: "MaterialBanner", key: "loadFailed", role: "error", text: "No pudimos cargar el catálogo.", textEn: "We could not load the catalog.",
      action: { label: "Reintentar", labelEn: "Retry", onTap: "homeRetry" } }] : []),
    { type: "Spacer", key: "tvEnd", h: 24 },
  ] };
  const first = slides[0] && slides[0].card;
  return frame([...(first ? [img("tvBackdrop", first.backdrop || first.poster, "", "16:9", { opacity: 0.22, focusSlot: "backdrop", positioned: FILL })] : []), shade, view]);
}
