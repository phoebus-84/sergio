// ---------------------------------------------------------------------------
// Whether one pipeline asks a person as much as another (ADR-0136)
// ---------------------------------------------------------------------------
// Told by what the two declare once inherited, and never by their names. A
// pipeline asks at a stage by its review, and by keeping the stage for a person
// (`autopilot: false`). Another asks as much when it asks as much at each of
// those stages, and what waited for one of them waits for it still.
// ---------------------------------------------------------------------------

import { acceptanceOf } from "../execution/journal-review-gate.js";
import type { StageDefinition } from "./types.js";

/** How much a review asks: of nobody, of the agent or a person, of a person alone. One that nothing satisfies lets nothing by. */
const weightOf = ({ gates }: StageDefinition): 0 | 1 | 2 => {
  const { by } = acceptanceOf(gates.review);
  return by === "nobody" ? 0 : by === "agent" ? 1 : 2;
};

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
  for (const stage of now) {
    const weight = weightOf(stage);
    const kept = !stage.gates.autopilot;
    if (weight === 0 && !kept) continue;
    const same = then.find(({ id }) => id === stage.id);
    if (!same) return `has no stage "${stage.id}", at which a person is asked`;
    if (weightOf(same) < weight) return weightOf(same) === 0 ? `asks nobody to review "${stage.id}"` : `takes the agent's own review of "${stage.id}"`;
    if (kept && same.gates.autopilot) return `does not keep "${stage.id}" for a person`;
    const waits = after(then, stage.id);
    for (const id of after(now, stage.id)) {
      if (then.some((one) => one.id === id) && !waits.has(id)) return `does not have "${id}" wait for "${stage.id}", at which a person is asked`;
    }
  }
  return null;
}
