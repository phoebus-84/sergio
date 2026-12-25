// For the tests of what a look asks of the disk: the looks of this process are
// answered here, and each call they make on the disk is counted, by the path it
// is made on, with no clock.

import fs from "node:fs";
import { answering } from "../../src/look-thread.mjs";
import { threads } from "../../src/look-threads.mjs";

const CALLS = ["lstatSync", "readdirSync", "readlinkSync"];

/** Counts from now on: `of(work)` answers the path of each call on the disk that the looks make while it is done; `end` puts back what was. */
export function askedOfTheDisk() {
  const was = threads.begin;
  let asked = [];
  threads.begin = () => {
    const answer = answering();
    let calls = 1;
    const counted = (question) => {
      const real = CALLS.map((name) => fs[name]);
      for (const [i, name] of CALLS.entries()) {
        fs[name] = (at, ...rest) => {
          asked.push(String(at));
          return real[i](at, ...rest);
        };
      }
      try {
        return answer(question);
      } finally {
        for (const [i, name] of CALLS.entries()) fs[name] = real[i];
      }
    };
    return {
      ask: (question, done) => {
        calls += 1;
        setImmediate(() => done(null, counted(question)));
      },
      beats: () => (calls += 1), leave: () => undefined, end: () => undefined,
    };
  };
  return {
    of: async (work) => {
      asked = [];
      await work();
      return asked;
    },
    end: () => { threads.begin = was; },
  };
}

/** The calls of one look for each project of a library, at most: its folder, its `film.yaml`, its folder again, and what is in it where its times are too new to be relied on. */
export const A_LOOK = 4;
/** How many projects of a library are put beside, and how they are called. */
export const BESIDE = 200;
export const beside = (i) => `crowd-${i}`;
/** The calls made for each of those, of all that were `asked`. */
export const forEach = (asked) => asked.filter((at) => at.includes("/crowd-")).length / BESIDE;
