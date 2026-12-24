// Which model is chosen, for the runtime (a run's record) and the gateway (a
// pipeline.yaml before it is written): ADR-0096. Apart from models.mjs, whose
// read says what each tool makes of a choice and so loads them all: a command
// that only asks which model is chosen would pay two seconds for it.
export { badModels, chooseModels } from "../src/model-choice.ts";
export { badPairings } from "../src/model-pairings.ts";
