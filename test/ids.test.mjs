import { test } from "node:test";
import assert from "node:assert/strict";
import { cardOf } from "../src/std/model.js";
import { yearOf, idsOf } from "../src/data/rows.js";

const base = { id: "m1", ref: "m:1", title: "X", kind: "movie" };

test("cardOf keeps tmdb and imdb ids", () => {
  assert.deepEqual(cardOf({ ...base, ids: { tmdb: 603, imdb: "tt0133093" } }).ids, { tmdb: 603, imdb: "tt0133093" });
  assert.deepEqual(cardOf({ ...base, ids: { imdb: "tt0133093" } }).ids, { imdb: "tt0133093" });
  assert.equal(cardOf({ ...base, ids: {} }).ids, undefined);
});

test("yearOf only gives a plausible year; idsOf reads tm / im", () => {
  assert.equal(yearOf(1999), "1999");
  assert.equal(yearOf("2026"), "2026");
  assert.equal(yearOf(37854), undefined);
  assert.equal(yearOf(0), undefined);
  assert.deepEqual(idsOf({ tm: 5, im: "tt1234567" }), { tmdb: 5, imdb: "tt1234567" });
});
