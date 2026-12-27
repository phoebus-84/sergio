// ---------------------------------------------------------------------------
// The operator's machines, for the studio's tools (ADR-0056)
// ---------------------------------------------------------------------------
// One library file, library/.render/machines.json (AVG_MACHINES names
// another), says which machines exist, how SSH reaches them, what each is
// for, and in which order to use them. @av/machines reads it; this module
// finds it in the library and reports it. The tools route by it: the agent
// never opens a tunnel, copies code or runs a script on a machine by hand.
// ---------------------------------------------------------------------------

import { shownAddress } from "@av/start-environment";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { blenderVersionSupport } from "@av/blender";
import type { bootstrapEngine, runBlenderRemote } from "@av/render-worker";
import {
  candidates, gpuLockOf, isRented, leftovers, placeName, probeMachine, readMachines, ROLES, sshExec, tunnels,
  type Exec, type Leftovers, type Machine, type MachineProbe, type Machines, type Role, type Seen, type SpawnTunnel, type TunnelPool, type WithRentedOptions,
} from "@av/machines";
import { studioEnvironment } from "./config.js";

export const MACHINES_ENV = "AVG_MACHINES";
export const MACHINES_RELATIVE = join(".render", "machines.json");

/** What the machine tools reach the machines with; tests put fakes here. */
export interface MachineDeps {
  exec: Exec;
  spawn?: SpawnTunnel;
  pool: TunnelPool;
  /**
   * How rented machines are started, reached and deleted (ADR-0060): the
   * providers' HTTP client and command runner, the SSH to a started machine,
   * the public key, the clock. Tests put fake providers here; absent, the real ones.
   */
  rent?: Partial<Omit<WithRentedOptions, "stateDir" | "onStopped">>;
  /** The Blender job on an engine and the engine's bootstrap: render-worker's, or fakes in tests. */
  blender?: { run?: typeof runBlenderRemote; bootstrap?: typeof bootstrapEngine };
}

const defaults = (): MachineDeps => ({ exec: sshExec(), pool: tunnels });
let deps: MachineDeps = defaults();

export function machineDeps(): MachineDeps {
  return deps;
}

/** Replaces what the tools reach machines with, for tests; no argument restores SSH. */
export function setMachineDeps(next?: Partial<MachineDeps>): void {
  deps = next ? { ...defaults(), ...next } : defaults();
}

/** How a provider's machine is rented and asked about: its key where the studio reads every key, unless a test says otherwise. */
export async function rentDeps(): Promise<NonNullable<MachineDeps["rent"]> & { deps: NonNullable<NonNullable<MachineDeps["rent"]>["deps"]> }> {
  return { ...deps.rent, deps: { env: await studioEnvironment(), ...deps.rent?.deps } };
}

/** The machines file: AVG_MACHINES (which must exist), else the library's. */
export function machinesFile(libraryRoot: string, env: NodeJS.ProcessEnv = process.env): { file: string; explicit: boolean } {
  const named = env[MACHINES_ENV]?.trim();
  return named ? { file: named, explicit: true } : { file: join(libraryRoot, MACHINES_RELATIVE), explicit: false };
}

/** The library's machines; none without a file. An invalid file throws, with each problem's path. */
export function studioMachines(libraryRoot: string, env: NodeJS.ProcessEnv = process.env): Machines {
  const { file, explicit } = machinesFile(libraryRoot, env);
  return readMachines(file, { required: explicit });
}

export interface MachineReport extends MachineProbe {
  note?: string;
  /** For a rented machine: its provider, what it may be, and its cap. Never probed: it exists only while a tool that names it runs. */
  rented?: { provider: string; what: string; maxPerHour: number };
  roles: Partial<Record<Role, Record<string, unknown>>>;
  /** For a blender machine whose Blender answered: whether @av/blender takes that version. */
  blenderSupported?: boolean;
}

export interface MachinesReport {
  file: string;
  /** Whether the file was there. */
  found: boolean;
  /** Why it could not be read, when it could not. */
  error?: string;
  machines: MachineReport[];
  /** Per role, the places tried in order ("local" is this machine). */
  routes: Partial<Record<Role, string[]>>;
  /** The older files still read as fallbacks, when present. */
  fallbacks: string[];
  /** Rented machines that may still be running: leases on disk and instances the providers list as ours. */
  leftovers?: LeftoverReport;
}

export interface LeftoverReport {
  machines: {
    machine: string; provider: string; id: string; type?: string; region?: string; leased: boolean; /** For a lease: whether its provider lists it, a whole list has it no more, or that is not known. */ seen?: Seen; /** Why that is not known. */ unseen?: string; state?: string; owner?: string; ageSeconds?: number; pricePerHour?: number; costSoFar?: number;
    /** The open reservation its run is paid from (ledger and id), settled when it is stopped. */
    reservation?: { ledger: string; reserveId: string };
    /** A batch's open reservations, one per unit that shared the machine, each with its share of the cost. */
    reservations?: { ledger: string; reserveId: string; share?: number }[];
  }[];
  problems: string[];
  /** The rented machines whose provider gave no list that can be read: what runs there is not known. */
  unasked?: string[];
}

