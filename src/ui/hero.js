// The Cine hero: a carousel of the featured titles, edge to edge under the floating controls, with the title, a line about it and
// the two buttons ("Ver ahora" plays, "Más info" opens the title page). The slides come from the curated Tendencias row, or from
// the newest titles with a backdrop when the curated rows are missing.
import { caps } from "./caps.js";
import { scrimDown } from "./brand.js";
import { nameOf } from "../genres.js";
import { langsOf } from "../catalog/lists.js";

export const MAX_HERO = 5;
export const HERO_H = 480; // dp, on Kino's size scale
const KIND_ROW = { m: "home.2", s: "home.3" };
const KIND_NAME = { movie: ["Película", "Movie"], series: ["Serie", "Series"] };
const LANG_NAME = { L: ["Latino", "Latin Spanish"], E: ["Castellano", "Castilian"], S: ["Subtitulado", "Subtitled"] };

/** "Latino · Castellano · Subtitulado" / "Latin Spanish · Castilian · Subtitled" of a title's `l` letters; "" when it has none. */
export function langLine(l, es = true) {
  return [...langsOf(l)].map((c) => LANG_NAME[c][es ? 0 : 1]).join(" · ");
}

/** The line about a card: "Película · 2020 · Drama" (type, year, first genre) and its languages, in both languages of the app. */
export function lineOf(data, c) {
  const [kes, ken] = KIND_NAME[c.kind] || KIND_NAME.movie;
  const g = data && data.genre && data.genre[c.id] ? data.genre[c.id] : 0;
  const l = data && data.lang ? data.lang[c.id] : "";
  return {
    g,
    sub: [kes, c.year, g ? nameOf(g, true) : null].filter(Boolean).join(" · "),
    subEn: [ken, c.year, g ? nameOf(g, false) : null].filter(Boolean).join(" · "),
    langs: langLine(l, true), langsEn: langLine(l, false),
  };
}

/** The curated row a section reads: its own kind's (Tendencias de películas / series), else the mixed Tendencias, filtered by the kind. */
export function trendingOf(data, kind) {
  const rows = data && Array.isArray(data.rows) ? data.rows : [];
  const want = kind === "m" ? "movie" : kind === "s" ? "series" : null;
  for (const id of [KIND_ROW[kind], "home.1"]) {
    const row = id && rows.find((r) => r.id === id);
    const items = row ? row.items.filter((c) => !want || c.kind === want) : [];
    if (items.length) return items;
  }
  return [];
}

/**
 * The history's titles with a backdrop (at most MAX_HERO, newest first) when the hero shows them: it does where there is history (of
 * the section's kind), and never in a category. They replace the trending slides.
 */
export function historySlides(data, kind) {
  if (!data || data.noMoods || !Array.isArray(data.rows)) return [];
  const seen = data.rows.find((r) => r.id === "seen");
  const want = kind === "m" ? "movie" : kind === "s" ? "series" : null;
  return seen ? seen.items.filter((c) => c && c.backdrop && (!want || c.kind === want)).slice(0, MAX_HERO) : [];
}

/**
 * Up to MAX_HERO slides: the person's history when there is some (tag "SIGUE VIENDO", a series with the episode it goes on from);
 * else the first titles of the curated Tendencias row with a backdrop; the newest titles with a backdrop when that gives none.
 * `{ id, ref, kind, title, sub, subEn, backdrop, logo?, tag, tagEn }`.
 */
export function heroSlides(data, kind) {
  const hist = historySlides(data, kind);
  if (hist.length) {
    return hist.map((c) => {
      const l = lineOf(data, c);
      const ep = c.badges && c.badges[0] ? c.badges[0] : "";
      return { id: c.id, ref: c.ref, kind: c.kind, title: c.title, backdrop: c.backdrop, logo: data.logo ? data.logo[c.id] : undefined, ...l,
        sub: [l.sub, ep].filter(Boolean).join(" · "), subEn: [l.subEn, ep].filter(Boolean).join(" · "), tag: "SIGUE VIENDO", tagEn: "CONTINUE" };
    });
  }
  const want = kind === "m" ? "movie" : kind === "s" ? "series" : null;
  const withPic = (l) => l.filter((c) => c && c.backdrop);
  let list = withPic(trendingOf(data, kind));
  let curated = list.length > 0;
  if (!curated) list = withPic((data && Array.isArray(data.fresh) ? data.fresh : []).filter((c) => !want || c.kind === want));
  return list.slice(0, MAX_HERO).map((c, i) => {
    return {
      id: c.id, ref: c.ref, kind: c.kind, title: c.title, backdrop: c.backdrop, logo: data && data.logo ? data.logo[c.id] : undefined, ...lineOf(data, c),
      tag: curated ? `TENDENCIA #${i + 1}` : "NUEVO", tagEn: curated ? `TRENDING #${i + 1}` : "NEW",
    };
  });
}

