// ---------------------------------------------------------------------------
// pva_rented_machines: what rented machines may still be running, and
// stopping one the studio started (ADR-0060)
// ---------------------------------------------------------------------------
// A start writes a lease in the library's .render/leases and a stop removes it
// once the provider says the machine is gone, so a run that died (a crash, a
// lost network) leaves a lease. `list` shows the leases and every instance the
// providers list as ours, with age and cost so far; `stop` deletes the machine
// of a lease, waits until it is gone, says what it cost, and settles that
// cost against the reservation the lease names (the run that left it kept it
// open). An instance with no lease was not started by this library's tools:
// it is listed, never stopped here. A lease of a batch names each payer's
// reservation and share.
//
// `image` and `build-image` are the installation's prepared Remotion image
// (ADR-0060): `image` builds nothing, it says whether the record still
// matches and what a build would take and cost, and the cap to ask for;
// `build-image` builds it only with `approvedUsd`, the cap the operator
// approved, which is also the builder's time limit, as for every rented run.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { join } from "node:path";
import { leftovers, readLeases, stopRented } from "@av/machines";
import { leasesDir, leftoverReport, machineDeps, studioMachines } from "./machines.js";
import { buildRemotionImage, remotionImageEstimate } from "./rented-render.js";
import {
  approvalAnswer, APPROVED_USD_PARAM, leaseSpends, readUnsettled, rentedApproval, RentedApprovalNeeded, settleUnsettled, stopAndSettle, suggestedCap,
} from "./rented.js";

export const RENTED_MACHINES_TOOL = "pva_rented_machines";

const text = (value: unknown) => [{ type: "text" as const, text: JSON.stringify(value, null, 2) }];

