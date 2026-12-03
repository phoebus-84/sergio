import { test } from "node:test";
import assert from "node:assert/strict";
import { g2p, g2pEnglish, knownEnglish, visemeOf } from "../src/index.js";

const sounds = (word: string) => g2pEnglish(word).map((ph) => ph.p).join(" ");

test("English words take their sounds from CMUdict, whatever their case and punctuation", () => {
  assert.equal(sounds("People,"), "p i p ə l");
  assert.equal(sounds("you"), "j u");
  assert.equal(sounds("hello"), "h ə l o w");
  assert.equal(sounds("don't"), "d o w n t");
});

test("diphthongs are two sounds, one for each shape of the mouth", () => {
  assert.equal(sounds("five"), "f a j v");
  assert.deepEqual(g2pEnglish("five").map((ph) => visemeOf(ph.p)), ["G", "D", "B", "G"]);
});

test("a word CMUdict does not know is said by rule, and is known as unknown", () => {
  assert.equal(knownEnglish("people"), true);
  assert.equal(knownEnglish("blorptastic"), false);
  const guessed = g2pEnglish("blorptastic");
  assert.ok(guessed.length >= 8, sounds("blorptastic"));
  assert.equal(sounds("shipping"), "ʃ i p i ŋ");
  assert.equal(sounds("thinkpad"), "θ i ŋ k p æ d");
});

test("the rules for unknown words: th, ph, a silent final e, c before e i y", () => {
  assert.equal(sounds("zorphe"), "z o r f");
  assert.equal(sounds("thronkle"), "θ r o ŋ k l");
  assert.equal(g2pEnglish("cyclone-ish").length > 0, true);
});

test("g2p chooses by language, from the language tag's first part, and has nothing for a language without rules", () => {
  assert.equal(g2p("ciao", "it")!.map((ph) => ph.p).join(" "), "tʃ a o");
  assert.equal(g2p("you", "en-US")!.map((ph) => ph.p).join(" "), "j u");
  assert.equal(g2p("bonjour", "fr"), null);
});
