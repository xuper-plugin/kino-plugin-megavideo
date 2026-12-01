// The fixed genre table (plan part G): codes in, names out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GENRES, CATS, isCat, isCode, codesOf, nameOf, codeOfName } from "../src/genres.js";

test("the table: 5 categories (1-5) and TMDB's genres from 10, each with a Spanish and an English name", () => {
  assert.deepEqual(CATS, [1, 2, 3, 4, 5]);
  assert.deepEqual(Object.keys(GENRES).map(Number), [1, 2, 3, 4, 5, ...Array.from({ length: 23 }, (_, i) => 10 + i)]);
  for (const [es, en] of Object.values(GENRES)) assert.ok(es && en);
  assert.equal(nameOf(15, true), "Drama");
  assert.equal(nameOf(23, false), "Science fiction");
  assert.equal(nameOf(2, false), "K-dramas");
  assert.ok(isCat(5) && !isCat(10) && isCode(32) && !isCode(33) && !isCode(6));
});

test("codesOf keeps valid codes in order, once each, at most 5; a text (older data) gives none", () => {
  assert.deepEqual(codesOf([1, 10, 10, 99, "x", 15, 13, 11, 12]), [1, 10, 15, 13, 11]);
  assert.deepEqual(codesOf("Acción, Drama"), []);
  assert.deepEqual(codesOf(undefined), []);
});

test("codeOfName reads Spanish, English and the first refs' names", () => {
  assert.equal(codeOfName("Acción"), 10);
  assert.equal(codeOfName("Science fiction"), 23);
  assert.equal(codeOfName("Dorama"), 2);
  assert.equal(codeOfName("Documental"), 3);
  assert.equal(codeOfName("Nada"), 0);
});
