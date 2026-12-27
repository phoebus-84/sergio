// ---------------------------------------------------------------------------
// sergio machines — the operator's rented machines (ADR-0060)
// ---------------------------------------------------------------------------
// Leases and leftovers, and the prepared images: the operator's (or the
// installation's) maintenance, not film production, so no tool of the agent
// does it. The agent's pva_budget_status says when something here needs the
// operator, and which of these to run.
//
//   sergio machines [list]                      what may be running or billing
//   sergio machines stop <lease>                delete it, settle its real cost
//   sergio machines gone <lease> [--cost-usd=<n>]  close the lease of one seen gone in its console
//   sergio machines image <machine>             the prepared image, and a build's cost
//   sergio machines build-image <machine> --approved-usd=<n>
//   sergio machines delete-retired <machine> [--include-kept]
//
// --json prints the object instead of text. Exit 0 ok, 1 error (said on
// stderr) or a list a provider did not answer whole, 2 usage, or a build that
// waits for the operator's cap. The library is the tools' own (AVG_LIBRARY_ROOT, else <studio>/library);
// what it does is studio/agent/src/rented-admin.ts.
//
// Ctrl-C during build-image stops the builder the way the studio's tools do
// when their process ends (stopRentedOnExit: the machine deleted, its cost
// settled before the command exits, what may be left named); during stop,
// the delete under way is waited for, and a second Ctrl-C leaves at once.
// ---------------------------------------------------------------------------

import { MachineError, shellQuote, type SignalSource } from "@av/machines";
import { holdStart } from "@av/start-environment";
import { HEADLESS_ENV, OPERATOR_KEY_ENV } from "@studio/contracts/src/operator-key.mjs";
import { leasesDir } from "../src/machines.js";
import {
  BILLED_AMOUNT, buildPreparedImage, closeGone, deleteRetired, duration, imageState, isBilledAmount, libraryRootOf, listRented, money, stopLease,
  type BuildOutcome, type ImageAnswer, type LeaseLine, type RentedList, type RetiredDeleted, type RetiredLine, type StopDone,
} from "../src/rented-admin.js";
import { readLibraryLeases, RENTED_SETTLE_WAIT_MS, stopRentedOnExit } from "../src/rented.js";

export const USAGE = `Usage:
  sergio machines [list]                      rented machines that may still run or bill: leases,
                                              instances the providers list as ours, unsettled stops,
                                              prepared images and the retired ones that still bill
  sergio machines stop <lease>                delete that lease's machine, wait until it is gone,
                                              and settle its real cost (or what is left to settle)
  sergio machines gone <lease> [--cost-usd=<n>]
                                              for a machine you saw gone in its provider's console, when
                                              stop cannot ask for it: close its lease and settle what it
                                              cost: what you say it was billed, else its price until now
                                              (the operator's alone)
  sergio machines image <machine>             whether its prepared Remotion image still matches, and
                                              what a build would take and cost, and the cap to give
  sergio machines build-image <machine> --approved-usd=<n>
                                              build or refresh it within that cap (without it, or
                                              under the estimate and the builder's stop: the estimate and the cap, nothing started)
  sergio machines delete-retired <machine> [--include-kept]
                                              delete the retired images this computer built
  --json on any of them prints the JSON object instead of text
`;