/** Where leases are kept: the library's .render/leases. */
export function leasesDir(libraryRoot: string): string {
  return join(libraryRoot, ".render", "leases");
}

/** Leftovers with their age and what they cost so far (age × price), from a lease when there is one. */
export function leftoverReport(found: Leftovers, now = Date.now()): LeftoverReport {
  const out: LeftoverReport["machines"] = [];
  for (const lease of found.leases) {
    const instance = found.instances.find((i) => i.provider === lease.provider && i.id === lease.id);
    const started = Date.parse(lease.started);
    const ageSeconds = Number.isFinite(started) ? Math.max(0, (now - started) / 1000) : undefined;
    out.push({
      machine: lease.machine, provider: lease.provider, id: lease.id, type: lease.type, ...(lease.region ? { region: lease.region } : {}), leased: true, seen: lease.seen, ...(lease.unseen ? { unseen: lease.unseen } : {}),
      ...(instance ? { state: instance.state } : {}), ...(lease.owner ? { owner: lease.owner } : {}),
      ...(ageSeconds !== undefined ? { ageSeconds: Math.round(ageSeconds), costSoFar: (ageSeconds * lease.pricePerHour) / 3600 } : {}),
      pricePerHour: lease.pricePerHour,
      ...paidBy(lease),
    });
  }
  for (const i of found.instances.filter((x) => !x.leased)) {
    out.push({
      machine: i.machine ?? "?", provider: i.provider, id: i.id, ...(i.type ? { type: i.type } : {}), ...(i.region ? { region: i.region } : {}), leased: false, state: i.state,
      ...(i.pricePerHour !== undefined ? { pricePerHour: i.pricePerHour } : {}),
    });
  }
  return { machines: out, problems: found.problems, ...(found.unasked.length > 0 ? { unasked: found.unasked } : {}) };
}

/** The reservation a lease's run is paid from (rented.ts keeps it in the lease's meta.spend), or a batch's, one per unit. */
function paidBy(lease: { meta?: Record<string, unknown> }): { reservation?: { ledger: string; reserveId: string }; reservations?: { ledger: string; reserveId: string; share?: number }[] } {
  const one = (spend: unknown) => {
    const s = spend as { unit?: unknown; reserveId?: unknown; share?: unknown } | undefined;
    return s && typeof s.unit === "string" && typeof s.reserveId === "string"
      ? { ledger: s.unit, reserveId: s.reserveId, ...(typeof s.share === "number" ? { share: s.share } : {}) }
      : undefined;
  };
  const spend = lease.meta?.spend;
  if (Array.isArray(spend)) {
    const list = spend.map(one).filter((x): x is NonNullable<typeof x> => !!x);
    return list.length > 0 ? { reservations: list } : {};
  }
  const single = one(spend);
  return single ? { reservation: { ledger: single.ledger, reserveId: single.reserveId } } : {};
}

/** What a rented machine may be: its GPU or instance types, in order. */
function rentedWhat(machine: Machine): string {
  const p = machine.provision!;
  const list = (p.gpuTypes ?? p.types ?? (p.type ? [p.type] : [])) as string[];
  return list.length > 0 ? list.join(" or ") : p.provider;
}

function report(machine: Machine, probe: MachineProbe): MachineReport {
  const blender = probe.blender ? blenderVersionSupport(probe.blender) : null;
  return {
    ...probe,
    ...(machine.note ? { note: machine.note } : {}),
    ...(machine.provision ? { rented: { provider: machine.provision.provider, what: rentedWhat(machine), maxPerHour: machine.provision.maxPerHour } } : {}),
    roles: machine.roles as MachineReport["roles"],
    ...(blender ? { blenderSupported: blender.supported } : {}),
  };
}

/** The machines, each asked over SSH whether it answers and what it is, and where each role goes. */
export async function machinesReport(libraryRoot: string, env: NodeJS.ProcessEnv = process.env, options: { signal?: AbortSignal } = {}): Promise<MachinesReport> {
  const { file } = machinesFile(libraryRoot, env);
  const fallbacks = [join(libraryRoot, ".render", "render-hosts.json"), join(libraryRoot, ".render", "comfyui.json")]
    .filter((f) => existsSync(f));
  const base = { file, found: existsSync(file), fallbacks };
  let machines: Machines;
  try {
    machines = studioMachines(libraryRoot, env);
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e), machines: [], routes: {} };
  }
  const probes = await Promise.all(machines.machines.map((m) => probeMachine(deps.exec, m, options.signal ? { signal: options.signal } : {})));
  // A rented machine is never asked over SSH; its leftovers are asked of its provider.
  const rented = machines.machines.some(isRented);
  let left: LeftoverReport | undefined;
  if (rented || existsSync(leasesDir(libraryRoot))) {
    try {
      left = leftoverReport(await leftovers(machines, { stateDir: leasesDir(libraryRoot), deps: (await rentDeps()).deps, ...(deps.rent?.now ? { now: deps.rent.now } : {}) }), (deps.rent?.now ?? Date.now)());
    } catch (e) {
      left = { machines: [], problems: [e instanceof Error ? e.message : String(e)] };
    }
  }
  const routes: MachinesReport["routes"] = {};
  for (const role of ROLES) {
    const places = candidates(machines, role).map(placeName);
    if (places.length > 0) routes[role] = places;
  }
  return { ...base, machines: machines.machines.map((m, i) => report(m, probes[i]!)), routes, ...(left ? { leftovers: left } : {}) };
}

