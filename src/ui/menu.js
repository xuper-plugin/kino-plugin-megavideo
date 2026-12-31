// The menu the phone's pill and the TV's "Más" open: every destination of the Cine UI in one list, the section the person came
// from marked, and Ajustes (the settings page lived in std's bar, which the Cine shell does not draw).
import { shell, SECTIONS, sp } from "./shell.js";
import { caps } from "./caps.js";
import { PIN_TAP } from "./pin.js";

const ICONS = { home: "home", "kind.m": "movie", "kind.s": "tv", "cat.1": "star", "cat.2": "heart", "cat.3": "info", "cat.4": "mood", "cat.5": "magic",
  explore: "filter_list", seen: "bookmark" };
const twin = (es, en, k = "text") => ({ [k]: es, [k + "En"]: en });

/** The section the menu was opened from (`state.from`), else the first. */
export const fromOf = (state) => (state && typeof state.from === "string" && SECTIONS.some((s) => s.id === state.from && s.id !== "menu") ? state.from : "home");

/** The menu screen for [ctx]: a list of the destinations; Back returns to where it was opened (a section, or Explorar). */
export function menuView(ctx) {
  const c = caps(ctx);
  const from = fromOf(ctx && ctx.state);
  const tile = (key, icon, es, en, onTap, here) => ({ type: "ListTile", key, leading: { type: "Icon", key: key + "-icon", name: icon }, ...twin(es, en, "title"), onTap,
    ...(here ? { trailing: { type: "Icon", key: key + "-here", name: "check" } } : {}) });
  const body = { type: "SingleChildScrollView", key: "menu", flex: 1, padding: { top: 0, bottom: 0, start: sp(8 + c.insets.left), end: sp(8 + c.insets.right) }, children: [
    { type: "Text", key: "menuTitle", style: "h4", bold: true, padding: { x: 16, y: 8 }, ...twin("Menú", "Menu") },
    ...SECTIONS.map((s) => tile("menu-" + s.id, ICONS[s.id] || "list", s.label, s.labelEn, "nav." + s.id, s.id === from)),
    tile("menu-refresh", "refresh", "Recargar", "Reload", "refreshCatalog", false),
    ...(ctx && ctx.device === "tv" ? [] : [tile("menu-pin", "add", "Agregar a la pantalla de inicio", "Add to home screen", PIN_TAP, false)]),
    tile("menu-settings", "settings", "Ajustes", "Settings", "openSettings", false),
  ] };
  return shell(ctx, { section: "menu", body, root: { onBack: "nav." + from } });
}
