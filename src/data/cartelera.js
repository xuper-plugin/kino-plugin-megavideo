// "La cartelera" (the phone's Inicio): one gzip JSON in the "catalog" release, kept in memory and, as downloaded, in kino.storage
// (the last copy draws with no network). Shape: { v:1, at, hero:[{ card, tag, tagEn, line, lineEn }], top10:[card],
// dates:[{ day, items }], rows:[{ id, title, titleEn, wide?, items }] }; card: { id, ref, title, kind, year?, poster, backdrop?, badge?, ids? }.
import { fetchRelease } from "../catalog/release.js";
import { yearOf } from "./rows.js";

export const CARTELERA_URL = "https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/cartelera.json.gz";
const STALE_MS = 6 * 3600 * 1000;
const MIN_HERO = 3, MAX_HERO = 5, TOP = 10, MAX_DAYS = 7, MIN_DAY = 3, MAX_DAY = 12, MIN_ROW = 6, MAX_ROW = 30, MAX_ROWS = 10;
let mem = null;

const str = (v) => (typeof v === "string" && v ? v : undefined);
const list = (v) => (Array.isArray(v) ? v : []);
const card = (c) => {
  if (!c || !/^[ms][^:]+$/.test(c.id) || !/^[ms]:.+$/.test(c.ref) || !str(c.title) || !str(c.poster)) return null;
  const year = yearOf(c.year); // text: Kino drops a numeric year
  return { id: c.id, ref: c.ref, title: c.title, kind: c.kind === "series" ? "series" : "movie", poster: c.poster,
    ...(year ? { year } : {}), ...(str(c.backdrop) ? { backdrop: c.backdrop } : {}), ...(str(c.badge) ? { badge: c.badge } : {}), ...(c.ids ? { ids: c.ids } : {}) };
};
const cards = (v, max) => list(v).map(card).filter(Boolean).slice(0, max);

// "2026-99-99" or "2026-02-30" fit the pattern: the view would throw on the first and name the wrong weekday on the second
const realDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);

/** The file's content with the thresholds applied; null when it is not this file (or its hero is short). */
export function cleanCartelera(d) {
  if (!d || d.v !== 1) return null;
  const hero = list(d.hero).map((h) => {
    const c = card(h && h.card);
    return c && { card: c, tag: str(h.tag) || "", tagEn: str(h.tagEn) || str(h.tag) || "", line: str(h.line) || "", lineEn: str(h.lineEn) || str(h.line) || "" };
  }).filter(Boolean).slice(0, MAX_HERO);
  if (hero.length < MIN_HERO) return null;
  const top = cards(d.top10, TOP);
  const dates = list(d.dates).map((x) => (x && realDay(x.day) ? { day: x.day, items: cards(x.items, MAX_DAY) } : null))
    .filter((x) => x && x.items.length >= MIN_DAY).slice(0, MAX_DAYS);
  const rows = list(d.rows).map((r) => (r && /^[A-Za-z0-9_-]{1,40}$/.test(r.id) && str(r.title)
    ? { id: r.id, title: r.title, titleEn: str(r.titleEn) || r.title, wide: r.wide === true, items: cards(r.items, MAX_ROW) } : null))
    .filter((r) => r && r.items.length >= MIN_ROW).slice(0, MAX_ROWS);
  return { at: Number(d.at) || 0, hero, top10: top.length === TOP ? top : [], dates, rows };
}

const parse = (b64) => cleanCartelera(JSON.parse(kino.crypto.gunzip(b64)));

/** What is kept (memory, else the stored copy), no network (for the pure view). */
export function readCartelera() {
  if (mem) return mem;
  try { const b = kino.storage.get("cartelera"); if (b) mem = parse(b); } catch { /* no copy, or a broken one */ }
  return mem;
}
/** Whether the file should be asked for: no copy that reads (none, damaged, refused), or one kept more than 6 h ago. */
export function carteleraStale(now = Date.now()) {
  try { if (!readCartelera()) return true; const at = Number(kino.storage.get("carteleraAt")) || 0; return now - at > STALE_MS || at > now; } catch { return false; }
}
/** Downloads the file and keeps it; on any failure what was kept stays. Never throws. */
export async function ensureCartelera() {
  try {
    const r = await fetchRelease(CARTELERA_URL, { timeoutMs: 8000 });
    if (r && r.ok) {
      const b = r.base64();
      const d = parse(b);
      if (d) {
        mem = d;
        kino.storage.set("cartelera", b);
        kino.storage.set("carteleraAt", String(Date.now()));
      }
    }
  } catch (e) { try { kino.log("cartelera failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ } }
  return readCartelera();
}
/** The card with this ref in what is kept, or null: a title opened while the catalog is still importing. */
export function carteleraItem(ref) {
  const d = readCartelera();
  if (!d) return null;
  for (const l of [d.hero.map((h) => h.card), d.top10, ...d.dates.map((x) => x.items), ...d.rows.map((r) => r.items)]) {
    const c = l.find((x) => x.ref === ref);
    if (c) return c;
  }
  return null;
}
/**
 * Kino's Home rows while the catalog is not on the device: the file's cards as they are (their refs open from their own title files).
 * `hidden`: ids of titles whose copies all failed here.
 */
export function carteleraRows(d, hidden, es) {
  if (!d) return [];
  const item = ({ badge, ...c }) => (badge ? { ...c, badges: [es ? badge : badge.replace(/^T(?=\d)/, "S")] } : c);
  const row = (id, title, titleEn, list) => ({ id, title: es ? title : titleEn, items: list.filter((c) => !hidden.has(c.ref.slice(2))).slice(0, MAX_ROW).map(item) });
  return [
    row("cart.hero", "Destacados", "Featured", d.hero.map((h) => h.card)),
    row("cart.top10", "Top 10 de hoy", "Today's Top 10", d.top10),
    row("cart.new", "Estrenos de la semana", "New this week", d.dates.flatMap((x) => x.items)),
    ...d.rows.map((r) => row("cart." + r.id, r.title, r.titleEn, r.items)),
  ].filter((r) => r.items.length);
}
/** Forgets the copy in memory (tests). */
export const clearCartelera = () => { mem = null; };