export function registerRentedMachineTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: RENTED_MACHINES_TOOL, label: "Rented machines",
    description: "Rented machines (RunPod pods, AWS instances) that may still be running: `list` gives the leases the studio's runs wrote " +
      "and every instance the providers list as ours, with age and cost so far; `stop` deletes the machine of one lease the studio started " +
      "(by its id), waits until the provider says it is gone, says what it cost, and settles that cost against the run's reservation in its unit's ledger " +
      "(left open, counted against the budget, while the machine may be running); a ledger that could not be written then stays under `unsettled` in list " +
      "until stop with the same id settles it. A lease is either a run in flight or one that died: " +
      "stop it only when no run of yours is using it. An instance with no lease is never stopped here. `image` says whether this installation's " +
      "prepared Remotion image for a rented machine still matches render-worker's setup.sh and engine.env, and what building it would take and cost; " +
      "`build-image` builds it (a clean machine, the engine installed and checked, the image taken WITH a reboot, the builder deleted, its cost in the " +
      "library's ledger) only with approvedUsd, the cap the operator approved after you told them the estimate and the cap image gave. Never build on your own.",
    parameters: Type.Object({
      action: StringEnum(["list", "stop", "image", "build-image"] as const, {
        description: "list, stop; image: whether this installation's prepared Remotion image for `machine` still matches, and what building it would take and cost " +
          "and the cap to ask for (nothing is started); build-image: build (or refresh) it, with approvedUsd, the cap the operator approved",
      }),
      lease: Type.Optional(Type.String({ description: "For stop: the lease's id (the provider's id of the machine), as list gives it" })),
      machine: Type.Optional(Type.String({ description: "For image and build-image: the rented machine of the machines file (with the remotion role)" })),
      approvedUsd: APPROVED_USD_PARAM,
    }),
    async execute(_id, params, signal, onUpdate) {
      const libraryRoot = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
      const machines = studioMachines(libraryRoot);
      const deps = machineDeps().rent;
      const options = { stateDir: leasesDir(libraryRoot), ...(deps?.deps ? { deps: deps.deps } : {}), ...(deps?.now ? { now: deps.now } : {}) };
      if (params.action === "image" || params.action === "build-image") {
        const name = params.machine?.trim();
        if (!name) throw new Error(`${params.action} needs the rented machine's name`);
        const { remotionImageState } = await import("./rented-render.js");
        const state = remotionImageState(libraryRoot, machines, name);
        if (params.action === "image" || state.action === "use") {
          const said = state.action === "use"
            ? { machine: name, action: "use", ...(state.source === "recorded" ? { image: state.record.image, place: state.place, built: state.record.built, fingerprint: state.fingerprint } : { image: state.image, declared: true }) }
            : {
              machine: name, action: state.action, reason: state.reason, place: state.place, fingerprint: state.fingerprint,
              ...(state.current ? { replaces: state.current.image } : {}),
              ...(state.action === "build"
                ? {
                  build: {
                    minutes: Math.round(state.estimate.seconds / 60), cost: state.estimate.cost.build, monthly: state.estimate.cost.monthly,
                    cap: suggestedCap(remotionImageEstimate(machines.machines.find((m) => m.name === name)!, state)),
                  },
                  then: `tell the operator the estimate, the cap and the monthly cost; once they approve, ${RENTED_MACHINES_TOOL} action "build-image" with approvedUsd set to the cap they approved`,
                }
                : { unsupported: state.unsupported }),
              withoutIt: `each start installs the engine: about ${Math.round((state.alternative?.seconds ?? state.estimate.seconds) / 60)} min more, nothing to pay for the image`,
            };
          return { content: text(said), details: said as Record<string, unknown> };
        }
        if (state.action !== "build") throw new Error(`${name}: ${state.unsupported ?? "its provider cannot build an image"}; the engine installs at start instead`);
        const estimate = remotionImageEstimate(machines.machines.find((m) => m.name === name)!, state);
        const asked = rentedApproval([estimate], params.approvedUsd, `building ${name}'s Remotion image (then $${state.estimate.cost.monthly.toFixed(2)} a month while it is kept)`);
        // no approved cap, or one under the estimate: the estimate and the cap to ask for, nothing started
        if (asked) return approvalAnswer(new RentedApprovalNeeded(asked))!;
        const done = await buildRemotionImage(libraryRoot, machines, name, estimate, params.approvedUsd, {
          ...(signal ? { signal } : {}),
          onLog: (line) => onUpdate?.({ content: [{ type: "text" as const, text: line }], details: { image: line } }),
        });
        return { content: text(done), details: done as unknown as Record<string, unknown> };
      }
      if (params.action === "list") {
        const report = leftoverReport(await leftovers(machines, options), (deps?.now ?? Date.now)());
        // stopped, gone, and not yet settled in every ledger: stop with its lease's id settles what is left
        const unsettled = readUnsettled(libraryRoot).map((u) => ({
          lease: u.lease.id, machine: u.lease.machine, provider: u.lease.provider,
          ...(u.report ? { seconds: Math.round(u.report.seconds), cost: u.report.cost } : { stopping: true }),
          reservations: leaseSpends({ ...u.lease, file: "" }).map((x) => ({ ledger: x.unit, reserveId: x.reserveId, ...(x.share !== undefined ? { share: x.share } : {}) })),
        }));
        const summary = {
          running: report.machines.length,
          costSoFar: report.machines.reduce((n, m) => n + (m.costSoFar ?? 0), 0),
          machines: report.machines,
          ...(unsettled.length > 0 ? { unsettled } : {}),
          ...(report.problems.length > 0 ? { problems: report.problems } : {}),
        };
        return { content: text(summary), details: summary as Record<string, unknown> };
      }
      const id = params.lease?.trim();
      if (!id) throw new Error("stop needs the lease's id: list the rented machines first");
      const lease = readLeases(options.stateDir).find((l) => l.id === id);
      if (!lease) {
        // already stopped, its cost not settled everywhere: settle what is left
        const record = readUnsettled(libraryRoot).find((u) => u.lease.id === id);
        if (!record) throw new Error(`no lease ${id} in ${options.stateDir}: only a machine the studio started (with a lease) is stopped here`);
        const budget = await settleUnsettled(libraryRoot, record);
        const done = { stopped: id, machine: record.lease.machine, provider: record.lease.provider, alreadyStopped: true, budget };
        return { content: text(done), details: done as Record<string, unknown> };
      }
      const { report, budget } = await stopAndSettle(libraryRoot, lease, () => stopRented(machines, lease, options));
      const done = { stopped: lease.id, machine: lease.machine, provider: lease.provider, seconds: Math.round(report.seconds), cost: report.cost, leaseRemoved: true, budget };
      return { content: text(done), details: done as Record<string, unknown> };
    },
  });
}
