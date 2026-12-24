// What the unit's keys said at the moment work began, for a test that asks whether it was noted first (ADR-0103).
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export function noteKeys(who: string): void {
  const dir = process.argv[2]!;
  const unit = join(dir, "library/kitchen/series/basics/episodes/ep-one");
  const keys = readdirSync(join(unit, ".requests")).filter((name) => /^[0-9a-f]{64}\.json$/.test(name)).map((name) => JSON.parse(readFileSync(join(unit, ".requests", name), "utf-8")) as { started?: { what: string }[] });
  appendFileSync(join(dir, "began.jsonl"), `${JSON.stringify({ who, noted: keys.flatMap(({ started }) => (started ?? []).map(({ what }) => what)) })}\n`);
}