const twin = (es, en, k = "text") => ({ [k]: es, [k + "En"]: en });
const titleGo = (s) => ({ ref: s.ref, kind: s.kind, id: s.id, title: s.title });

/**
 * What "Ver ahora" does: `go.play` of the title's own ref, a movie's or a series' `s:<id>` (the same verb as Kino's play slot on
 * the TV). Kino opens a series' page, where it offers to go on from the episode in the history: a screen's go cannot start one of
 * the plugin's own episodes (`e:` refs), so none is named here.
 */
export function watchAction(s) {
  return { go: { play: titleGo(s) } };
}
const FILL = { top: 0, left: 0, right: 0, bottom: 0 };

/** One slide: the backdrop, a scrim that fades into the page, then the tag, title, line and buttons at the bottom. */
function slide(s, c) {
  const pad = (side) => 20 + c.insets[side];
  return { type: "Stack", key: "slide-" + s.id, h: HERO_H, onTap: { go: { title: titleGo(s) } }, children: [
    { type: "Image", key: "slideImage-" + s.id, url: s.backdrop, fit: "cover", h: HERO_H, alt: s.title, altEn: s.title, positioned: FILL },
    { type: "Image", key: "scrim-" + s.id, url: scrimDown(), fit: "cover", h: 240, alt: "", altEn: "", positioned: { left: 0, right: 0, bottom: 0, height: 240 } },
    { type: "Column", key: "slideText-" + s.id, gap: 12, positioned: { left: pad("left"), right: pad("right"), bottom: 16 }, children: [
      { type: "Row", key: "slideTagBox-" + s.id, alignSelf: "start", padding: { x: 8, y: 4 }, radius: "small", background: "primary", children: [
        { type: "Text", key: "slideTag-" + s.id, style: "label", bold: true, ...twin(s.tag, s.tagEn) }] },
      s.logo ? { type: "Image", key: "slideLogo-" + s.id, url: s.logo, aspect: "3:1", fit: "contain", h: 96, alignSelf: "start", alt: s.title, altEn: s.title }
        : { type: "Text", key: "slideTitle-" + s.id, style: "h1", bold: true, maxLines: 2, text: s.title, textEn: s.title },
      { type: "Text", key: "slideSub-" + s.id, style: "caption", color: "muted", maxLines: 1, text: s.sub, textEn: s.subEn },
      ...(s.langs ? [{ type: "Text", key: "slideLangs-" + s.id, style: "caption", color: "muted", maxLines: 1, text: s.langs, textEn: s.langsEn }] : []),
      { type: "Row", key: "slideButtons-" + s.id, gap: 8, crossAxisAlignment: "center", children: [
        { type: "ElevatedButton", key: "watch-" + s.id, flex: 1, icon: "play", ...twin("Ver ahora", "Watch now", "labelText"), onPressed: watchAction(s) },
        { type: "TextButton", key: "info-" + s.id, ...twin("Más info", "More info", "labelText"), onPressed: { go: { title: titleGo(s) } } },
      ] },
    ] },
  ] };
}

/**
 * The hero node for [slides]: one slide alone, else a pager that turns by itself.
 * The pager's key carries the number of slides: Kino's pager keeps the count of its first drawing.
 */
export function heroView(ctx, slides) {
  const c = caps(ctx);
  const nodes = slides.map((s) => slide(s, c));
  return nodes.length === 1 ? nodes[0] : { type: "PageView", key: "hero" + nodes.length, autoPlayMs: 6000, h: HERO_H, children: nodes };
}

/** What stands in for the hero while the data is not in. */
export const heroSkeleton = () => ({ type: "Skeleton", key: "heroSkeleton", shape: "block", height: HERO_H });
