# MegaVideo

A [Kino](https://github.com/kinotvapp/kino-plugin-archive) plugin: movies and series from many sources in one catalog that
updates itself, from this repository's [`catalog` release](../../releases/tag/catalog). Listed in Kino's plugin store. **Paid**: a one-time Ko-fi contribution unlocks it forever (see
"Paywall"). It plays through
[Kino Resolver](https://github.com/xuper-plugin/kino-plugin-kino-resolver), which the plugin asks to install.

## The catalog (release `catalog`)

The plugin reads a light index and one small file per title. The index (`index-v3.json`, schema 3) holds what the app needs to
list and search every title; a title's links are not in it: the plugin downloads them when the title is opened. A new install
imports about 4 MB of index instead of the 100+ MB of links the older formats carried.

Every file except `index-v3.json` is sealed (see "Sealed files"). The plugin asks the publisher's hosts in this order: its own
router, this repository's `data` branch (served raw), then the `catalog` Release. A file is the host's address plus its `name`; an
index or file one host cannot give is asked from the next. The title files live on the router only.

| File | What it is |
|---|---|
| `index-v3.json` | What exists. Plain JSON, always read first, uploaded last, so it only names files already there. |
| `v3-base-<id>-part-<nn>-<hash>.enc` | The index as of change `base.seq`: the `t:` record of every playable title (and the `t:k` pages of the few series that need them), at most 1.5 MB unpacked per part, the verified titles first, then the newest. No links. |
| `v3-lists-<hash>.enc` | The lists the screens draw from, already computed for `base.seq` (see "Lists"). |
| `v3-chunk-<from>-<to>-<hash>.enc` | Every change numbered `from`..`to`: the `t:` records that changed or left, and a `summary` the plugin applies to its lists. |
| `t/<id % 100, two digits>/<id>.enc` | One title: its links. About 0.5 KB sealed for the median title, 104 KB at most. Fixed name; it is rewritten only when the title's `sv` grows. |

`index-v3.json`:

```json
{ "schema": 3, "cipher": "aes-256-gcm", "head": 500000, "at": "…", "nextAt": "…", "oldest": 490000,
  "base":   { "id": 1, "seq": 496739, "parts": [{ "name": "…", "sha256": "…", "iv": "…", "bytes": 1200000, "titles": 4000 }] },
  "lists":  { "name": "…", "sha256": "…", "iv": "…", "bytes": 300000 },
  "chunks": [{ "name": "…", "from": 496740, "to": 498100, "sha256": "…", "iv": "…", "bytes": 90000 }],
  "home":   { "name": "…", "sha256": "…", "iv": "…", "bytes": 50000, "url": "…" }, "hosts": { } }
```

`nextAt` is when the publisher plans its next publication; `hosts` is the share of plays that worked per host. Parts and chunks
have no `url`; only `home` (the curated rows) keeps one.

Parts and chunks are kept small because the plugin opens one at a time inside Kino's 64 MB script heap. The plugin needs Kino 0.9.94
(`apiVersion` 35, for `catalogLarge`).

The publisher still makes `index.json` and `index-v2.json` (the older formats) for plugins older than 0.6.0. This plugin never reads
them and carries no code for them: a Kino that cannot read the schema-3 index keeps what it has until the plugin is updated.

### Sealed files

Every data file is its gzip encrypted with AES-256-GCM, the 16-byte tag appended, as `kino.crypto.decrypt` takes it. In the index a
file's random 12-byte IV is `iv` (hex); in a title file it travels in the file itself, as its first 12 bytes (a title has no entry
in the index). The key is the manifest's sealed secret `catalogKey` (`use: "cipher-key"`, sealed for this repository): only Kino
opens it, and the plugin's code never sees it. Reading a file named by the index:

```js
const r = await kino.fetch(host + file.name, { timeoutMs: 15000 });               // ≤ 1.2 MB
if (kino.crypto.hash("sha256", r.base64(), { inputEncoding: "base64" }) !== file.sha256) throw …;
const gz = kino.crypto.decrypt("aes-256-gcm", { key: kino.secret("catalogKey"), iv: file.iv, ivEncoding: "hex",
  data: r.base64(), outputEncoding: "base64" });
const doc = JSON.parse(kino.crypto.gunzip(gz));                                    // ≤ 1.5 MB unpacked
```

A title file is checked differently: it has no hash in the index, so the AES-GCM tag is what says it is intact, and the `i` inside
must be the title that was asked for.

The seal only opens when the plugin is installed from this repository's default branch (not `@branch`, not a manifest
URL). The release URLs redirect to GitHub's download hosts (`release-assets.githubusercontent.com`, formerly
`objects.githubusercontent.com`), which the manifest declares.

