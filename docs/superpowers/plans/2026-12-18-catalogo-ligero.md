# Catálogo ligero Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Old TVs load MegaVideo's catalog from a ~4 MB title index, and download each title's links only when that title is opened.

**Architecture:** The publisher adds a schema-3 index (`t:` records only) and one sealed file per title, on the router, this repo's `data` branch and the Release. The plugin imports the index through the existing file-import step (Kino's `importFile`, or JS on older Kinos) and fetches title files through a new module used by `prepare`, `episodes` and `resolve`. The v1 and v2 import paths leave the plugin.

**Tech Stack:** JavaScript ESM (QuickJS in Kino, Node 22 for tests and the publisher), esbuild, `node --test`, SQLite through `kino.catalog`.

**Spec:** `docs/superpowers/specs/2026-12-18-catalogo-ligero-design.md`

## Global Constraints

- No Kino app change. `apiVersion` stays 35. No new dependency.
- Every published file except `index-v3.json` is AES-256-GCM with the existing `catalogKey`. Never log, print or commit the key.
- Index parts: at most 1.5 MB unpacked each, `ok` titles first, then newest; `t:` and `t:k` records only; no `summary`.
- Title file: `t/<id % 100, two digits>/<id>.enc` = 12-byte iv + ciphertext + 16-byte tag; inside, gzip of `{ v: 1, i, sv, upsert: [...] }`.
- `sv` = max `servers.seq` of the title, dead servers included.
- Wait between index reads: from `nextAt` and the response's `Date` header, clamped to 1-24 h; 12 h without the header.
- Refetch floor per title: 10 minutes. `resolve` has 20 s in total.
- The new plugin never reads `index.json` or `index-v2.json`. The server keeps publishing both.
- Commits as `xuper-plugin`, with no co-author line. Work on branch `catalogo-ligero`; nothing is pushed or released without the owner's word.
- Comments explain only a why the code cannot show. The code's language is English; texts for people are Spanish and English.

## File layout on the server (the contract between both halves)

`ROUTER = https://router.xkplugins.site/`
`RAW = https://raw.githubusercontent.com/xuper-plugin/kino-plugin-megavideo/data/` (this repo's `data` branch; no `megavideo-data` repo will exist, owner's decision)
`REL = https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/`

`HOSTS = [ROUTER, RAW, REL]` for the index and the files it names. The title files live only on the router (`TITLE_HOSTS = [ROUTER]`); a main host that holds both will go first before the release.

`index-v3.json`:

```json
{ "schema": 3, "cipher": "aes-256-gcm", "head": 500000, "at": "ISO", "nextAt": "ISO", "oldest": 490000,
  "base": { "id": 1, "seq": 496739, "parts": [{ "name": "v3-base-1-part-01-<hash>.enc", "sha256": "…", "iv": "…", "bytes": 1, "titles": 4000 }] },
  "lists": { "name": "v3-lists-<hash>.enc", "sha256": "…", "iv": "…", "bytes": 1 },
  "chunks": [{ "name": "v3-chunk-<from>-<to>-<hash>.enc", "from": 1, "to": 2, "sha256": "…", "iv": "…", "bytes": 1 }],
  "home": { "name": "…", "sha256": "…", "iv": "…", "bytes": 1, "url": "…" }, "hosts": {} }
```

- Files have no `url` (except `home`, unchanged): the plugin builds `ROUTER + name`, then `RAW + name`, then `REL + name`.
- Parts: `{ v: 1, upsert: [...], remove: [] }`. Chunks: the same plus `summary`, rows `[i, k, g, ok, y, l]`, or `[i]` for a title that left; `remove` holds its `t:` and `t:k` ids.
- `lists`: `{ v: 1, seq, values: <the object buildLists returns> }`.
- Every `t:` record's data has `sv`. Block 0 of a title file (`v:<id>:0` or `e:<id>:0`) has `sv` in its data too.

## Review Focus

1. A title opened for the first time while the index is still importing: it plays; nothing answers "busy".
2. A TV with a wrong clock (1970, or years ahead): it neither asks on every open nor stops asking forever. Task 3.
3. raw serves the previous copy of a title file for a few minutes: it plays, and is not marked current. Task 2.
4. A series opened before, and then an episode is added: the list shows it, and playing it downloads the new file instead of answering "no copy". Task 5.
5. An install in the middle of a v1 or v2 import when the plugin updates: it lands on the new index with its history and settings intact. Task 4.

