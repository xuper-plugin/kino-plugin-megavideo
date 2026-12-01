// The Cine home on the TV: the backdrop of the focused title behind everything, its text and a play button top left, the rows below.
// With Kino's focusDetails (`caps.focusDetails`) the backdrop, title, line and play button are SLOTS Kino fills from the `focusData`
// of the focused card, with no call to the plugin; without it they are the first slide's, fixed. It is a pure view of `data`
// (src/data/home.js loads it by an event) and reuses the phone's rows (src/ui/rows.js) and hero helpers (src/ui/hero.js).
import { caps } from "./caps.js";
import { shell, sp } from "./shell.js";
import { scrimDown, scrimRight } from "./brand.js";
import { heroSlides, lineOf, watchAction } from "./hero.js";
import { homeRows } from "./rows.js";
import { homeView, sectionRoot, importingRows } from "./home.js";

export const INFO_H = 240; // dp: the top left block (clear of the nav, the title, its line, the button)
const NAV_CLEAR = 64; // dp under the screen's top: the nav's row
const POSTER_H = 160; // the Top 10's posters (its numbers are three quarters of that)
const FILL = { top: 0, left: 0, right: 0, bottom: 0 };

const twin = (es, en, k = "text") => ({ [k]: es, [k + "En"]: en });
const titleGo = (s) => ({ ref: s.ref, kind: s.kind, id: s.id, title: s.title });

/**
 * What Kino shows when [card] has the focus: its backdrop, title, line (type, year, genre, languages) and what its play button
 * opens: the card's own ref, kind and id (a series' own `s:<id>`: its page offers to go on from the history).
 */
export function focusDataOf(data, card, withLogo = false) {
  const l = lineOf(data, card);
  return {
    ...(card.backdrop ? { backdrop: card.backdrop } : {}),
    title: card.title, titleEn: card.title,
    subtitle: [l.sub, l.langs].filter(Boolean).join(" · "), subtitleEn: [l.subEn, l.langsEn].filter(Boolean).join(" · "),
    ref: card.ref, kind: card.kind, id: card.id,
    ...(withLogo && data && data.logo && data.logo[card.id] ? { logo: data.logo[card.id] } : {}), // the title's logo (caps focusLogo)
  };
}

/** The TV's home (or section) screen for [ctx] from [data]; without data it is the loading view of the phone's home. */
export function tvHomeView(ctx, data, { section = "home", kind } = {}) {
  if (!data) return homeView(ctx, data, { section, kind });
  const c = caps(ctx);
  const fd = c.focusDetails;
  const side = sp(48 + c.insets.left);
  const slides = heroSlides(data, kind);

  let first = null; // the first card that took part: what Kino shows before anything has the focus
  let firstBackdrop = ""; // the first backdrop of any card: the slot's picture when the first card has none
  const fl = fd && c.focusLogo;
  let firstLogo = "";
  const focus = (card) => { const f = focusDataOf(data, card, fl); if (!first) first = { card, f }; if (!firstBackdrop && f.backdrop) firstBackdrop = f.backdrop; if (!firstLogo && f.logo) firstLogo = f.logo; return f; };
  const rows = homeRows(data, kind, { topH: POSTER_H, moodsRow: true, keepSeen: true, ...(fd ? { focus } : {}) });

  // what the slots hold at first (Kino reads the first focusData itself; the same here keeps the screen right until it does)
  const lead = fd && first ? { title: first.f.title, sub: first.f.subtitle, subEn: first.f.subtitleEn, backdrop: first.f.backdrop, slide: first.card }
    : slides[0] ? { title: slides[0].title, sub: [slides[0].sub, slides[0].langs].filter(Boolean).join(" · "), subEn: [slides[0].subEn, slides[0].langsEn].filter(Boolean).join(" · "), backdrop: slides[0].backdrop, slide: slides[0] }
      : null;
  const slot = (name) => (fd ? { focusSlot: name } : {});

  // with the slots the backdrop is always there (Kino swaps its picture on focus, and a card with none keeps the last): the first
  // picture of any card or slide, none only when nothing has one
  const backdrop = lead && (lead.backdrop || (fd ? firstBackdrop || (slides.find((s) => s.backdrop) || {}).backdrop : "")) || "";
  const back = [
    ...(lead && backdrop ? [{ type: "Image", key: "tvBackdrop", url: backdrop, fit: "cover", alt: lead.title, altEn: lead.title, positioned: FILL, ...slot("backdrop") }] : []),
    { type: "Image", key: "tvScrimRight", url: scrimRight(), fit: "cover", alt: "", altEn: "", positioned: FILL },
    { type: "Image", key: "tvScrimDown", url: scrimDown(), fit: "cover", h: 320, alt: "", altEn: "", positioned: { left: 0, right: 0, bottom: 0, height: 320 } },
  ];

  const buttons = !lead ? [] : fd
    ? [{ type: "ElevatedButton", key: "tvPlay", icon: "play", ...twin("Ver ahora", "Watch now", "labelText"), onPressed: watchAction(lead.slide), ...slot("play") }]
    : [{ type: "ElevatedButton", key: "tvPlay", icon: "play", ...twin("Ver ahora", "Watch now", "labelText"), onPressed: watchAction(lead.slide) },
      { type: "TextButton", key: "tvInfo", ...twin("Más info", "More info", "labelText"), onPressed: { go: { title: titleGo(lead.slide) } } }];
  const info = { type: "Column", key: "tvHead", padding: { top: 0, bottom: 0, start: side, end: 0 }, positioned: { top: 0, left: 0, right: 0, height: INFO_H }, children: [
    { type: "Spacer", key: "tvHeadTop", h: NAV_CLEAR },
    ...(lead ? [{ type: "Column", key: "tvHeadText", w: 560, gap: 8, children: [
      // the title's logo where no slot drives the title (Kino's title slot is text only)
      // with focusLogo: a logo slot (Kino shows it and hides the title text while the focused title has one); the picture at first is the
      // first card's logo, else the first any card has
      ...(fl && (first && first.f.logo || firstLogo) ? [{ type: "Image", key: "tvLogoSlot", url: (first && first.f.logo) || firstLogo, fit: "contain", w: 320, h: 120, alignSelf: "start", alt: lead.title, altEn: lead.title, focusSlot: "logo" }] : []),
      !fd && lead.slide && lead.slide.logo ? { type: "Image", key: "tvLogo", url: lead.slide.logo, aspect: "3:1", fit: "contain", h: 120, alignSelf: "start", alt: lead.title, altEn: lead.title }
        : { type: "Text", key: "tvTitle", style: "h1", bold: true, maxLines: 1, text: lead.title, textEn: lead.title, ...slot("title") },
      { type: "Text", key: "tvSub", style: "caption", color: "muted", maxLines: 2, text: lead.sub, textEn: lead.subEn, ...slot("subtitle") },
      { type: "Row", key: "tvButtons", gap: 8, crossAxisAlignment: "center", children: buttons },
    ] }] : []),
  ] };
  // the rows scroll under the head, which stays: one row at a time at the bottom, as the mockup
  const list = { type: "SingleChildScrollView", key: "tvRows", gap: 24, padding: { top: 0, bottom: 24, start: side, end: sp(16 + c.insets.right) },
    positioned: { top: INFO_H, left: 0, right: 0, bottom: 0 }, children: [...importingRows(ctx && ctx.state), ...rows] };
  return shell(ctx, { section, body: [info, list], back, root: sectionRoot(ctx && ctx.state, section), inset: false });
}