`test/catalog.test.mjs` does all of the above through the SDK's kino shim against the live release (`MV_FILE=<name>` picks a
file). The kit cannot open a seal: it runs only where `.kino-secrets.json` holds the plain key (`{ "catalogKey": "…" }`,
never committed). `sdk/kino-shim.mjs` here unzips up to 15 MB as the app does (PluginCrypto.MAX_GUNZIP_BYTES); the
upstream kit still says 5 MB.

### File format (schema 3, gzip JSON)

- **Part**: `{ v: 1, upsert: [record, …], remove: [] }`. **Chunk**: the same, with `remove` holding the `t:` and `t:k` ids that left and
  a `summary`: one row `[id, kind, genres, ok, year, languages]` per title it touches, or `[id]` for a title that left the catalog.
  The plugin applies the summary to its lists; the records go into `kino.catalog` as they are.
- **`t:<id>` record** (what search and the rows read): `{ id, title, sort, data }` with `data.k` (`m` movie, `s` series),
  `data.sv` (see below), the year, genres, languages, `ok`, the poster, the TMDB and IMDb ids, and the counts of link blocks the
  title has. A series that needs them also has `t:<id>:k<n>` pages that list its episodes.
- **`sv`**, the title's version: the largest `servers.seq` of the title, dead servers included (without them, removing the newest
  server would lower it and a device would not notice). It follows the servers only, not the metadata: a change of verified
  flag, languages or genres changes the `t:` record (it comes in a chunk) but leaves `sv` and the title file as they were.
- **Lists** (`v3-lists`): `{ v: 1, seq, values }`, `values` being what `buildLists` (`src/catalog/lists.js`) returns: `recentM`,
  `recentS`, `genres`, `buckets`, `cats`, `facets`, `gnames` and `titles`. The publisher and the plugin use the same function.
- **Title file** (`t/…/<id>.enc`): 12-byte iv, ciphertext, 16-byte tag; unpacked it is `{ v: 1, i, sv, upsert: [record, …] }`: the
  title's `t:` record and its link blocks (`v:<id>:<n>` for a movie, `e:<id>:<n>` for a series; its `t:k` pages too). Block 0 carries `sv`. A link block holds the
  servers, with `pre` and `img` tables of its own as the older formats had. The plugin keeps the `sv` it has of each title in
  its block 0.
- A published server is one the catalog believes plays, including one that failed for someone and is waiting for the
  catalog's own check; a reported link appears only after the catalog played it.
- The genre codes are a fixed table the plugin carries (`src/genres.js`, ES and EN names): 1 Anime, 2 Doramas, 3 Documentales,
  4 Animados, 5 Donghua (the categories), then TMDB's genres from 10 (Acción 10 ... Política 32). Codes are never renumbered.
  A base is ordered `ok` (a server verified in the last 30 days) first, then newest (highest id) first, so part 1 holds what is
  verified and the newest.

### How the plugin keeps it (the same rule for every install)

It keeps `baseId` and `seq` (the last change applied), the index it read and when the next read is due. It reads `index-v3.json` when
`nextAt` has passed, measured against the `Date` header of the server's answer (a TV's own clock is often wrong): between 1 and 24 hours
from now, 12 hours without that header, plus up to 30 minutes at random. It never asks sooner than that, except when a file it needs
is gone.

- **No catalog yet** (new install or reinstall), **`schema` changed**, or **too far behind** (`seq + 1 < oldest`): import the current
  base file by file (resumable): `lists` first, then each part, set `seq = base.seq`, then apply the chunks with `to > seq`. A catalog
  that is already there is not cleared: the new index is imported over it, in the background, and everything works on the old one meanwhile. The
  titles its old lists named and the new ones do not are removed.
- **Behind**: download only the chunks with `to > seq` and apply them in order (about 90-140 KB on a normal day). The base is never downloaded again.
- **Up to date** (`head` unchanged): nothing else is downloaded.

