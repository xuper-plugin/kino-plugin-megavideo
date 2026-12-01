# MegaVideo

A [Kino](https://github.com/kinotvapp/kino-plugin-archive) plugin: movies and series from many sources in one catalog that
updates itself, from this repository's [`catalog` release](../../releases/tag/catalog). **In testing**: not listed in
Kino's plugin store yet (`discoverable: false`). It plays through
[Kino Resolver](https://github.com/xuper-plugin/kino-plugin-kino-resolver), which the plugin asks to install.

## The catalog (release `catalog`)

Every file is at `https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/<name>`.

| File | What it is |
|---|---|
| `index.json` | What exists. Plain JSON. Always read first; uploaded last, so it only names files already there. |
| `base-<id>-part-<nn>.json.gz.enc` | The whole catalog as of change `base.seq`: every playable title with its live servers, whole titles per part, many parts (each ≤ 3 MB unpacked, ≤ 1.2 MB sealed). |
| `chunk-<n>-<from>-<to>.json.gz.enc` | Every change numbered `from`..`to`, each in its current (absolute) state (≤ 3 MB unpacked, ≤ 1.2 MB sealed). The last chunk is open: it grows once a day and is uploaded under a new name (the old one is removed) until it passes ~2.5 MB unpacked, then it is sealed and never changes. |

Parts and chunks are kept small because the plugin opens one at a time inside Kino's 64 MB script heap (the unpacked
text is held about twice while it is parsed). The plugin needs Kino 0.9.94 (`apiVersion` 35, for `catalogLarge`).

`index.json`:

```json
{ "schema": 1, "cipher": "aes-256-gcm", "head": 182340, "at": "…",
  "base":   { "id": 3, "seq": 150000, "parts": [{ "name": "…", "url": "…", "sha256": "…", "bytes": 3400000, "iv": "…", "titles": 9500 }] },
  "chunks": [{ "n": 41, "from": 150001, "to": 158200, "name": "…", "url": "…", "sha256": "…", "bytes": 1000000, "iv": "…", "sealed": true }],
  "oldest": 120001 }
```

### Sealed files

Every data file is its gzip encrypted with AES-256-GCM: a random 12-byte IV per file (`iv` in the index, hex) and the
16-byte tag appended, as `kino.crypto.decrypt` takes it. The key is the manifest's sealed secret `catalogKey`
(`use: "cipher-key"`, sealed for this repository): only Kino opens it, and the plugin's code never sees it. Reading a file:

```js
const r = await kino.fetch(file.url, { timeoutMs: 15000 });                       // ≤ 1.2 MB
if (kino.crypto.hash("sha256", r.base64(), { inputEncoding: "base64" }) !== file.sha256) throw …;
const gz = kino.crypto.decrypt("aes-256-gcm", { key: kino.secret("catalogKey"), iv: file.iv, ivEncoding: "hex",
  data: r.base64(), outputEncoding: "base64" });
const doc = JSON.parse(kino.crypto.gunzip(gz));                                    // ≤ 3 MB unpacked
```

The seal only opens when the plugin is installed from this repository's default branch (not `@branch`, not a manifest
URL). The release URLs redirect to GitHub's download hosts (`release-assets.githubusercontent.com`, formerly
`objects.githubusercontent.com`), which the manifest declares.

`test/catalog.test.mjs` does all of the above through the SDK's kino shim against the live release (`MV_FILE=<name>` picks a
file). The kit cannot open a seal: it runs only where `.kino-secrets.json` holds the plain key (`{ "catalogKey": "…" }`,
never committed). `sdk/kino-shim.mjs` here unzips up to 15 MB as the app does (PluginCrypto.MAX_GUNZIP_BYTES); the
upstream kit still says 5 MB.

### File format (schema 1, gzip JSON)

- `pre`: `[[prefix, host, referer|null], …]`. A **server** is `[preIndex, rest, flags]`, or `[preIndex, rest, flags, kbps]`
  when its speed is known (the median kbps people got in the last 7 days: sort by it for "best first"); its URL is
  `prefix + rest`, and `referer` (when there is one) goes with it to the resolver.
