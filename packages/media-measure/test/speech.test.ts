import { describe, expect, it } from "vitest";
import { captionSync, parseSrt, wordErrorRate, words } from "../src/index.js";

describe("wordErrorRate", () => {
  it("is 0 for the same words, whatever the case and the punctuation", () => {
    expect(wordErrorRate("Ask for the top three: with --top 3.", "ask for the top three with top 3").wer).toBe(0);
  });

  it("counts substitutions, deletions and insertions against the script's words", () => {
    const r = wordErrorRate("the most frequent words come first", "the most frequent word comes first please");
    expect(r).toMatchObject({ substitutions: 2, deletions: 0, insertions: 1, referenceWords: 6, hypothesisWords: 7 });
    expect(r.wer).toBe(0.5);
    expect(wordErrorRate("one two three four", "one four")).toMatchObject({ deletions: 2, substitutions: 0, insertions: 0, wer: 0.5 });
  });

  it("can pass 1 when more was said than written, and refuses a script with no words", () => {
    expect(wordErrorRate("hello", "well hello there you").wer).toBe(3);
    expect(() => wordErrorRate(" … ", "anything")).toThrow(/no words/);
  });

  it("keeps accents and the apostrophe inside a word", () => {
    expect(words("L'acqua è più “fredda”, dissero.")).toEqual(["l'acqua", "è", "più", "fredda", "dissero"]);
  });
});

describe("captionSync", () => {
  const sentences = [
    { start: 0.5, text: "Tally counts the words of a file." },
    { start: 4.0, text: "Ask for the top three with dash dash top three." },
    { start: 9.2, text: "Words that tie are listed in alphabetical order." },
  ];

  it("measures each caption against the sentence it carries", () => {
    const sync = captionSync([
      { start: 0.55, text: "Tally counts the words of a file." },
      { start: 4.3, text: "Ask for the top three with dash dash top three." },
      { start: 9.1, text: "Words that tie are listed in alphabetical order." },
    ], sentences);
    expect(sync.pairs.map((p) => p.offset)).toEqual([0.05, 0.3, -0.1]);
    expect(sync.median).toBe(0.1);
    expect(sync.worst).toEqual({ caption: 1, seconds: 0.3 });
    expect(sync.unmatchedCaptions).toEqual([]);
    expect(sync.unmatchedSentences).toEqual([]);
  });

  it("does not let a missing caption shift the ones after it", () => {
    const sync = captionSync([
      { start: 0.5, text: "Tally counts the words of a file" },
      { start: 9.2, text: "Words that tie are listed in alphabetical order" },
      { start: 12, text: "Subscribe for more." },
    ], sentences);
    expect(sync.pairs).toEqual([{ caption: 0, sentence: 0, offset: 0 }, { caption: 1, sentence: 2, offset: 0 }]);
    expect(sync.unmatchedSentences).toEqual([1]);
    expect(sync.unmatchedCaptions).toEqual([2]);
    expect(sync.median).toBe(0);
  });

  it("has no median when nothing matches", () => {
    expect(captionSync([{ start: 0, text: "something else entirely" }], sentences).median).toBeNull();
  });
});

describe("parseSrt", () => {
  it("reads cues, their times and their text without markup", () => {
    const cues = parseSrt("1\r\n00:00:00,500 --> 00:00:03,900\r\nTally counts the words\r\nof a <i>file</i>.\r\n\r\n2\r\n00:01:04,000 --> 00:01:08.25\r\nAsk for the top three.\r\n\r\nnot a cue\r\n");
    expect(cues).toEqual([
      { start: 0.5, end: 3.9, text: "Tally counts the words of a file." },
      { start: 64, end: 68.25, text: "Ask for the top three." },
    ]);
  });
});
