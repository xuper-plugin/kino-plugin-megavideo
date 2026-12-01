// The Cine home on the phone: the hero carousel edge to edge under the floating pill and Search, then the rows. It is a pure view
// of `data` (src/data/home.js loads it by an event); without data it draws skeletons, or a retry banner when the load failed.
import { caps } from "./caps.js";
import { shell, snap, sp } from "./shell.js";
import { heroSlides, heroView, heroSkeleton } from "./hero.js";
import { homeRows } from "./rows.js";

export const HOME_TICK = "homeTick"; // the timer event that loads the data (a state flag `homeLoad` keeps it running)
export const HOME_RETRY = "homeRetry";
const LOAD_MS = 1000; // Kino's shortest timer

/** The root fields of a home screen: the load timer while `state.homeLoad` is set. */
export const loadRoot = (state) => (state && state.homeLoad ? { every: { ms: LOAD_MS, event: HOME_TICK } } : {});

const railSkeleton = (n) => ({ type: "Column", key: "skel" + n, gap: 8, children: [
  { type: "Skeleton", key: `skelT${n}`, shape: "line", width: 120 },
  { type: "Row", key: `skelR${n}`, gap: 12, children: [1, 2, 3].map((i) => ({ type: "Skeleton", key: `sk${n}c${i}`, shape: "card", flex: 1 })) },
] });

const pctOf = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
/** "Importando catálogo… N %": the discreet line while the rest of the base is still coming in (`state.importing`); `[]` when not. */
export const importingRows = (state) => (state && state.importing ? [{ type: "Text", key: "importing", style: "caption", color: "muted",
  text: `Importando catálogo… ${pctOf(state.importPct)} %`, textEn: `Importing catalog… ${pctOf(state.importPct)} %` }] : []);

/** The home screen for [ctx] from [data] (or null while it is not in). `section` / `kind` let the sections reuse it. */
export function homeView(ctx, data, { section = "home", kind } = {}) {
  const c = caps(ctx);
  const state = (ctx && ctx.state) || {};
  const side = { top: 0, bottom: 0, start: sp(16 + c.insets.left), end: sp(16 + c.insets.right) };
  const slides = data ? heroSlides(data, kind) : [];
  const failed = !data && state.homeFailed === true;
  const head = slides.length ? heroView(ctx, slides) : data || failed ? { type: "Spacer", key: "heroGap", h: snap(c.insets.top + 56) } : heroSkeleton();
  const rows = [...importingRows(state), ...(data ? homeRows(data, kind)
    : failed ? [{ type: "MaterialBanner", key: "loadFailed", role: "error", text: "No pudimos cargar el catálogo.", textEn: "We could not load the catalog.",
      action: { label: "Reintentar", labelEn: "Retry", onTap: HOME_RETRY } }]
      : [railSkeleton(1), railSkeleton(2)])];
  const body = { type: "SingleChildScrollView", key: "home-scroll", ...(c.immersive || (ctx && ctx.device === "tv") ? { positioned: { top: 0, left: 0, right: 0, bottom: 0 } } : { flex: 1 }), children: [
    head,
    { type: "Column", key: "homeRows", gap: 24, padding: side, crossAxisAlignment: "stretch", children: rows },
    { type: "Spacer", key: "homeEnd", h: snap(c.insets.bottom + 16) },
  ] };
  return shell(ctx, { section, body, root: loadRoot(state), inset: false });
}