/** One line per machine and one for the routes, as pva_capability_status lists capabilities. */
export function machinesCapabilities(r: MachinesReport): Record<string, { available: boolean; detail: string }> {
  if (r.error) return { machines: { available: false, detail: r.error } };
  if (!r.found && r.machines.length === 0) {
    return { machines: { available: true, detail: `no machines file (${r.file}): everything runs on this machine` } };
  }
  const caps: Record<string, { available: boolean; detail: string }> = {
    machines: {
      // A rented machine does not answer until a tool starts it: that is not a fault.
      available: r.machines.every((m) => m.reachable || m.rented !== undefined),
      detail: `${r.file}; the tools route by it, never by hand: ` +
        Object.entries(r.routes).map(([role, places]) => `${role} → ${places.join(", ")}`).join("; ") +
        (r.fallbacks.length > 0 ? `; also read as fallbacks: ${r.fallbacks.join(", ")}` : ""),
    },
  };
  for (const m of r.machines) {
    if (m.rented) {
      caps[`machine-${m.name}`] = {
        available: true,
        detail: `rented (${m.rented.provider}), started on request: ${m.rented.what}, at most $${m.rented.maxPerHour}/h; ` +
          `only a tool call that names it starts it, and it is deleted when its batch is done` +
          `${m.note ? `; ${m.note}` : ""}; roles ${Object.keys(m.roles).join(", ") || "none"}`,
      };
      continue;
    }
    const roles = Object.entries(m.roles).map(([role, settings]) => {
      const facts: string[] = [];
      if (role === "blender") {
        facts.push(m.blender ? `${m.blender}${m.blenderSupported === false ? ", not a version the Blender tools take" : ""}` : m.reachable ? `${(settings as { bin?: string }).bin} did not answer` : "");
      }
      if (role === "comfyui") {
        const s = settings as { url?: string; host?: string; port?: number };
        facts.push(s.url ? shownAddress(s.url) : `tunnel to ${s.host ?? "127.0.0.1"}:${s.port ?? 8188}`);
      }
      const lock = (settings as { gpuLock?: string }).gpuLock;
      if (lock) facts.push(`GPU lock ${lock}`);
      const said = facts.filter(Boolean);
      return said.length > 0 ? `${role} (${said.join(", ")})` : role;
    });
    const what = [m.system, m.cores ? `${m.cores} cores` : ""].filter(Boolean).join(", ");
    caps[`machine-${m.name}`] = {
      available: m.reachable,
      detail: `ssh ${m.ssh}: ${m.reachable ? `answers${what ? ` (${what})` : ""}` : `does not answer: ${m.reason}`}` +
        `${m.note ? `; ${m.note}` : ""}; roles ${roles.join(", ") || "none"}`,
    };
  }
  if (r.leftovers) {
    const l = r.leftovers;
    const lines = l.machines.map((m) => `${m.machine} (${m.provider} ${m.id}${m.type ? `, ${m.type}` : ""}${m.region ? `, ${m.region}` : ""}): ` +
      (m.leased
        ? `leased${m.owner ? ` by ${m.owner}` : ""}${m.ageSeconds !== undefined ? `, up ${Math.round(m.ageSeconds)} s, $${(m.costSoFar ?? 0).toFixed(3)} so far` : ""}${m.state ? `, ${m.state}` : m.seen === "absent" ? ", not listed by its provider" : `, and whether it still runs is not known${m.unseen ? ` (${m.unseen})` : ""}`}`
        : `NO LEASE, ${m.state ?? "running"}${m.pricePerHour !== undefined ? `, $${m.pricePerHour}/h` : ""}`));
    const stray = l.machines.filter((m) => !m.leased).length;
    caps["rented-leftovers"] = {
      available: stray === 0,
      detail: (l.machines.length === 0 ? (l.problems.length > 0 ? "whether a rented machine is running is not known" : "no rented machine is running") : `${l.machines.length} rented machine(s) may be running: ${lines.join("; ")}`) +
        (l.machines.some((m) => m.leased) ? "; a lease is a run in flight or one that died: the operator stops a lease the studio started (ask them to run `sergio machines stop <lease>`)" : "") +
        (stray > 0 ? "; an instance with no lease was not started by this library's tools: delete it with its provider" : "") +
        (l.problems.length > 0 ? `; could not ask: ${l.problems.join("; ")}` : ""),
    };
  }
  return caps;
}

export { gpuLockOf };
