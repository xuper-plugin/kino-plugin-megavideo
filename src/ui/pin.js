// The shortcut to MegaVideo on the phone's home screen: the window that offers it once (as Vegeta TV's), and the menu's way to ask for it
// again. Kino asks the launcher and the phone confirms.
import { LOGO, LOGO_ASPECT } from "../logo.js";

const ASKED = "pin1"; // kino.storage: the window was shown on this device (or the card that came before it was answered)

/** The tap that pins it: the `go` sits on the button. An event's answer waits behind whatever is loading, and Kino drops it after 5 s. */
export const PIN_TAP = { go: { addShortcut: true } };

// A tap cannot close a window that came with an answer, but opening a declared one takes it away: this one opens and closes in that
// tap and is never seen.
const OFF = { type: "AlertDialog", key: "pin-off", title: "MegaVideo" };
const CLOSE = { ui: [{ open: OFF.key }, { close: OFF.key }] };

const pinDialog = () => ({
  title: "Agrega MegaVideo a tu pantalla de inicio", titleEn: "Add MegaVideo to your home screen",
  body: [
    { type: "Row", key: "pin-what", gap: 12, crossAxisAlignment: "center", children: [
      { type: "Image", key: "pin-logo", url: LOGO, aspect: LOGO_ASPECT, fit: "contain", w: 64, radius: "medium", alt: "", altEn: "" },
      { type: "Text", key: "pin-text", style: "p", flex: 1, text: "Ábrelo de un toque, sin buscarlo en Kino.", textEn: "Open it with one tap, without looking for it in Kino." },
    ] },
    { type: "Row", key: "pin-buttons", gap: 8, padding: { top: 8 }, crossAxisAlignment: "center", children: [
      { type: "ElevatedButton", key: "pin-yes", flex: 1, labelText: "Agregar", labelTextEn: "Add", onPressed: { ...CLOSE, ...PIN_TAP } },
      { type: "TextButton", key: "pin-no", flex: 1, labelText: "Ahora no", labelTextEn: "Not now", onPressed: CLOSE },
    ] },
  ],
});

/**
 * The `open` answer `out` with the window: once, on a phone, with the home on show. When Telegram's welcome takes this opening, on the
 * next one.
 */
export function offerPin(out, ev) {
  const s = (out && out.state) || {};
  if (!ev || ev.device !== "phone" || s.syncing || (s.tg && s.tg.welcome)) return out;
  try {
    if (kino.storage.get(ASKED)) return out;
    kino.storage.set(ASKED, "1");
  } catch { return out; } // no storage: it would come at every opening
  return { ...out, state: { ...s, pin: 1 }, dialog: pinDialog() };
}

/** The home's tree with what the window's buttons close it with, while it is offered (`state.pin`). */
export const withPin = (tree, state) => (state.pin && tree && tree.body && Array.isArray(tree.body.children)
  ? { ...tree, body: { ...tree.body, children: [...tree.body.children, OFF] } } : tree);
