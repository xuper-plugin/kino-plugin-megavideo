// The rows under the Cine hero: Seguir viendo, Top 10 (giant numbers), Nuevos capítulos, ¿Qué te provoca? (mood tiles), Estrenos
// and the categories. Cards are Kino's own titleRail items (a tap opens the title page).
import { nameOf } from "../genres.js";
import { trendingOf, historySlides } from "./hero.js";
import { numberArt } from "./brand.js";
import { snap } from "./shell.js";

export const TOP_N = 10;
const MOODS = [[13, "Para reír", "To laugh"], [10, "Adrenalina", "Adrenaline"], [19, "Miedo", "Fear"], [22, "Romance", "Romance"],
  [17, "Fantasía", "Fantasy"], [23, "Ciencia ficción", "Sci-fi"]];
const MOOD_ROLES = ["primaryContainer", "surfaceVariant", "primaryContainer", "surfaceVariant", "primaryContainer", "surfaceVariant"];

const twin = (es, en, k = "text") => ({ [k]: es, [k + "En"]: en });
const slug = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, "_");
// On a TV a tap records its node's key first: Kino puts the focus back there on Back.
const tap = (key, go) => ({ ui: [{ focus: key }], go });
const heading = (key, es, en) => ({ type: "Text", key, style: "h5", bold: true, ...twin(es, en) });

/** The first TOP_N titles of the curated Tendencias row, or `[]` when it has fewer (a half Top 10 is not a Top 10). */
export function top10(data, kind) {
  const items = trendingOf(data, kind);
  return items.length >= TOP_N ? items.slice(0, TOP_N) : [];
}

/** The mood tiles, each opening the browse of a genre code. */
export const moodTiles = () => MOODS.map(([code, label, labelEn]) => ({ label, labelEn, code }));

/**
 * A row's cards for Kino's rail, each with its backdrop: the person picks the shape in Ajustes › Inicio (cards: landscape, the
 * backdrop; posters: portrait, the poster), so a card without a backdrop would crop its poster into a landscape frame.
 */
// eslint-disable-next-line no-unused-vars
export const railItems = (items, wide = false) => items;

/**
 * A row from a data row (`{ id, title, titleEn, ref, items }`); the history row is wide cards. A titleRail's items are not nodes:
 * Kino ignores a `focusData` on them. So with `focus(card)` (the TV with focusDetails, where the cards drive the backdrop and the
 * play button) the row is a heading and a sideways scroll of `titleCard` nodes each carrying its `focusData`, ending in a
 * "Ver más" card when the row has a ref (at the end, not in the heading: one press less on a remote); without it, Kino's titleRail.
 */
export function railNode(row, { wide = false, focus } = {}) {
  const items = railItems(row.items, wide);
  const key = "rail-" + slug(row.id);
  const titleEn = row.titleEn || row.title;
  if (!focus) return { type: "titleRail", key, title: row.title, titleEn, ...(row.ref ? { ref: row.ref } : {}), items };
  // «Ver más» es la última tarjeta de la fila, no un botón en su encabezado: desde la última tarjeta se llega con la flecha
  // derecha, sin subir (un paso menos con el control). Ancha en una fila de tarjetas anchas.
  // Es un titleCard de Kino con arte propio (assets/ de este repo): toma el tamaño y la forma de las demás (póster u horizontal,
  // según lo que eligió la persona en Ajustes › Inicio).
  const ART = "https://raw.githubusercontent.com/xuper-plugin/kino-plugin-megavideo/main/assets/";
  const more = row.ref ? [{ type: "titleCard", key: key + "-more", size: wide ? "large" : "medium", onTap: tap(key + "-more", { browse: { ref: row.ref, title: row.title, titleEn } }),
    item: { id: key + "-more", ref: key + "-more", title: "Ver más", kind: "movie", poster: ART + "more-poster.png", backdrop: ART + "more-backdrop.png" } }] : [];
  return { type: "Column", key, gap: 8, children: [
    { type: "Text", key: key + "-title", style: "h5", bold: true, ...twin(row.title, titleEn) },
    { type: "SingleChildScrollView", key: key + "-row", direction: "horizontal", gap: 12, children: [
      ...items.map((it, i) => ({ type: "titleCard", key: `${key}-${it.id}`, item: it, size: wide ? "large" : "medium", focusData: focus(row.items[i]), onTap: tap(`${key}-${it.id}`, { title: titleGo(it) }) })),
      ...more,
    ] },
  ] };
}

const titleGo = (c) => ({ ref: c.ref, kind: c.kind, id: c.id, title: c.title });

/**
 * The Top 10 row: a giant outlined number (a picture: src/ui/art.js) over the left edge of the poster of each title, in a sideways
 * scroll. `h` is the poster's height (the number is three quarters of it); `focus(card)` gives each cell its `focusData` (the TV).
 * Each cell is a Stack (the poster, then the digit over it): the digit's transparent pixels let the poster and the page show.
 */
