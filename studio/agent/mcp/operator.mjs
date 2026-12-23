// The door the gateway imports ./operator-tools.ts through (ADR-0085): its
// types are operator.d.mts, so that the gateway's compiler, whose rules are
// not this workspace's, never reads the agent's sources.
// tests/operator-tools.test.ts holds the two to each other.
export { openOperatorTools, prepareParams } from "./operator-tools.ts";