---

### Task 0: Measure and test the hosting (gate)

**Owner:** the `Linux` session (famili), with the owner for the TV. No plugin code.

- [ ] **Step 1:** Old TV, with the owner's permission before any data is cleared: Kino version, time to the Home, to a playable Home title and to search, and the time per step. Base 5 must be live. Record in `docs/superpowers/specs/2026-12-18-medicion-tv.md`.
- [ ] **Step 2:** Push Task S1's output to this repo's `data` branch and to the router (no `megavideo-data` repo will exist).
- [ ] **Step 3:** From the TV's network, read 200 title files in a row from raw. Pass: no refusal, and 95 % under 1 s. A new push is visible in under 15 minutes.
- [ ] **Step 4:** Test a second host, outside GitHub, that holds everything (index, parts, chunks, `lists`, title files), with the same 200 reads. Record the URL form that works. The owner picks the host.

If the TV shows that the slow part is not the import, stop and revisit the spec. If Step 3 fails, switch to the 500 KB packs named in the spec.

### Task 1: The lists as a pure function

**Files:**
- Modify: `src/catalog/lists.js`, `src/catalog/sync.js` (`listAdd`, `listDrop`, `saveLists`)
- Test: `test/lists.test.mjs`

**Interfaces:**
- Produces, in `lists.js`, pure and importable by the publisher:
  - `emptyLists(): L`; `addTo(L, id, kind, g, ok, y, l, now?)`; `dropFrom(L, id)`, the bodies of today's `listAdd` / `listDrop`
  - `listValues(L): { recentM, recentS, genres, buckets, cats, facets, gnames, titles }`, plain values in the exact shape `saveLists` stores today, cutting each set as it does today
  - `buildLists(rows, now?)`: `listValues` of the rows `[i, k, g, ok, y, l]`
  - `GENRE_CAP` moves here.
- `sync.js` `saveLists(L)` only writes `listValues(L)` to storage.

- [ ] **Step 1: Write the failing test** in `test/lists.test.mjs`

```js
test("buildLists gives what sync stores for the same titles", () => {
  const now = Date.UTC(2026, 11, 18);
  const v = buildLists([["3", "m", [10], 1, 2026, "LE"], ["9", "s", [1, 10], 0, 2019, "S"], ["5", "m", [10], 0, 2026, ""]], now);
  assert.deepEqual(v.recentM, ["5", "3"]);
  assert.deepEqual(v.recentS, ["9"]);
  assert.deepEqual(v.genres, { 1: ["9"], 10: ["9", "5", "3"] });
  assert.deepEqual(v.buckets["m/10"], [["3"], ["5"]]);
  assert.deepEqual(v.facets["y:m:2026"], [["3"], ["5"]]);
  assert.deepEqual(v.cats, { m: 2, s: 1, 1: 1 });
  assert.deepEqual(v.gnames, [10]);
  assert.equal(v.titles, 3);
});
```

- [ ] **Step 2:** Run `node --import ./test/preload.mjs --test test/lists.test.mjs`. Expected: FAIL, `buildLists` is not exported.
- [ ] **Step 3:** Move the code and export the functions above.
- [ ] **Step 4:** Run `npm test`. Expected: 0 failures (behavior unchanged).
- [ ] **Step 5:** Commit: `refactor: las listas del catálogo se calculan en una función pura`

### Task S1: Publish schema 3 (server)

**Owner:** the `Linux` session, in `~/catalog-sources/db/publish.mjs`, with its vendored `records.js` and Task 1's `lists.js` and `genres.js`.

**Interfaces:**
- Consumes: `titleRecords` (existing), `buildLists` (Task 1).
- Produces: the file layout above.

