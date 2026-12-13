import { test } from "node:test";
import assert from "node:assert/strict";
import { HEADLINE_MAX, shortVerdict } from "../lib/short-verdict.ts";

test("a short first sentence is kept as it is", () => {
  assert.equal(shortVerdict("Lungo regolare, chiuso in progressione. La deriva resta bassa: bene così."), "Lungo regolare, chiuso in progressione.");
  assert.equal(shortVerdict("  Bene.  "), "Bene.");
  assert.equal(shortVerdict(""), null);
  assert.equal(shortVerdict(null), null);
});

test("decimals and paces do not end the sentence", () => {
  assert.equal(shortVerdict("16.0 km a 5:38/km senza forzare. Domani riposo."), "16.0 km a 5:38/km senza forzare.");
});

test("a long sentence stops at a clause, within two lines", () => {
  const long = "A controlled long run with a clear negative split: 16.0 km at 5:38/km, with the second half 6 s/km faster than the first.";
  assert.equal(shortVerdict(long), "A controlled long run with a clear negative split: 16.0 km at 5:38/km.");
  assert.ok(shortVerdict(long)!.length <= HEADLINE_MAX);
});

test("with no clause to stop at, it cuts at a word", () => {
  const flat = "Una corsa facile corsa davvero facile dall'inizio alla fine senza mai alzare il ritmo e con il cuore sempre basso basso basso";
  const out = shortVerdict(flat)!;
  assert.ok(out.endsWith("…"));
  assert.ok(out.length <= HEADLINE_MAX);
  assert.ok(flat.startsWith(out.slice(0, -1)));
});
