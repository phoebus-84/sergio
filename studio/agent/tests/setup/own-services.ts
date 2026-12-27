// A developer's own gateway and voice worker may run on this machine, where
// the engine looks for them by default. A test that asked there would answer
// by what runs on the machine, and ask a real studio: so in a test nobody is
// connected to at those two ports, and the test that tried fails, whatever it
// did with the refusal. It names an address of its own (AVG_GATEWAY_URL,
// AVG_TTS_WORKER_URL), or answers with a `fetch` of its own. It does not stop a
// worker thread or a child process that a test starts: each has a `net` of its
// own. tests/own-services.test.ts holds the names in the agent's test files.

import net from "node:net";
import { afterEach } from "vitest";

/** The ports of config.ts's defaults: the voice worker's and the gateway's. */
export const DEFAULT_PORTS: readonly number[] = [5197, 5198];

let asked: number[] = [];
/** The default ports asked since this was last called. */
export const askedOfDefaults = (): number[] => asked.splice(0);

const HELD = Symbol.for("sergio.own-services");
type Connect = typeof net.Socket.prototype.connect & { [HELD]?: true };
const real = net.Socket.prototype.connect as Connect;
if (!real[HELD]) {
  const connect = function (this: net.Socket, ...args: unknown[]) {
    // (port, host), ({ port }), or both as net's own functions hand them on: in a list.
    const first = [args[0]].flat()[0] as unknown;
    const port = Number(first !== null && typeof first === "object" ? (first as { port?: unknown }).port : first);
    if (DEFAULT_PORTS.includes(port)) {
      asked.push(port);
      this.destroy(new Error(`a test asked port ${port}, where a developer's own service may be`));
      return this;
    }
    return Reflect.apply(real, this, args) as net.Socket;
  } as Connect;
  connect[HELD] = true;
  net.Socket.prototype.connect = connect;
}

afterEach(() => {
  const ports = askedOfDefaults();
  if (ports.length > 0) throw new Error(`the test asked port ${[...new Set(ports)].join(" and ")}, where the engine looks by default and a developer's own service may be: name an address of the test's own`);
});