export function top10Node(items, { h = 160, focus } = {}) {
  const numH = snap(h * 0.75);
  const posterW = Math.round((h * 2) / 3);
  const cell = (c, i) => {
    const art = numberArt(i + 1);
    const numW = art ? Math.round((numH * art.aspect.split(":")[0]) / art.aspect.split(":")[1]) : numH;
    const lap = Math.round(numW * 0.45); // how far the digit reaches over the poster
    const num = art ? { type: "Image", key: "topN-" + c.id, url: art.url, aspect: art.aspect, fit: "contain", h: numH, w: snap(numW), alt: String(i + 1), altEn: String(i + 1), positioned: { left: 0, bottom: 0 } }
      : { type: "Text", key: "topN-" + c.id, style: "hero", bold: true, color: "muted", text: String(i + 1), textEn: String(i + 1), positioned: { left: 0, bottom: 0 } };
    const poster = c.poster || c.backdrop
      ? [{ type: "Image", key: "topPoster-" + c.id, url: c.poster || c.backdrop, aspect: "2:3", fit: "cover", h, w: snap(posterW), radius: "medium", alt: c.title, altEn: c.title, positioned: { left: numW - lap, top: 0 } }] : [];
    return { type: "Stack", key: "top-" + c.id, w: snap(numW - lap + posterW), h, onTap: focus ? tap("top-" + c.id, { title: titleGo(c) }) : { go: { title: titleGo(c) } }, ...(focus ? { focusData: focus(c) } : {}), children: [...poster, num] };
  };
  // one level less than a Row inside the scroll: a sideways scroll lays its children out in a row by itself (Kino's depth limit is 10)
  return { type: "Column", key: "top10", gap: 8, children: [
    heading("top10Title", "Top 10 de la semana", "This week's Top 10"),
    { type: "SingleChildScrollView", key: "top10Row", direction: "horizontal", gap: 16, children: items.map(cell) },
  ] };
}

/**
 * The mood tiles that open the browse of a genre: a 2-column mosaic (the phone, as the spec) or, with `row`, one sideways row
 * (the TV: a D-pad moves along a row).
 */
export function moodsNode({ row = false, back = false } = {}) {
  const tile = (m, i) => {
    const key = "mood-" + m.code, go = { browse: { ref: "browse:g:a:" + m.code, title: nameOf(m.code, true), titleEn: nameOf(m.code, false) } };
    return { type: "Column", key, ...(row ? { w: 160 } : { fill: true }), h: 80, radius: "medium", background: MOOD_ROLES[i % MOOD_ROLES.length], align: "center", justify: "center",
    onTap: back ? tap(key, go) : { go },
    children: [{ type: "Text", key: "moodLabel-" + m.code, style: "h5", bold: true, textAlign: "center", ...twin(m.label, m.labelEn) }] };
  };
  return { type: "Column", key: "moods", gap: 8, children: [
    heading("moodsTitle", "¿Qué te provoca?", "What are you in the mood for?"),
    row ? { type: "SingleChildScrollView", key: "moodsRow", direction: "horizontal", gap: 8, children: moodTiles().map(tile) }
      : { type: "GridView", key: "moodsGrid", columns: 2, gap: 8, children: moodTiles().map(tile) },
  ] };
}

/**
 * The rows of the home, in order: Seguir viendo (if any) · Top 10 · Nuevos capítulos · ¿Qué te provoca? · Estrenos · the rest
 * (recent, categories). `data.noMoods` (a category section) leaves the mood tiles out; rows named `sec.*` belong to the sections. `data.rows` are the rows the catalog gave; a missing one is just left out.
 */
export function homeRows(data, kind, { focus, topH, moodsRow = false, keepSeen = false } = {}) {
  const rows = data && Array.isArray(data.rows) ? data.rows : [];
  const by = (id) => rows.find((r) => r.id === id);
  const out = [];
  const seen = by("seen");
  // the hero already shows the history: its row would repeat it
  if (seen && seen.items.length && (keepSeen || !historySlides(data, kind).length)) out.push(railNode(seen, { wide: true, focus }));
  const top = top10(data, kind);
  if (top.length) out.push(top10Node(top, { ...(topH ? { h: topH } : {}), focus }));
  const news = by("home.4");
  if (news && news.items.length) out.push(railNode(news, { focus }));
  if (!(data && data.noMoods)) out.push(moodsNode({ row: moodsRow, back: !!focus }));
  const premieres = by("home.5");
  if (premieres && premieres.items.length) out.push(railNode(premieres, { focus }));
  const used = new Set(["seen", "home.1", "home.4", "home.5"]);
  for (const r of rows) if (!used.has(r.id) && !/^(home|sec)\./.test(r.id) && r.items.length) out.push(railNode(r, { focus }));
  return out;
}