/** Where the command reads and writes; the process's own by default, a test's otherwise. */
export interface MachinesIo {
  out: (text: string) => void;
  err: (text: string) => void;
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** Where Ctrl-C and termination come from (the rented-machine deps' own in tests). */
  signals: SignalSource;
  /** Leaves at once (a second Ctrl-C, or a stop that does not end). */
  exit: (code: number) => void;
}

const processIo = (): MachinesIo => ({
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
  env: process.env,
  cwd: process.cwd(),
  signals: process,
  exit: (code) => process.exit(code),
});

class Usage extends Error {}

interface Parsed {
  command: "list" | "stop" | "gone" | "image" | "build-image" | "delete-retired" | "help";
  target?: string;
  json: boolean;
  approvedUsd?: number;
  costUsd?: number;
  includeKept: boolean;
}

const TAKES: Record<Parsed["command"], { target?: string; flags: string[] }> = {
  list: { flags: [] },
  stop: { target: "the lease's id (as list gives it)", flags: [] },
  gone: { target: "the lease's id (as list gives it)", flags: ["--cost-usd"] },
  image: { target: "the rented machine's name", flags: [] },
  "build-image": { target: "the rented machine's name", flags: ["--approved-usd"] },
  "delete-retired": { target: "the rented machine's name", flags: ["--include-kept"] },
  help: { flags: [] },
};

export function parseArgs(args: string[]): Parsed {
  const words: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-h" || a === "--help") return { command: "help", json: false, includeKept: false };
    if (!a.startsWith("--")) {
      words.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq === -1 ? a : a.slice(0, eq);
    if (name === "--approved-usd") {
      const value = eq === -1 ? args[++i] : a.slice(eq + 1);
      if (value === undefined) throw new Usage("--approved-usd needs the cap in dollars: --approved-usd=0.63");
      flags.set(name, value);
    } else if (name === "--cost-usd") {
      const value = eq === -1 ? args[++i] : a.slice(eq + 1);
      if (value === undefined) throw new Usage("--cost-usd needs what the provider billed, in dollars: --cost-usd=0.12");
      flags.set(name, value);
    } else if (name === "--json" || name === "--include-kept") {
      if (eq !== -1) throw new Usage(`${name} takes no value`);
      flags.set(name, true);
    } else {
      throw new Usage(`no option ${name}`);
    }
  }
  const [first, ...rest] = words;
  const command = (first ?? "list") as Parsed["command"];
  const takes = TAKES[command];
  if (!takes) throw new Usage(`no subcommand ${first}`);
  const target = takes.target ? rest.shift() : undefined;
  if (takes.target && !target) throw new Usage(`${command} needs ${takes.target}`);
  if (rest.length > 0) throw new Usage(`${command} takes no ${rest.join(" ")}`);
  for (const flag of flags.keys()) {
    if (flag !== "--json" && !takes.flags.includes(flag)) throw new Usage(`${command} takes no ${flag}`);
  }
  let approvedUsd: number | undefined;
  if (flags.has("--approved-usd")) {
    const raw = String(flags.get("--approved-usd")).replace(/^\$/, "");
    approvedUsd = Number(raw);
    if (!raw.trim() || !Number.isFinite(approvedUsd) || approvedUsd <= 0) throw new Usage(`--approved-usd is a cap in dollars above 0, not ${raw}`);
  }
  let costUsd: number | undefined;
  if (flags.has("--cost-usd")) {
    const raw = String(flags.get("--cost-usd")).replace(/^\$/, "");
    costUsd = Number(raw);
    if (!/^\d+(\.\d{1,6})?$/.test(raw) || !isBilledAmount(costUsd)) throw new Usage(`--cost-usd is ${BILLED_AMOUNT}, not ${raw || "nothing"}`);
  }
  return { command, ...(target ? { target } : {}), json: flags.has("--json"), ...(approvedUsd !== undefined ? { approvedUsd } : {}), ...(costUsd !== undefined ? { costUsd } : {}), includeKept: flags.has("--include-kept") };
}

// --- what each subcommand says ----------------------------------------------

const where = (x: { provider: string; type?: string; region?: string }) => [x.provider, x.type, x.region ? `in ${x.region}` : ""].filter(Boolean).join(" ");
const share = (s?: number) => (s !== undefined ? ` (${Math.round(s * 100)}%)` : "");
const day = (iso: string) => iso.slice(0, 10);

function leaseText(l: LeaseLine): string {
  const age = l.ageSeconds !== undefined ? `up ${duration(l.ageSeconds)}, ${money(l.costSoFar ?? 0)} so far at $${l.pricePerHour}/h` : `at $${l.pricePerHour}/h, age unknown`;
  const listed = l.listed ? l.state ?? "listed" : l.seen === "absent" ? `not listed by ${l.provider} (gone)` : `whether ${l.provider} still has it is not known${l.unseen ? ` (${l.unseen})` : ""}: it may still run and bill`;
  const held = l.holder.state === "held" ? `held: ${l.holder.why}; stop it only once no run uses it` : `${l.holder.state === "left" ? "left" : "may be left"}: ${l.holder.why}`;
  const pays = l.reservations.length > 0 ? `; pays: ${l.reservations.map((r) => `${r.ledger}${share(r.share)}`).join(", ")}` : "";
  return `  ${l.id}  ${l.machine}, ${where(l)}: ${age}; ${listed}; ${held}${pays}${l.holder.state === "held" ? "" : ` → sergio machines stop ${l.id}`}`;
}

function imageText(i: ImageAnswer | { machine: string; problem: string }): string[] {
  if ("problem" in i) return [`  ${i.machine}: could not be read: ${i.problem}`];
  if (i.action === "use") {
    return i.source === "recorded"
      ? [`  ${i.machine}: ${i.image} in ${i.place}, built ${day(i.built)}: matches`]
      : [`  ${i.machine}: the machines file names its image (${typeof i.image === "string" ? i.image : Object.values(i.image).join(", ")}): nothing to build here`];
  }
  const what = i.reason === "stale" ? `${i.replaces ?? "its image"} in ${i.place} was built from another setup.sh or engine.env` : `no prepared Remotion image in ${i.place} yet`;
  if (i.build) {
    return [`  ${i.machine}: ${what}; a build takes about ${i.build.minutes} min and ${money(i.build.cost)} once, then ${money(i.build.monthly)} a month; ` +
      `without it each start installs the engine (about ${i.withoutIt.minutes} min more) → sergio machines image ${i.machine}`];
  }
  return [`  ${i.machine}: ${what}; ${i.unsupported ?? "it cannot be built"}: each start installs the engine (about ${i.withoutIt.minutes} min more)`];
}

function retiredText(r: RetiredLine): string {
  const size = r.sizeGb !== undefined ? `${r.sizeGb} GB, ${money(r.monthly ?? 0)} a month` : "size unknown, bills each month";
  const why = r.why === "replaced" ? `replaced ${day(r.retired)}` : `left by a build ${day(r.retired)}`;
  return `  ${r.image}  ${r.provider} ${r.place} (${r.recipe}, ${why}${r.kept ? ", kept on purpose" : ""}): ${size}${r.problem ? `; not deleted: ${r.problem}` : ""}` +
    ` → sergio machines delete-retired ${r.machine ?? "<machine>"}${r.kept ? " --include-kept" : ""}`;
}

/** What the providers did not say, and what the person does about it; null where each said all that was asked. */
function notKnownText(list: RentedList): string | null {
  const leases = list.leases.filter((l) => l.seen === "not-known").map((l) => l.id);
  if (list.unasked.length === 0 && leases.length === 0 && list.unread.length === 0) return null;
  const what = [...(list.unasked.length > 0 ? [`what runs for ${list.unasked.join(", ")}`] : []), ...(leases.length > 0 ? [`whether ${leases.join(", ")} still ${leases.length > 1 ? "run" : "runs"}`] : []), ...(list.unread.length > 0 ? ["what the records that cannot be read name"] : [])];
  return `Not known: ${what.join(", and ")}. A machine there may still bill: run sergio machines again, or look in the provider's console.`;
}

export function listText(list: RentedList): string {
  const lines: string[] = [];
  if (list.leases.length > 0) {
    lines.push(`Leases (machines the studio started and has not seen gone; ${money(list.costSoFar)} so far):`, ...list.leases.map(leaseText));
  }
  const stray = list.instances.filter((i) => !i.leased);
  if (stray.length > 0) {
    lines.push("Instances the providers list as ours with no lease (not started by this library's tools: delete them in the provider's console):",
      ...stray.map((i) => `  ${i.id}  ${i.machine ?? "?"}, ${where(i)}: ${i.state}${i.pricePerHour !== undefined ? `, $${i.pricePerHour}/h` : ""}, age unknown`));
  }
  if (list.unsettled.length > 0) {
    lines.push("Stopped, cost not settled yet:", ...list.unsettled.map((u) => `  ${u.lease}  ${u.machine}, ${u.provider}: ` +
      (u.stopping ? "its stop was cut short, what it lived is unknown" : `${duration(u.seconds ?? 0)}, ${money(u.cost ?? 0)}`) +
      `; left to settle: ${u.reservations.map((r) => `${r.ledger}${share(r.share)}`).join(", ") || "nothing named"} → sergio machines stop ${u.lease}`));
  }
  if (lines.length === 0 && list.unread.length > 0) lines.push("A record of a rented machine cannot be read: what it names may still run, or be owed.");
  else if (lines.length === 0) lines.push(list.unasked.length > 0 ? "No lease, nothing to settle; whether an instance of ours runs is not known." : "No lease, no instance of ours, nothing to settle.");
  if (list.images.length > 0) lines.push("Prepared images:", ...list.images.flatMap(imageText));
  if (list.retired.length > 0) lines.push("Retired images that still bill:", ...list.retired.map(retiredText));
  if (list.problems.length > 0) lines.push("Could not ask:", ...list.problems.map((p) => `  ${p}`));
  const unsaid = notKnownText(list);
  if (unsaid) lines.push(unsaid);
  return `${lines.join("\n")}\n`;
}

function stopText(done: StopDone, did = "Stopped"): { text: string; failed: boolean } {
  const b = done.budget;
  const settled = b.settled
    ? `settled in ${b.ledger}${b.parts ? " by share" : ""}${b.note ? ` (${b.note})` : ""}`
    : b.before
      ? [...(b.parts ?? []).filter((p) => p.settled).map((p) => `settled in ${p.ledger}`), b.reason ?? ""].join("; ")
    : b.retry
      ? `NOT settled in ${b.ledger ?? "its ledger"}: ${b.reason}; kept to settle: run sergio machines stop ${done.stopped} again once it can be written`
      : `not settled: ${b.reason}`;
  const head = done.alreadyStopped
    ? `${done.stopped} (${done.machine}, ${done.provider}) was stopped earlier; what was left to settle is ${settled.replace(/^settled/, "now settled")}`
    : `${did} ${done.stopped} (${done.machine}, ${done.provider}) after ${duration(done.seconds ?? 0)}: ${money(done.cost ?? 0)}, ${settled}`;
  return { text: `${head}.\n${[done.seenGone, done.notAsked, done.mayBeUsed].flatMap((x) => (x ? [`${x}\n`] : [])).join("")}`, failed: !b.settled && b.retry === true };
}

function imageAnswerText(i: ImageAnswer): string {
  const retired = i.retired?.length ? `\nRetired images of it that still bill:\n${i.retired.map(retiredText).join("\n")}` : "";
  if (i.action === "use") {
    return i.source === "recorded"
      ? `${i.machine}: this installation's image ${i.image} in ${i.place} (built ${day(i.built)}) still matches: starts boot from it.${retired}\n`
      : `${i.machine}: the machines file names its image: nothing to build here.${retired}\n`;
  }
  const what = i.reason === "stale"
    ? `${i.machine}: its image ${i.replaces ?? ""} in ${i.place} was built from another setup.sh or engine.env`.replace("  ", " ")
    : `${i.machine}: no prepared Remotion image in ${i.place} yet`;
  const without = `Without it: each start installs the engine, about ${i.withoutIt.minutes} min more, nothing to pay for an image.`;
  if (!i.build) return `${what}; ${i.unsupported ?? "it cannot be built"}.\n${without}${retired}\n`;
  return `${what}.\nA build: about ${i.build.minutes} min and ${money(i.build.cost)} once, then ${money(i.build.monthly)} a month while it is kept; the cap to give: ${money(i.build.cap)}.\n` +
    `  ${i.next}\n${without}${retired}\n`;
}

function buildText(b: BuildOutcome): string {
  if (b.action === "use") return imageAnswerText(b).replace(/: starts boot from it\./, ": nothing to build.");
  if (b.action === "approve") {
    const given = b.approval === "price-changed" ? `${b.machine} is not as it was when you were last asked about it. ` : b.approvedUsd !== undefined ? `--approved-usd=${b.approvedUsd} is under the estimate and the builder's stop. ` : "";
    return `Nothing was started: ${given}building ${b.machine}'s Remotion image takes about ${duration(b.estimate.seconds)} and ${money(b.estimate.usd)} (${b.estimate.basis}) at up to $${b.pricePerHour}/h, ` +
      `then ${money(b.monthly)} a month while it is kept.\nThe cap to give: ${money(b.cap.usd)} (the builder is stopped once it is spent, after ${duration(b.cap.seconds)} at most):\n  ${b.next}\n`;
  }
  const replaced = b.replaced ? ` It replaced ${b.replaced.image}: ${b.replaced.deleted ? "deleted" : `kept (${b.replaced.problem ?? "kept"}): sergio machines delete-retired ${b.machine}`}.` : "";
  return `Built ${b.image} in ${b.place} on ${b.machine} in ${duration(b.seconds)}: ${money(b.cost)}, in the library's ledger (cap ${money(b.ceiling.usd)}); ` +
    `it bills ${money(b.monthly)} a month while it is kept.${replaced}\n`;
}

function deletedText(d: RetiredDeleted): string {
  const lines = [
    ...d.deleted.map((x) => `Deleted ${x.image} in ${x.place}${x.snapshots.length ? ` and ${x.snapshots.join(", ")}` : ""}.`),
    ...d.kept.map((r) => `Kept ${r.image} in ${r.place}: ${r.problem ?? (r.kept ? "kept on purpose (--include-kept deletes it)" : "not deleted")}.`),
  ];
  return `${lines.length > 0 ? lines.join("\n") : `No retired image of ${d.provider} to delete.`}\n`;
}

// --- Ctrl-C -----------------------------------------------------------------

const SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
const exitCode = (signal: NodeJS.Signals) => (signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143);

/**
 * Listens for Ctrl-C (and termination) while a stop or a build runs, so the
 * process does not die before the machine is deleted and its cost settled:
 * the first signal calls `first`; a second leaves at once, saying `left()`.
 */
function guard(io: MachinesIo, first: (signal: NodeJS.Signals) => void, left: () => string) {
  let caught: NodeJS.Signals | null = null;
  const on = (signal: NodeJS.Signals) => {
    if (caught) {
      io.err(`sergio machines: ${signal} again: leaving now. ${left()}\n`);
      io.exit(exitCode(signal));
      return;
    }
    caught = signal;
    first(signal);
  };
  for (const s of SIGNALS) io.signals.on(s, on);
  return {
    caught: () => caught,
    dispose: () => {
      for (const s of SIGNALS) io.signals.off(s, on);
    },
  };
}

/** Leases still on disk, for a command that leaves early. */
function leasesLeft(libraryRoot: string): string {
  const { found: leases, problems } = readLibraryLeases(libraryRoot);
  if (problems.length > 0) return `A lease may be left that cannot be read: ${problems.join("; ")}: look for its machine in its provider's console.`;
  return leases.length > 0
    ? `Leases left: ${leases.map((l) => `${l.id} (${l.machine})`).join(", ")}: run sergio machines to see whether they still run.`
    : "No lease is left.";
}

async function stopGuarded(io: MachinesIo, libraryRoot: string, id: string): Promise<StopDone> {
  const g = guard(io, (signal) => io.err(`sergio machines: ${signal}: still stopping ${id}: waiting until its provider says it is gone, then settling its cost; ` +
    `${signal} again leaves now (its lease stays: run sergio machines stop ${id} again)\n`), () => leasesLeft(libraryRoot));
  try {
    return await stopLease(libraryRoot, id);
  } finally {
    g.dispose();
  }
}

async function buildGuarded(io: MachinesIo, libraryRoot: string, machine: string, approvedUsd: number | undefined): Promise<{ outcome?: BuildOutcome; error?: unknown; signal?: NodeJS.Signals }> {
  const controller = new AbortController();
  let closing: Promise<string[]> | null = null;
  let finished = false;
  let late: NodeJS.Timeout | undefined;
  const g = guard(io, (signal) => {
    io.err(`sergio machines: ${signal}: deleting ${machine}'s builder, then settling what it cost\n`);
    controller.abort(new MachineError("interrupted", `${signal}: sergio machines build-image was interrupted`));
    // the tools' own exit path: every machine this process rented deleted, each run settled, what is left named
    closing = stopRentedOnExit(`${signal}: sergio machines build-image was interrupted`).then((out) => {
      if (!finished) {
        // the build has not ended though its builder is gone: wait no longer than a settlement takes
        late = setTimeout(() => {
          for (const line of out.left) io.err(`sergio machines: ${line}\n`);
          io.err(`sergio machines: the build did not end after ${RENTED_SETTLE_WAIT_MS / 1000} s: leaving. ${leasesLeft(libraryRoot)}\n`);
          io.exit(exitCode(signal));
        }, RENTED_SETTLE_WAIT_MS);
      }
      return out.left;
    });
  }, () => leasesLeft(libraryRoot));
  let result: { outcome?: BuildOutcome; error?: unknown };
  try {
    result = { outcome: await buildPreparedImage(libraryRoot, machine, approvedUsd, { signal: controller.signal, onLog: (line) => io.err(`${line}\n`) }) };
  } catch (error) {
    result = { error };
  } finally {
    finished = true;
    clearTimeout(late);
    g.dispose();
  }
  const signal = g.caught();
  if (signal) {
    for (const line of await (closing ?? Promise.resolve([] as string[]))) io.err(`sergio machines: ${line}\n`);
    return { ...result, signal };
  }
  return result;
}

// --- the command ------------------------------------------------------------

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Throws unless the operator runs this: the check of `vpr budget release`
 * (the runtime's resolveCliCredential), which stops an accident and not a
 * shell that reads the key file or unsets the variable. Loaded here, so that
 * the other subcommands need no built runtime.
 */
async function operatorOnly(env: NodeJS.ProcessEnv, lease: string): Promise<void> {
  const { defaultOperatorKeyPath, isHeadless, resolveCliCredential } = await import("@studio/runtime/principal");
  let principal: string;
  try {
    // first: a runtime that loads the folder's .env may have the key's file from there
    holdStart();
    principal = resolveCliCredential(env).principal;
  } catch (e) {
    throw new Error(`${message(e)}. Nothing was recorded.`);
  }
  if (principal === "operator") return;
  const why = isHeadless(env)
    ? `${HEADLESS_ENV} is set here, as it is for an agent. Ask the operator to run sergio machines gone ${shellQuote(lease)} in their own terminal.`
    : `There is no operator key at ${env[OPERATOR_KEY_ENV] || defaultOperatorKeyPath()}: the gateway makes one the first time it starts (docs/running.md, "The operator key"). ` +
      `Start it once, or name the file its configuration names in ${OPERATOR_KEY_ENV}, and run this again.`;
  throw new Error(`Only the operator can close a lease: it frees budget. Nothing was recorded. ${why}`);
}

/** Runs `sergio machines …` with these arguments; resolves to the exit code. */
export async function machinesCommand(args: string[], io: MachinesIo = processIo()): Promise<number> {
  let parsed: Parsed;
  try {
    parsed = parseArgs(args);
  } catch (e) {
    if (!(e instanceof Usage)) throw e;
    io.err(`sergio machines: ${e.message}\n\n${USAGE}`);
    return 2;
  }
  if (parsed.command === "help") {
    io.out(USAGE);
    return 0;
  }
  const libraryRoot = libraryRootOf(io.env, io.cwd);
  const json = (value: unknown) => io.out(`${JSON.stringify(value, null, 2)}\n`);
  try {
    switch (parsed.command) {
      case "list": {
        const list = await listRented(libraryRoot);
        const unsaid = notKnownText(list);
        if (parsed.json) {
          json(list);
          if (unsaid) io.err(`sergio machines: ${unsaid}\n`);
        } else io.out(listText(list));
        return unsaid ? 1 : 0;
      }
      case "stop": {
        const done = await stopGuarded(io, libraryRoot, parsed.target!);
        const said = stopText(done);
        if (parsed.json) json(done);
        else io.out(said.text);
        return said.failed ? 1 : 0;
      }
      case "gone": {
        await operatorOnly(io.env, parsed.target!);
        const done = await closeGone(libraryRoot, parsed.target!, parsed.costUsd);
        const said = stopText(done, "Closed the lease of");
        if (parsed.json) json(done);
        else io.out(said.text);
        return said.failed ? 1 : 0;
      }
      case "image": {
        const answer = await imageState(libraryRoot, parsed.target!);
        if (parsed.json) json(answer);
        else io.out(imageAnswerText(answer));
        return 0;
      }
      case "build-image": {
        const { outcome, error, signal } = await buildGuarded(io, libraryRoot, parsed.target!, parsed.approvedUsd);
        if (error !== undefined) {
          io.err(`sergio machines: ${message(error)}\n`);
          return signal ? exitCode(signal) : 1;
        }
        if (parsed.json) json(outcome);
        else io.out(buildText(outcome!));
        return signal ? exitCode(signal) : outcome!.action === "approve" ? 2 : 0;
      }
      case "delete-retired": {
        const done = await deleteRetired(libraryRoot, parsed.target!, { includeKept: parsed.includeKept });
        if (parsed.json) json(done);
        else io.out(deletedText(done));
        return 0;
      }
    }
  } catch (e) {
    io.err(`sergio machines: ${message(e)}\n`);
    return 1;
  }
  return 2;
}