- [ ] **Step 1:** Selftest first, on a small fixture database: a title's `sv` rises when its newest server dies; a change only in `titles` leaves its file byte-identical; a changed title gets a new iv; a merged title leaves through a chunk's `remove` and its file stays; every part is at most 1.5 MB unpacked; `lists.values` equals `buildLists` of the base's rows.
- [ ] **Step 2:** Implement behind a `--v3` flag, with `--dry`. Title files are cached by `(id, sv)`, so an unchanged title reuses its sealed bytes.
- [ ] **Step 3:** Upload order: title files, parts, chunks and `lists`, and `index-v3.json` in the last commit. Daily commits keep their parent; past ~100 MB of history, one orphan commit replaces it. The index, parts, chunks and `lists` also go to the Release `catalog`, the index last. Files of titles that left stay at least 30 days.
- [ ] **Step 4:** `index.json`, `index-v2.json`, their files and `data-branch-push.sh` stay as they are: compare their output before and after with `--dry`.
- [ ] **Step 5:** Two publications a day (owner, 2026-12-18), at hours chosen from when famili's data changes; `nextAt` names the next one.
- [ ] **Step 6:** Run one dry publication and report: count, total size, number and size of parts, `lists` size, time. Publish only after the review of that report.

### Task 2: One title's file

**Files:**
- Create: `src/catalog/titlefile.js`
- Modify: `src/catalog/release.js` (export `ROUTER`, `RAW`, `REL`, `HOSTS`, `TITLE_HOSTS`)
- Test: `test/titlefile.test.mjs`; `test/helpers.mjs` gains `sealTitle(doc): Buffer` (iv + body + tag)

**Interfaces:**
- Produces:
  - `titlePath(id: string): string | null`: `"t/07/107.enc"`; null unless `id` is 1 to 15 digits
  - `ensureTitle(id, { force?: boolean, timeoutMs?: number, key?: string }): Promise<"fresh" | "updated" | "kept" | "missing">`. Never throws. `fresh`: nothing to do; `updated`: new blocks stored; `kept`: not current, but local blocks exist; `missing`: no blocks at all
- Freshness: block 0 exists, has `sv`, and `t.sv <= block0.sv`. A block 0 without `sv` (an older install) is never fresh, and it is what `kept` falls back to. A file whose `sv` is not greater than the stored block 0's `sv` writes nothing (raw can serve a previous copy): `fresh` if the title is fresh by the index, else `kept`; so `updated` always means new links, with or without `force`.
- Download: each host in `TITLE_HOSTS` in order (today only the router; Task 0 Step 4 may add a second one). The first 16 base64 characters are the iv. `doc.i` must equal `id` and `doc.v` must be 1; anything else counts as a failed download.
- Write: one upsert of the file's records (in batches of 500), then remove the title's blocks past the new count. The file's `t:` is written only when there is no local `t:` or `doc.sv > t.sv`.
- A file whose `sv` is below the index's is stored with its own `sv`, so it stays not fresh.
- Floor: an in-memory `Map` of id to the last time a host gave a valid file (a failed download sets none); inside 10 minutes there is no new download, with or without `force`. With several hosts left, each gets at most the time left divided by the hosts left. Concurrent calls for one id share one promise.

- [ ] **Step 1: Write the failing tests**, one per name:
  - `"first open: downloads the file, stores its blocks, then is fresh with no request"`: `"updated"`, then `"fresh"`; one fetch
  - `"a title not in the index yet gets its t: from the file"`
  - `"a newer sv in the index downloads again and removes surplus blocks"`: 3 blocks become 1; `e:7:1` and `e:7:2` are gone
  - `"an old raw copy is used and stays not fresh; no second request for 10 minutes"`
  - `"offline with blocks of an older install: kept; offline with none: missing"`
  - `"a tampered file, another title's file and a non-numeric id never reach kino.catalog"`: `"missing"`, and the record count is unchanged
  - `"two calls at once make one request"`
- [ ] **Step 2:** Run `node --import ./test/preload.mjs --test test/titlefile.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: archivo por título, descargado al abrirlo`

### Task 3: The schema-3 index, and nothing older

**Files:**
- Modify: `src/catalog/sync.js`, `src/catalog/release.js`, `test/helpers.mjs`, `test/native.test.mjs`, and the tests that cover only the removed paths
- Test: `test/index-v3.test.mjs`