- `img`: `[prefix, …]`. A **picture** is `[imgIndex, rest]`.
- `flags`: the language letter (`L` latino, `E` castellano, `S` subtitulado, `O` original, `?`) and the quality mask in
  base 36 (1 = 360, 2 = 480, 4 = 720, 8 = 1080, 16 = 2160; 0 unknown). `"L8"` = latino 1080p.
- **Title**: `{ i: id, k: "m"|"s", t: name, o?: original name, y?: year, tm?: TMDB id, im?: IMDb id, g?: genres, ok?: 1,
  p?: poster, b?: backdrop, s?: [server] (movie), e?: [[season, episode, [server]]] (series) }`. `s` and `e` only in a base.
- `g`: a JSON array of integer genre codes (at most 5, the category first) from a fixed table the plugin carries
  (`src/genres.js`, ES and EN names): 1 Anime, 2 Doramas, 3 Documentales, 4 Animados, 5 Donghua (the categories), then TMDB's
  genres from 10 (Acción 10 ... Política 32). Codes are never renumbered; a `g` that is still text (older data) is ignored.
  `ok`: 1 when the title has a server verified in the last 30 days, absent otherwise. `l`: the languages with an active
  server, letters in the fixed order `LES` (L latino, E castellano, S subtitulado), absent when unknown. A change of `ok`,
  `g` or `l` is a change of the title (it comes in a chunk). A base is ordered `ok` first, then newest (highest id) first,
  so part 1 holds what is verified and the newest.
- **Base**: `{ v: 1, type: "base", base, part, parts, seq, pre, img, titles }`.
- **Chunk**: `{ v: 1, type: "chunk", n, from, to, pre, img, titles, servers }`; `titles` has the metadata of every title the
  chunk touches, and `servers` is `[[titleId, season|null, episode|null, preIndex, rest, flags, alive, kbps?]]`. A server
  is known by its URL inside its title and episode: `alive` 1 adds or updates it (with `kbps` when known), 0 removes it.
- A published server is one the catalog believes plays, including one that failed for someone and is waiting for the
  catalog's own check; a reported link appears only after the catalog played it.

Each file has its own `pre` and `img`: a part or a chunk is read alone. Every part and chunk, unpacked, is at most ~3 MB
(≤ 1.2 MB sealed); a big base is many parts.

### How the plugin keeps it (the same rule for every install)

It keeps `baseId` and `seq` (the last change applied) and reads `index.json` at most every 6 hours:

- **No catalog yet** (new install or reinstall), **`schema` changed**, or **too far behind** (`seq + 1 < oldest`): download
  the current base part by part (resumable), set `seq = base.seq`, then apply the chunks with `to > seq`.
- **Behind**: download only the chunks with `to > seq` and apply them in order. The base is never downloaded again.
- **Up to date** (`seq == head`): nothing.

Every file is checked against its `sha256` before it is applied. A new base comes out every ~90 days (or when the chunks
since the last one weigh more than half of it); installs that already have a catalog keep using chunks. The last two bases
and ~120 days of chunks stay in the release.

### What the screen shows

- **Tabs**: Películas, Series, Anime, Doramas, Documentales, Animados (a tab with no titles is not shown; Donghua is a row
  inside Anime, and the Anime tab shows when Anime or Donghua has titles). Each has a slider (titles with a backdrop, `ok` first; std shows at most its `MAX_SLIDES`) and rows of at
  most 12: the newest, then a genre per row, the most populated first. A category tab has Películas and Series of that
  category, then its genres. Refs: `browse:g:<m|s|a|c<cat>>:<code>` (one kind, both kinds, or a genre inside a category tab); the first
  refs with names (`browse:genre:...`) still answer.
- **Only what plays**: a row shows the `ok` titles first, and only them when there are 6 or more; with fewer it is
  completed with the newest unverified. A movie whose copies ALL failed on this phone (not for lack of time) is hidden for
  7 days (`noCopy` in `kino.storage`, at most 500, cleared when it plays). That error carries
  `tried: [{ url, referer, state: "dead" | "failed" | "timeout" }]` (at most 12) for Kino to report.
