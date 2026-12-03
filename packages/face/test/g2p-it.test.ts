import { test } from "node:test";
import assert from "node:assert/strict";
import { g2pItalian } from "../src/index.js";

const sounds = (word: string) => g2pItalian(word).map((ph) => (ph.long ? `${ph.p}ː` : ph.p)).join(" ");

test("Italian words become their sounds by rule: u before a vowel is a glide, gi before a vowel only softens", () => {
  assert.equal(sounds("Buongiorno,"), "b w o n dʒ o r n o");
  assert.equal(sounds("uomo"), "w o m o");
});

test("plain words keep their letters as sounds", () => {
  assert.equal(sounds("lampade"), "l a m p a d e");
  assert.equal(sounds("favore?"), "f a v o r e");
});

test("gn is always long, a double consonant is one long sound, ch is k", () => {
  assert.equal(sounds("gnocchi"), "ɲː o kː i");
  assert.equal(sounds("chiave"), "k j a v e");
});

test("sc before i or e is ʃ, and sci before a vowel drops its i", () => {
  assert.equal(sounds("sciopero"), "ʃː o p e r o");
  assert.equal(sounds("scena"), "ʃː e n a");
});

test("gli before a vowel is ʎ, before a consonant or at the end keeps its i", () => {
  assert.equal(sounds("figlio"), "f i ʎː o");
  assert.equal(sounds("gli"), "ʎː i");
});

test("cq is a long k, qu a k and a w; an apostrophe joins the article", () => {
  assert.equal(sounds("l'acqua"), "l a kː w a");
});

test("accents and a silent h fall away", () => {
  assert.equal(sounds("perché"), "p e r k e");
  assert.equal(sounds("ho"), "o");
});

test("i before a vowel after a consonant is a glide; Mi alone is a vowel", () => {
  assert.equal(sounds("piano"), "p j a n o");
  assert.equal(sounds("Mi"), "m i");
});

test("every sound says whether it is a vowel", () => {
  assert.deepEqual(g2pItalian("pane").map((ph) => ph.vowel), [false, true, false, true]);
});
