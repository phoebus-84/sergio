// Every event the gateway publishes, in any of its tests, is held to its
// schema in @studio/contracts (gateway-event.schema.json, #183): a field the
// gateway starts or stops sending fails here before it fails a client that
// validates at its edge.
//
// The bus is wrapped once for every test file (vitest's setupFiles). An event
// is held when the code that published it is the gateway's own (`src/`): a
// test that publishes a made-up event to drive a subscriber is not the
// gateway speaking. It is held as served, through JSON, and a test fails in
// its afterEach with the events that did not hold.

import { afterEach, expect } from "vitest";
import { validateGatewayEvent, gatewayEventDefinition } from "@studio/contracts/src/gateway-events.mjs";
import { EventBus, type GatewayEvent } from "../../src/events/bus.js";

const OWN = /[\\/]gateway[\\/]src[\\/]/;

/** The kinds held in this file so far, by definition: a test can see the hold is armed. */
export const held = new Map<string, number>();
const unheld: { kind: string; problems: unknown[]; event: unknown }[] = [];

/** Holds one event, as a client receives it, to its definition. */
export function hold(event: GatewayEvent): void {
  const served = JSON.parse(JSON.stringify(event)) as unknown;
  const problems = validateGatewayEvent(served);
  const kind = gatewayEventDefinition(served) ?? `${event.channel} ${event.type}`;
  if (problems.length > 0) unheld.push({ kind, problems, event: served });
  else held.set(kind, (held.get(kind) ?? 0) + 1);
}

const publish = EventBus.prototype.publish;
EventBus.prototype.publish = function (this: EventBus, event: GatewayEvent): void {
  // [0] the message, [1] this wrapper, [2] who published.
  const caller = new Error().stack?.split("\n")[2] ?? "";
  if (OWN.test(caller)) hold(event);
  publish.call(this, event);
};

afterEach(() => {
  const found = unheld.splice(0);
  expect(found, "events the gateway published that its schema does not take").toEqual([]);
});