- **Lists** (`src/catalog/lists.js`): besides `recentM`, `recentS` and `genres`, sync keeps `buckets` (`{ key: [okIds,
  restIds] }`, each part newest first and cut to 150: a row never needs more, and "ver todo" of a genre inside a category
  tab pages at most 300) and `cats` (counts, to know the tabs). "Ver todo" of a genre of a kind goes through its bucket
  first, then the (2000-id) genre list. Lists are keyed by genre code. `listsV` marks the format: a catalog made by an
  older plugin is installed again (the base is fast to install now).
- **Explorar**: a button in each tab's bar opens the route `explore`: Tipo, Categoría, Género, Año (the last 8 years and
  decades), Idioma, Solo verificados, Orden (más nuevos with the verified first, año, A-Z) and "Limpiar filtros", with a
  count and a `titleGrid` of 60 per page that grows by scrolling. The lists are `facets` (kind, year and language buckets,
  600 ids per part) and `genres`, intersected; the titles are read to check every filter and sorted in memory (A-Z is a
  sort of what passed, not Kino's catalog order). It reaches the newest titles of each list, not the whole catalog.
- **First load**: Kino holds every call to the plugin until `setupStatus` says ready, so the plugin says it as soon as the
  catalog is usable (part 1 of the base is in: `status().usable`); `setupRun` is done then too. The rest imports behind the
  screen's rows through the catch-up timer (1 s timer, 3 s steps, with a backoff when a step fails) with the label
  "Importando catálogo… N %"; search and rows work on what is in. A background `job` cannot do it: jobs may not use
  `kino.catalog`. A part is opened once: the parsed file is kept in memory between steps (Kino keeps a plugin's runtime
  between calls, 5 minutes idle) and re-opened from the stored copy when the runtime was discarded. The gate's tick chains a
  second step after a quick download only when the event still has time for a whole download (steps take an event
  `deadline`). Steps log `[mv] open …` and `[mv] step …` timing lines (download, open, build, upsert, lists) through
  `kino.log` when they take 300 ms or more.

- **Curated rows** (`index.home`, a small sealed file read with the index and kept in `kino.storage` under `home`, at most 50 KB):
  `{ v: 1, at, rows: [{ r, ids }] }`, row codes 1 Tendencias, 2 Películas en tendencia, 3 Series en tendencia, 4 Nuevos
  capítulos este mes, 5 Estrenos, 6 Series estrenadas este mes, 7 y 8 Las más vistas (películas, series), at most 40 ids each.
  They come first on Kino's home and on the Películas / Series tabs (the rows of the tab's kind, and the mixed row cut to
  it): only titles that are imported and not hidden, and only rows with 4 or more. "Ver todo": `browse:h:<m|s|a>:<row>`.
  An index without `home`, a download that fails or a file that does not match keeps the last rows.
- **Seguir viendo**: the plugin's own history (no `library` permission): a `resolve` that gives a stream stores
  `{ id, kind, s?, e?, at }` in `kino.storage` (`seen1`, 40 titles, newest first, a series by its latest episode; Kino
  sometimes preloads the next one, which counts). First row on home() and on the kind's tab (and the category's), a series
  card with the badge "T1 · E5" ("S1 · E5"). A card cannot carry an episode ref (it opens the title's page).

## Develop

The code lives in `src/` (`src/catalog/`: `release.js` reads and opens the sealed files, `records.js` turns them into
`kino.catalog` records, `sync.js` applies the rule above one bounded step at a time); `plugin.js` is generated from it.

```
npm install
npm run build        # src/ -> plugin.js
npm test             # node --test test/*.test.mjs
npm run validate     # build + node sdk/validate.mjs . --repo xuper-plugin/kino-plugin-megavideo
```

`test/catalog.test.mjs` reads the live release and runs only where `.kino-secrets.json` holds the plain catalog key (see
"Sealed files"); every other test uses sealed fixtures built in the test.