**Interfaces:**
- Consumes: `listValues`, `addTo`, `dropFrom` (Task 1).
- Produces:
  - `fetchIndexV3({ timeoutMs? }): Promise<{ index, serverNow: number | null } | null>` in `release.js`: each of `HOSTS` in order; `schema` must be 3
  - `step`, `ensureFresh`, `status`, `markRefreshDue`, `requestReinstall`, `hostScores` keep their signatures
  - storage key `nextRead` (local ms) replaces the `REFRESH_MS` / `HOME_INDEX_MS` checks: `Date.now() + clamp(nextAt - serverNow, 1 h, 24 h) + random(0..30 min)`; 12 h when `serverNow` is null. A stored `nextRead` more than 25 h ahead of the local clock is ignored (the clock moved back).
  - `jsRun(file, o)`: the same answer as `nativeRun` (the summary when applied, else null), through `openKept`, then `removeAll` (when the file starts, cursor 0, and again after a cut before the first cursor save: the app removes before it upserts, so an id in both ends stored), then `upsert` in batches of 500 with the cursor in `importCursor`
- `nativeStep` becomes `fileStep`, used by every Kino: `nativeOn() ? nativeRun : jsRun`. Order: `lists` (its values written straight to storage), the parts, the chunks. A part has no summary and never touches the lists.
- A file that fails from one host is tried from the next of `HOSTS`, alternating by the failure count in `importFail`.
- Delete from the plugin: `importStep`, `chunkStep`, `buildTitles`, `fetchIndex`, `fetchIndexV2` and the helpers only they use. `records.js` stays: the publisher uses it, and esbuild leaves it out of the bundle.

- [ ] **Step 1:** In `test/helpers.mjs`, `release().setIndex(ix)` keeps taking the tests' v1 documents and publishes them as schema 3 (`titleRecords`, `buildLists`, one title file per title), so the UI and content tests go on as they are.
- [ ] **Step 2: Write the failing tests:**
  - `"a new install: lists, then the parts, then the chunks; only t: records are stored"`
  - `"the same result with and without importFile"`: equal records and equal lists
  - `"a cut in the middle of a part goes on from its cursor"`
  - `"a part that fails from raw is read from the Release"`
  - `"a chunk row [i] removes the title from the catalog and the lists"`
  - `"the next index read follows nextAt and the server's Date; 12 h without it"`
  - `"a clock at 1970, or one that jumps back years, neither asks on every open nor stops asking"`
  - `"index-v3 unreadable: index.json and index-v2.json are never requested"`
- [ ] **Step 3:** Run `node --import ./test/preload.mjs --test test/index-v3.test.mjs`. Expected: FAIL.
- [ ] **Step 4:** Implement. Delete the tests that cover only removed functions, and list them in the commit body.
- [ ] **Step 5:** Run `npm test`. Expected: 0 failures.
- [ ] **Step 6:** Commit: `feat: índice ligero (formato 3); salen los formatos 1 y 2`

### Task 4: Installs that already have a catalog

**Files:**
- Modify: `src/catalog/sync.js` (`needsBase`, `startBase`, `status`)
- Test: `test/migrate.test.mjs`

