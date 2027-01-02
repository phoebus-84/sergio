// ---------------------------------------------------------------------------
// Whether one pipeline asks a person as much as another (ADR-0136)
// ---------------------------------------------------------------------------
// Told by what the two declare once inherited, and never by their names. A
// pipeline asks at a stage by its review, and by keeping the stage for a person
// (`autopilot: false`). Another asks as much when it has every stage the first
// has, asks as much at each of those where a person is asked, and what waited
// for one of them waits for it still. A stage that only the other has does what
// nobody can tell: it waits for each stage a person is asked at, or comes before
// it, so that what it makes is never beside what a person was to see first.
// ---------------------------------------------------------------------------

import { acceptanceOf } from "../execution/journal-review-gate.js";
import type { StageDefinition } from "./types.js";

/** How much a review asks: of nobody, of the agent or a person, of nobody that the engine can name, of a person alone. */
const weightOf = ({ gates }: StageDefinition): 0 | 1 | 2 | 3 => {
  const { by } = acceptanceOf(gates.review);
  return by === "nobody" ? 0 : by === "agent" ? 1 : by === "unknown" ? 2 : 3;
};
/** Whether a person is asked at some stage: for a review that is theirs, or that nobody can name, or as it is kept for one. */
export const asksPerson = (stages: readonly StageDefinition[]): boolean => stages.some((stage) => weightOf(stage) > 1 || !stage.gates.autopilot);
const LESS = { 0: "asks nobody to review", 1: "takes the agent's own review of", 2: "takes no person's review of" } as const;

/** The stages that wait for `id`, one after another. */
function after(stages: readonly StageDefinition[], id: string): Set<string> {
  const waiting = new Set<string>();
  for (let before = -1; before !== waiting.size;) {
    before = waiting.size;
    for (const stage of stages) if (stage.dependsOn.some((on) => on === id || waiting.has(on))) waiting.add(stage.id);
  }
  return waiting;
}

/** Why `then` asks a person less than `now` does, said after the name of `then`; null when it asks as much. */
export function asksLess(now: readonly StageDefinition[], then: readonly StageDefinition[]): string | null {
  const isNew = ({ id }: StageDefinition): boolean => !now.some((one) => one.id === id);
  for (const stage of now) {
    const weight = weightOf(stage);
    const kept = !stage.gates.autopilot;
    const same = then.find(({ id }) => id === stage.id);
    if (!same) return `has no stage "${stage.id}"${weight === 0 && !kept ? "" : ", at which a person is asked"}`;
    if (weight === 0 && !kept) continue;
    const less = weightOf(same);
    if (less < weight) return `${LESS[less as 0 | 1 | 2]} "${stage.id}"`;
    if (kept && same.gates.autopilot) return `does not keep "${stage.id}" for a person`;
    const waits = after(then, stage.id);
    for (const id of after(now, stage.id)) {
      if (then.some((one) => one.id === id) && !waits.has(id)) return `does not have "${id}" wait for "${stage.id}", at which a person is asked`;
    }
    for (const one of then) {
      if (isNew(one) && !waits.has(one.id) && !after(then, one.id).has(stage.id)) return `has a stage "${one.id}" that was not there and does not wait for "${stage.id}", at which a person is asked`;
    }
  }
  return null;
}
