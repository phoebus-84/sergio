import { expect, it } from "vitest";
import { atOnce, withPauses } from "../src/pauses.js";

const busy = (ms: number): void => { for (const until = performance.now() + ms; performance.now() < until;); };
function* steps(count: number, ms: number): Generator<void, number> {
  for (let k = 0; k < count; k++) { busy(ms); yield; }
  return count;
}
/** How many times others had the thread while `work` ran. */
async function turns(work: () => Promise<unknown>): Promise<number> {
  let had = 0, going = true;
  const others = (): void => { had++; if (going) setImmediate(others); };
  setImmediate(others);
  await work();
  going = false;
  return had;
}

it("gives the thread back between the steps of long work", async () => {
  expect(await turns(() => withPauses(steps(40, 2)))).toBeGreaterThanOrEqual(8);
  expect(await withPauses(steps(3, 0))).toBe(3);
  expect(atOnce(steps(3, 0))).toBe(3);
});

it("gives it back in many short works one after another too", async () => {
  expect(await turns(async () => { for (let k = 0; k < 40; k++) await withPauses(steps(1, 2)); })).toBeGreaterThanOrEqual(8);
});

it("stops when told, and passes on what the work throws", async () => {
  const stop = new AbortController();
  setImmediate(() => stop.abort());
  await expect(withPauses(steps(500, 2), stop.signal)).rejects.toMatchObject({ code: "cancelled" });
  await expect(withPauses((function* () { yield; throw new Error("no"); })())).rejects.toThrow("no");
});
