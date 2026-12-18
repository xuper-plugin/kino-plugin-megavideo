// The existing tests exercise the plugin as a supporter's: every kino a test installs reports a verified supporter, unless the
// test sets globalThis.__realSupporter (the paywall tests do).
import { key } from "./helpers.mjs";
let current;
Object.defineProperty(globalThis, "kino", {
  configurable: true,
  get: () => current,
  set(v) {
    if (!v || !v.storage) { current = v; return; }
    const get = v.storage.get;
    // The shim now has kino.catalog.importFile; these tests drive the plugin's own (JS) path unless native.test.mjs marks its mock.
    if (v.catalog && v.catalog.importFile && !v.catalog.importFile.__mock) v = { ...v, catalog: { ...v.catalog, importFile: undefined } };
    // the title files and the lists are opened with the sealed key: the fake release's
    const secret = (name, ...a) => (name === "catalogKey" ? key : v.secret(name, ...a));
    current = { ...v, secret, storage: { ...v.storage, get: (k) => (k === "supporter" && !globalThis.__realSupporter ? { at: 1 } : get(k)) } };
  },
});