**Interfaces:**
- `startBase(ix, empty)` clears `kino.catalog` only for a first install (no `seq`: also an older plugin's cut v1/v2 import, which has no complete catalog), after `requestReinstall` (storage key `wipe`), or when Kino emptied it. Any other base (another schema, too far behind, stale lists, another base published in the middle) is imported over the catalog in place: `seq`, `schema` and the lists stay the old ones until the import ends. An older plugin's cut import has another `importBase` format (this plugin's starts with `3/`) and its half lists never count as usable.
- `status().ready` is "a catalog is on hand" and `.usable` stays true during such an import (except over stale lists: usable once the new lists and part 1 are in); `.inPlace` tells the two imports apart. The history prune and `notIn` wait while `importing`.
- When `lists` is applied over a catalog: the ids in the stored `recentM` and `recentS` that are not in the new ones lose their `t:` and `t:k` records first (slices of 500 titles, cursor in `importCursor`, at least one slice per step, none after the step's end); then the new lists are written. A cut in between repeats it. Their v:/e: blocks stay.
- Leftovers of the old paths are dropped once (`migrated`): `stash*`, `chunkSha`, `chunkCursor`, `chunkRemove`, `dropped`, `skipped`, `indexAt`, `importJob`, `importFail`.

- [ ] **Step 1: Write the failing tests:**
  - `"a schema-2 install moves to the index in place: never cleared, searchable throughout, history and settings kept"`
  - `"titles gone from the new index leave search and the rows"`
  - `"an install cut in the middle of a v1 import, and one in the middle of a v2 import, both end on schema 3"`
  - `"a migration cut after the lists, and one cut between parts, finish on the next step"`
  - `"a device too far behind takes the new base in place"`
  - `"Recargar todo clears and installs again"`
- [ ] **Step 2:** Run `node --import ./test/preload.mjs --test test/migrate.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run `npm test`. Expected: 0 failures.
- [ ] **Step 5:** Commit: `feat: quien ya tiene el catálogo pasa al índice sin empezar de cero`

### Task 5: Opening and playing a title

**Files:**
- Modify: `src/plugin.js` (`details`, `episodes`, `serversOf`, `noCopy`, `resolve`; new export `prepare`)
- Test: `test/open-title.test.mjs`

**Interfaces:**
- Consumes: `ensureTitle` (Task 2).
- `prepare(ref)`: `ensureTitle` of the ref's title; resolves to undefined and never throws.
- `serversOf(id, kind, key)`: `ensureTitle` first, with `timeoutMs` 4000 when local blocks exist and 8000 when none do. `"missing"` throws `unavailable` with the new text `cantLoad`.
- `episodes(ref)` and `details(ref)`: a title with no local `t:` calls `ensureTitle` before `notIn`.
- When every copy fails before `REFRESH_BEFORE_MS`: `ensureTitle(id, { force: true, timeoutMs: 4000 })`; on `"updated"`, only the copies not tried yet are tried, once. `noCopy` no longer reads the index. A movie is hidden (`noteFailed`) only when that forced download reached a host.
- `cantLoad`: es `"No pudimos cargar los enlaces de este título. Revisa tu conexión e inténtalo de nuevo."`, en `"We could not load this title's links. Check your connection and try again."`

- [ ] **Step 1: Write the failing tests:**
  - `"a Home title plays before the index is in, also while an import is running"`
  - `"prepare downloads the file; resolve then makes no catalog request"`
  - `"the next episode of the same series makes no catalog request"`
  - `"a new episode in the index: listed, and playing it downloads the file"`
  - `"every copy dead: the file is read again and its new copy plays"`
  - `"every copy dead and nothing new: one request, then none for 10 minutes; the index is not read"`
  - `"offline: an older install's blocks play; with none, cantLoad and the title is not hidden"`
- [ ] **Step 2:** Run `node --import ./test/preload.mjs --test test/open-title.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run `npm test`. Expected: 0 failures.
- [ ] **Step 5:** Commit: `feat: los enlaces de un título se bajan al abrirlo`

### Task 6: The Home generator, the README and the release candidate

**Files:**
- Modify: `scripts/gen-home.mjs`, `README.md` ("The catalog", "How the plugin keeps it", "First load"), `kino-plugin.json` (version `0.6.0`), `plugin.js` (built)
- Test: `test/homefile.test.mjs`

- [ ] **Step 1:** Test: `generate()` over a schema-3 release gives the same rows as today's fixture.
- [ ] **Step 2:** Make it pass, and update the README to the new format and rules.
- [ ] **Step 3:** Run `npm test` and `npm run validate`. Expected: 0 failures, and the validator passes except for the signature, which is the owner's last step.
- [ ] **Step 4:** Commit: `MegaVideo 0.6.0: catálogo ligero`
- [ ] **Step 5:** On the old TV, with the owner's permission: repeat Task 0 Step 1, and migrate a copy of a real install. Compare with the spec's target: search at least 5 times sooner, and opening a title at most 1 s slower.
- [ ] **Step 6:** Show the owner the numbers. Update the server's copy of this repo for `gen-home` first, then sign and publish, only with the owner's approval.

## Order

Task 1 → Task S1 → Task 0 Steps 2-4, with Task 0 Step 1 as soon as the TV is paired. Tasks 2 → 5 → 3 → 4 → 6 (5 before 3: an index with no links needs the title files already wired in, or nothing plays in between) use fixtures and do not wait for the server, but Task 6 Step 5 needs all of it.
