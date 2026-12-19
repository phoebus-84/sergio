// ---------------------------------------------------------------------------
// The rented door, handed as a service (ADR-0074, ADR-0060)
// ---------------------------------------------------------------------------
// @av/integration's RentedService over runRented, bound to one call: its
// library, its unit (an episode pays from its ledger; a unit with no budget
// of its own, a source, from the library's, as the studio's tools always
// have) and its signal. The approved cap is the caller's: the tool passes the
// approvedUsd its call carried, as the studio's own rented tools do, because
// in step 1 an integration is this repository's code (ADR-0074: step 2 must
// take it from what the operator approved, never from the integration). What
// the caller cannot choose stays in runRented: the ceiling reserved within
// the unit's budget, the time limit (what that ceiling buys at the machine's
// price per hour, read from the studio's own estimate: it is made again here
// from the work as described, never taken from the caller, so a smaller
// price per hour buys no longer limit), the delete, and the settlement at
// the real cost.
//
// The studio's own engines take this service too (qwen-rented.ts), so what an
// integration is handed is what they run on.
// ---------------------------------------------------------------------------

import type { RentedService } from "@av/integration";
import { rentedMachine } from "@av/machines";
import { studioMachines } from "./machines.js";
import { estimateLine, estimateRented, runRented, type RentedUnit } from "./rented.js";
import type { Workspace } from "./workspace-target.js";

/** Who pays for a call's rented runs: an episode its own ledger; any other unit the library's. */
function payerOf(ws: Workspace): { unit?: RentedUnit; ledger: string } {
  return ws.kind === "episode"
    ? { unit: { channel: ws.channel, series: ws.series, episode: ws.episode }, ledger: `${ws.channel}/${ws.series}/${ws.episode}` }
    : { ledger: "library" };
}

/** The rented door for one call in `workspace` (read when a run starts, so a unit that cannot be named fails there). */
export function rentedService(libraryRoot: string, workspace: () => Workspace, options: { signal?: AbortSignal } = {}): RentedService {
  const machineOf = (name: string) => rentedMachine(studioMachines(libraryRoot), name);
  const estimate: RentedService["estimate"] = async (work) =>
    estimateRented(libraryRoot, machineOf(work.machine), work.job, work.units, work.assumed, work.image ? { image: work.image } : {});
  return {
    async machine(name) {
      const machine = machineOf(name);
      return { name: machine.name, provider: machine.provision!.provider, roles: Object.keys(machine.roles ?? {}), maxPerHour: machine.provision!.maxPerHour };
    },
    estimate,
    describe: (e, unitName) => estimateLine(e, unitName),
    async run(request, work) {
      const { unit, ledger } = payerOf(workspace());
      return runRented({
        libraryRoot, machine: request.machine, job: request.job, units: request.units,
        ...(request.unitName ? { unitName: request.unitName } : {}),
        ...(unit ? { unit } : {}),
        estimate: await estimate(request),
        ...(request.approvedUsd !== undefined ? { approvedUsd: request.approvedUsd } : {}),
        ...(request.recipe ? { recipe: request.recipe } : {}), ...(request.fingerprint ? { fingerprint: request.fingerprint } : {}),
        ...(request.owner ? { owner: request.owner } : {}), ...(options.signal ? { signal: options.signal } : {}),
        ...(request.onLog ? { onLog: request.onLog } : {}),
        work: (session) => work({
          lease: { id: session.lease.id, type: session.lease.type, ...(session.lease.region ? { region: session.lease.region } : {}), pricePerHour: session.lease.pricePerHour },
          signal: session.signal,
          ledger,
          exec: (command, input = {}) => session.exec(session.destination, command, { ...input, signal: input.signal ?? session.signal }),
          ready: () => session.ready(),
        }),
      });
    },
  };
}
