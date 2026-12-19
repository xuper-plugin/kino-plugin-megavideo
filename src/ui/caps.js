// What the Kino running this plugin draws (apiVersion 35, additive): the screen context carries `caps` (a subset of
// "immersive", "focusDetails") and `insets` (dp). A Kino without them sends neither: the screen then degrades (merged bar,
// static backdrop, no safe-area padding).
const dp = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(n, 400) : 0; };

/** `{ immersive, focusDetails, searchHere, focusLogo, insets: { top, bottom, left, right } }` of a screen context; missing or bad = false / 0. */
export function caps(ctx) {
  const c = ctx && typeof ctx === "object" ? ctx : {};
  const list = Array.isArray(c.caps) ? c.caps : [];
  const i = c.insets && typeof c.insets === "object" ? c.insets : {};
  return {
    immersive: list.includes("immersive"),
    focusDetails: list.includes("focusDetails"),
    searchHere: list.includes("searchHere"),
    focusLogo: list.includes("focusLogo"),
    steadyTimers: list.includes("steadyTimers"),
    lifecycle: list.includes("lifecycle"),
    insets: { top: dp(i.top), bottom: dp(i.bottom), left: dp(i.left), right: dp(i.right) },
  };
}