Each file goes through one step on every Kino. With **Kino 0.9.97 or later** (`kino.catalog.importFile`) Kino downloads, checks, decrypts,
inflates and writes it, and the plugin only applies the returned `summary` to its lists; on an older Kino the plugin does the same work
itself, in batches of 500 records. The `lists` file is always opened and stored by the plugin. Every file is checked against its `sha256` before it
is applied. If a host fails, the next one is tried at once; the retry waits (5 s, doubling) only after every host has failed. A file gone
from every host, or with a wrong hash, makes the plugin read the index again. This plugin declares no background `job`: the steps run from
Kino's setup, from the screen, and from a short step at most once a minute when Kino loads its Home.

**A title's links** are downloaded when it is opened: `prepare` (when the person stays a moment on the page), `details`, `episodes` and `resolve` all
call the same function, which downloads the title file if its blocks are missing or the index's `sv` is greater than the stored one. The
title's blocks are written in one operation and the ones left over are removed. It always uses the plugin's own JavaScript path, not
`importFile`, which takes one import at a time and would collide with the index's. A title is asked for at most once every 10 minutes;
a copy older than the stored one (raw's cache lasts about 5 minutes) is not used. If the download fails, the stored links are used;
with none, the title says it is unavailable and asks to try again. If no link plays, the file is asked again at once (not through the
index), once per 10 minutes per title.

A new base comes out every ~90 days (or when the chunks since the last one weigh more than half of it); installs that already have a
catalog keep using chunks. The last two bases and ~120 days of chunks stay published.

### What the screen shows

- **Sections** (the Cine interface, below): Inicio, Películas, Series, Anime (Donghua is a row inside it), Doramas, Documentales,
  Animados, Donghua, Explorar and Seguir viendo. A kind or a category has a hero (titles with a backdrop) and rows of at most 12: the
  newest, then a genre per row (at most 6, the most populated first). A category has its history, its Películas and Series, then its
  genres. Refs: `browse:g:<m|s|a|c<cat>>:<code>` (one kind, both kinds, or a genre inside a category); the first refs with names
  (`browse:genre:...`) still answer.
- **Only what plays**: a row shows the `ok` titles first, and only them when there are 6 or more; with fewer it is
  completed with the newest unverified. A movie whose copies ALL failed on this phone (not for lack of time) is hidden for
  7 days (`noCopy` in `kino.storage`, at most 500, cleared when it plays). That error carries
  `tried: [{ url, referer, state: "dead" | "failed" | "timeout" }]` (at most 12) for Kino to report.
- **Only what TMDB knows**: a row (the curated ones too), home() and the hero show only titles with a TMDB or an IMDb id and a
  poster, the rule of every Home famili makes; the next titles of the list take their place (a row reads 12 more than it shows).
  Seguir viendo keeps whatever played.
- **Lists** (`src/catalog/lists.js`): besides `recentM`, `recentS` and `genres`, sync keeps `buckets` (`{ key: [okIds,
  restIds] }`, each part newest first and cut to 150: a row never needs more, and "ver todo" of a genre inside a category
  tab pages at most 300) and `cats` (counts, to know the tabs). "Ver todo" of a genre of a kind goes through its bucket
  first, then the (2000-id) genre list. Lists are keyed by genre code. `listsV` marks the format: a catalog made by an
  older plugin is installed again (the base is fast to install now).
- **Explorar**: its menu entry (the TV's nav too) opens the route `explore`, drawn inside the Cine frame: Tipo, Categoría, Género, Año (the last 8 years and
  decades), Idioma, Solo verificados, Orden (más nuevos with the verified first, año, A-Z) and "Limpiar filtros", with a
  count and a `titleGrid` of 60 per page that grows by scrolling. The lists are `facets` (kind, year and language buckets,
  600 ids per part) and `genres`, intersected; the titles are read to check every filter and sorted in memory (A-Z is a
  sort of what passed, not Kino's catalog order). It reaches the newest titles of each list, not the whole catalog.
- **famili's Home** (`home-screen.json.gz` in the `catalog` release, plain gzip JSON, ~45 KB): the home data (`HomeData`, every
  section's rows, the hero, the logos) of the whole catalog as a new install with no history reads it. famili makes it every 3 h
  (`~/megavideo-home-publish.sh`, systemd user `megavideo-home.timer`): `scripts/gen-home.mjs` runs this plugin's own import and
  `loadHome` through the kit's kino, so it is always what the phone would draw. A phone with no home data (a new install, or a
  catalog that went away) downloads it first (`fetchPreHome`, 8 s) and keeps it marked `pre`: `setupStatus` is ready with it,
  the screen opens on its rows at once, and the catch-up timer imports the whole base behind them ("Importando catálogo… N %").
  It is never read again from a partial catalog: the phone's own Home replaces it when the import ends. Search stays off until
  then (`status().ready`). A title of it that is not imported yet answers "Este título todavía se está importando" (`unavailable`).
  Without the file (or when it fails), the first load is the one below.
- **First load**: Kino holds every call to the plugin until `setupStatus` says ready, so the plugin says it as soon as the
  catalog is usable (the `lists` file and part 1 of the index are in: `status().usable`) or there is home data to draw; `setupRun` is done then too. The first screen
  and the titles on it can be opened before the index finishes: a title's links come from its own file. The rest of the index imports behind the
  screen's rows through the catch-up timer (1 s timer, 3 s steps, with a backoff when every host has failed) with the label
  "Importando catálogo… N %"; the rows work on what is in, and search turns on when the last part is. A part is opened once: the
  parsed file is kept in memory between steps (Kino keeps a plugin's runtime between calls, 5 minutes idle) and re-opened from the stored copy
  when the runtime was discarded. The gate's tick chains a second step after a quick download only when the event still has time for
  a whole download (steps take an event `deadline`). Steps log `[mv] step …` timing lines (download, open, upsert) through
  `kino.log` when they take 300 ms or more.

- **Curated rows** (`index.home`, a small sealed file read with the index and kept in `kino.storage` under `home`, at most 50 KB):
  `{ v: 1, at, rows: [{ r, ids }] }`, row codes 1 Tendencias, 2 Películas en tendencia, 3 Series en tendencia, 4 Nuevos
  capítulos este mes, 5 Estrenos, 6 Series estrenadas este mes, 7 y 8 Las más vistas (películas, series), at most 40 ids each.
  Optional `logos: { "<title id>": "<TMDB file_path>" }` (at most 100, a path like `/abc.png`): the hero shows the title's logo
  (`https://image.tmdb.org/t/p/w500` + path, contain, left) instead of its text; only for the titles the hero can show. The TV's title
  slot is text only, so with `focusDetails` the TV keeps the text.
  They come first on Kino's home; the Cine home reads rows 1, 4 and 5 and the Películas / Series sections also 2 and 3 (their own
  Top 10 and hero), with the mixed row cut to the section's kind: only titles that are imported and not hidden, and only rows with 4 or more. "Ver todo": `browse:h:<m|s|a>:<row>`.
  An index without `home`, a download that fails or a file that does not match keeps the last rows.
- **Seguir viendo**: the plugin's own history (no `library` permission): a `resolve` that gives a stream stores
  `{ id, kind, s?, e?, at }` in `kino.storage` (`seen1`, 40 titles, newest first, a series by its latest episode; Kino
  sometimes preloads the next one, which counts). First row on home() and on the kind's and category's sections, and the whole list as a grid in Seguir viendo; a series
  card has the badge "T1 · E5" ("S1 · E5"; the badge is written at load, so a change of the app's language reads the data again).
  A card cannot carry an episode ref (it opens the title's page); "Ver ahora" on a series is `go.play` of its `s:<id>` ref, and Kino
  opens the series page, which offers to go on.

### The Cine interface (`src/ui/`)

MegaVideo draws its own screens (std stays for the resolver's install gate and Settings): a phone and a TV layout over the same
data, with Kino's apiVersion 35 screen capabilities detected at run time.

- **Frame** (`shell.js`): with `caps` `immersive` (Kino 0.9.94) the screen is full bleed: a floating pill "MEGAVIDEO ▾" top left opens the
  menu, Search (Kino's own `go.searchScreen`) sits left of Kino's floating Close, all clear of `insets`. The TV has a top text nav
  (Inicio · Películas · Series · Anime · Doramas · Explorar · Buscar · Más). Without the capabilities (an older Kino, or a build that
  lacks them) it degrades to one merged AppBar (arrow, wordmark, menu, Search, Ajustes), a static backdrop and no safe-area
  padding; nothing is unreachable. `searchScreen` opens Kino's search, which is not narrowed to MegaVideo.
- **Inicio is always "La cartelera"** (`cartelera.js`, `carteleraTv.js`): drawn from `cartelera.json.gz` (`scripts/gen-cartelera.mjs`,
  release `catalog`), kept whatever its age until a good one replaces it. With no file, the same design is built from the home data's
  rows (`carteleraFromRows`: the featured titles, the Top 10, the plain rows with their titles; no premieres by date). With neither:
  its loading page, or one sentence and Retry. A failed file is asked for again on the next opening and every 3 minutes with it open.
- **Sections** (`home.js`, `tv.js`, `section.js`, `rows.js`, `hero.js`): the hero carousel, Seguir viendo, Top 10 (giant
  numbers: small PNGs from `scripts/render-ui-art.mjs`), Nuevos capítulos, "¿Qué te provoca?", Estrenos and the rest. On the TV
  with `focusDetails` the backdrop, title, line and play button are slots Kino fills from the focused card's `focusData` (no call to
  the plugin). Menu (`menu.js`): every destination plus Ajustes, Back returns to where it was opened.
- **Data** (`src/data/home.js`): a pure view of `HomeData`, read by an event (`homeTick`) and kept in memory and in `kino.storage`
  (`ui1:home`, up to 900 000 characters; a copy that had to be cut is marked `partial` and read again after a restart). The data
  is read again when the catalog, the curated rows, the history, the hidden titles or the language change, or after 10 minutes.
- **Limits and cache**: every tree has at most 600 nodes, 24 animated nodes and depth headroom of 2; `sectionTree` keeps the tree of
  each section but Inicio (device, caps, data version) so a revisit is the same object.
- **Insets**: the rows clear side insets up to 48 dp (the top of Kino's spacing scale: a padding off it is dropped); the hero's text is
  positioned and clears any inset.
- **Measured** (`test/ui-sections.test.mjs`, `test/ui-home-tv.test.mjs`, a 40 000-title catalog, Node): a `nav.*` event answers in under
  1 ms; with the data load and the first draw a section switch takes about 10-35 ms; the home data is about 79 000 characters.
  Largest trees: phone 123 nodes (Inicio, caps off; 122 with caps), a kind section 88; TV about 90-160 nodes for the sections of the
  tests and 265 with fourteen rows (with focusDetails every card is a `titleCard` node carrying its `focusData`: Kino ignores it on a
  titleRail's items; the limit is 600).

### Home-screen widget (`src/widget.js`)

`widget()` feeds Kino's Android home-screen widget (additive in apiVersion 35, the `homeWidget` capability). Kino calls it in the
background (20 s, no screen), so it answers only from what is stored, with no network: "Seguir viendo" when the person has history
(a series' subtitle is its episode, "T2 · E5" / "S2 · E5"); else the curated row 4 (Nuevos capítulos), else row 1 (Tendencias); at most 6
titles, none hidden on this phone, each `{ title, subtitle?, image?, ref, kind, id }` (a series' ref is `s:<id>`). The picture is
offered only on a host the manifest declares (`image.tmdb.org`, the posters' CDN); a poster on another host goes without picture.
**It is not active yet**: the capability is not in `kino-plugin.json` until the SDK copy knows `homeWidget` (it ships with Kino 0.9.94); then
it is added to `capabilities` and the widget starts to be fed.

## Welcome (`src/paywall.js`)

Support is voluntary (owner's decision, 2026-12-02). The first time, the screen shows an invitation to support the server
on Ko-fi or Cafecito, and "Ingresar ahora" lets the person in with no payment and no check (it stores `supporter` in
`kino.storage`). Until then `home`, `search` and `resolve` stay closed, so everyone sees the invitation once.
`https://flow.xkplugins.site` still receives the Ko-fi notices at `/kofi`; the plugin no longer calls it.
**MegaVideo stays signed with the xuper-plugin author key** (`E04E-EA25-1A34-290E`), or Kino refuses its updates.

## Develop

The code lives in `src/` (`src/catalog/`: `release.js` reads and opens the sealed files, `records.js` turns them into
`kino.catalog` records, `sync.js` applies the rule above one bounded step at a time); `plugin.js` is generated from it.

```
npm install
npm run build        # src/ -> plugin.js
npm test             # node --test test/*.test.mjs
npm run validate     # build + node sdk/validate.mjs . --repo xuper-plugin/kino-plugin-megavideo
node sdk/seal.mjs --sign --repo xuper-plugin/kino-plugin-megavideo --manifest kino-plugin.json --key <xuper-plugin author key>
```

**Sign after every build, as the last step before committing** (any change to `plugin.js` or the version): the signature
covers `plugin.js` byte for byte. An unsigned or stale signature makes Kino refuse the update, and a plugin signed with any
other key is refused as an update. The author key never enters the repository.

`test/catalog.test.mjs` reads the live release and runs only where `.kino-secrets.json` holds the plain catalog key (see
"Sealed files"); every other test uses sealed fixtures built in the test.
