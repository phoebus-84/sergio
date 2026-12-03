// ---------------------------------------------------------------------------
// pva_rented_machines: what rented machines may still be running, and
// stopping one the studio started (ADR-0057)
// ---------------------------------------------------------------------------
// A start writes a lease in the library's .render/leases and a stop removes it
// once the provider says the machine is gone, so a run that died (a crash, a
// lost network) leaves a lease. `list` shows the leases and every instance the
// providers list as ours, with age and cost so far; `stop` deletes the machine
// of a lease, waits until it is gone, says what it cost, and settles that
// cost against the reservation the lease names (the run that left it kept it
// open). An instance with no lease was not started by this library's tools:
// it is listed, never stopped here.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { join } from "node:path";
import { leftovers, readLeases, stopRented } from "@av/machines";
import { leasesDir, leftoverReport, machineDeps, studioMachines } from "./machines.js";
import { settleLeftover } from "./rented.js";

export const RENTED_MACHINES_TOOL = "pva_rented_machines";

const text = (value: unknown) => [{ type: "text" as const, text: JSON.stringify(value, null, 2) }];

export function registerRentedMachineTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: RENTED_MACHINES_TOOL, label: "Rented machines",
    description: "Rented machines (RunPod pods, AWS instances) that may still be running: `list` gives the leases the studio's runs wrote " +
      "and every instance the providers list as ours, with age and cost so far; `stop` deletes the machine of one lease the studio started " +
      "(by its id), waits until the provider says it is gone, says what it cost, and settles that cost against the run's reservation in its unit's ledger " +
      "(left open, counted against the budget, while the machine may be running). A lease is either a run in flight or one that died: " +
      "stop it only when no run of yours is using it. An instance with no lease is never stopped here.",
    parameters: Type.Object({
      action: StringEnum(["list", "stop"] as const),
      lease: Type.Optional(Type.String({ description: "For stop: the lease's id (the provider's id of the machine), as list gives it" })),
    }),
    async execute(_id, params) {
      const libraryRoot = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
      const machines = studioMachines(libraryRoot);
      const deps = machineDeps().rent;
      const options = { stateDir: leasesDir(libraryRoot), ...(deps?.deps ? { deps: deps.deps } : {}), ...(deps?.now ? { now: deps.now } : {}) };
      if (params.action === "list") {
        const report = leftoverReport(await leftovers(machines, options), (deps?.now ?? Date.now)());
        const summary = {
          running: report.machines.length,
          costSoFar: report.machines.reduce((n, m) => n + (m.costSoFar ?? 0), 0),
          machines: report.machines,
          ...(report.problems.length > 0 ? { problems: report.problems } : {}),
        };
        return { content: text(summary), details: summary as Record<string, unknown> };
      }
      const id = params.lease?.trim();
      if (!id) throw new Error("stop needs the lease's id: list the rented machines first");
      const lease = readLeases(options.stateDir).find((l) => l.id === id);
      if (!lease) throw new Error(`no lease ${id} in ${options.stateDir}: only a machine the studio started (with a lease) is stopped here`);
      const report = await stopRented(machines, lease, options);
      const budget = await settleLeftover(libraryRoot, lease, report);
      const done = { stopped: lease.id, machine: lease.machine, provider: lease.provider, seconds: Math.round(report.seconds), cost: report.cost, leaseRemoved: true, budget };
      return { content: text(done), details: done as Record<string, unknown> };
    },
  });
}
