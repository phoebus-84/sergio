// A batch of a declared job, run on one executor (ADR-0060, phase 2b-3).
//
// The executor is anything an `Exec` reaches: this machine (a local shell),
// a fixed workstation (ssh), or a rented machine (the ssh its lease gives).
// The run is the same everywhere:
//
//   probe (cores, CPU quota, GPUs) → lanes for the batch
//   install (in the background of the SSH session) | inputs, kit and scripts
//     in a few parallel tar streams                     → ready
//   run: `lanes` processes take the units one after the other
//   | pull: each result comes back as soon as it is ready, then the unit's
//     log and exit code; a result never overwrites a file here
//   → the run's folder removed (a rented machine is deleted by its caller)
//
// Nothing here names a machine, a provider or a price.

import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { Readable, type Writable } from "node:stream";
import { MachineError, SSH_FAILED, type Exec, type ExecResult, type ExecutorKind } from "@av/machines";
import {
  envName, globBase, globToRegExp, installScript, lanesFor, parseFacts, PROBE_COMMAND, pullScript, relativeFolder, remotePath, runScript, selectedBy, unitAmount,
  unitCommand, unitInputs, unitParams, placeholdersIn,
  type JobDeclaration, type JobOutput, type Lanes, type MachineFacts, type RunPaths,
} from "./jobs.js";
import { fileSink, memorySink, tarStream, TarReader, type TarSink, type TarSource } from "./tar.js";

/** One unit of a batch, as the caller gives it: where its inputs are here and where its results go. */
export interface BatchUnit {
  id: string;
  /** The folder its input globs are relative to. */
  dir: string;
  /** Where its results land (never overwriting). */
  outputDir: string;
  params?: Record<string, string | number>;
}

export interface LocalFile {
  /** Posix path inside its folder. */
  rel: string;
  local: string;
  size: number;
}

/** Where a batch's files may come from: the kit's folder may not leave `kitBoundary`, a unit's folders not leave `unitsRoot`. */
export interface BatchBounds {
  /** The folder kitRoot must stay in. Default: the declaration's folder, or the kit or channel holding it when that folder is called "jobs". */
  kitBoundary?: string;
  /** The folder every unit's dir and outputDir (and the links among its inputs) must stay in. Default: each unit's own dir for its links, no limit on the folders. */
  unitsRoot?: string;
}

/**
 * Whether `target` is `root` or inside it: by path ("a/../.." resolved), or
 * by both real paths when they exist (a root that is itself a link, as a
 * library or a temporary folder may be, still holds what is really in it).
 */
export function insideFolder(root: string, target: string): boolean {
  const r = path.resolve(root);
  const t = path.resolve(target);
  if (within(r, t)) return true;
  try {
    return within(realpathSync(r), realpathSync(t));
  } catch {
    return false;
  }
}

/** The folder a declaration's kitRoot may reach: its own folder, or the kit or channel holding it when it is a jobs/ folder. */
export function defaultKitBoundary(declarationDir: string): string {
  const dir = path.resolve(declarationDir);
  return path.basename(dir) === "jobs" ? path.dirname(dir) : dir;
}

export interface PreparedUnit {
  id: string;
  dir: string;
  outputDir: string;
  params: Record<string, string>;
  /** Planner units it counts. */
  amount: number;
  files: LocalFile[];
  command: string;
}

export interface PreparedBatch {
  job: JobDeclaration;
  kit: LocalFile[];
  units: PreparedUnit[];
  /** Planner units in all. */
  amount: number;
  /** Bytes to send. */
  bytes: number;
}

type Candidate = LocalFile & { outside?: string };

const within = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/**
 * Files under root/base. A link is followed only to a file, and linked
 * folders inside are not walked; a file whose real path is outside `confine`
 * (a link to it, or a linked folder on the way) is marked.
 */
function walk(root: string, base: string, out: Candidate[], seen: Set<string>, confine: string): void {
  const start = base ? path.join(root, ...base.split("/")) : root;
  if (!existsSync(start)) return;
  const bounds = [path.resolve(confine)];
  try {
    bounds.push(realpathSync(confine));
  } catch {
    // a confine that does not exist holds nothing real: its path alone
  }
  const inBounds = (real: string) => bounds.some((b) => within(b, real));
  const stack = [start];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries;
    let realDir: string;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
      realDir = realpathSync(dir);
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "__pycache__" || e.name === ".git") continue;
        stack.push(full);
      } else if (e.isFile() || e.isSymbolicLink()) {
        const rel = path.relative(root, full).split(path.sep).join("/");
        if (seen.has(rel)) continue;
        let size: number;
        let outside: string | undefined;
        try {
          const own = lstatSync(full);
          let real: string;
          if (own.isSymbolicLink()) {
            const s = statSync(full);
            if (!s.isFile()) continue;
            real = realpathSync(full);
            size = s.size;
          } else {
            if (!own.isFile()) continue;
            real = path.join(realDir, e.name);
            size = own.size;
          }
          if (!inBounds(real)) outside = real;
        } catch {
          continue;
        }
        seen.add(rel);
        out.push({ rel, local: full, size, ...(outside ? { outside } : {}) });
      }
    }
  }
}

/**
 * The files under `root` that `globs` select (a later "!glob" excludes),
 * walking only from the globs' fixed folders. A selected file that is really
 * outside `confine` (default `root`), through a link to it or a linked
 * folder, is refused: it would send that file.
 */
export function selectFiles(root: string, globs: readonly string[], confine = root): LocalFile[] {
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  const bases = [...new Set(globs.filter((g) => !g.startsWith("!")).map(globBase))];
  // A base inside another base is walked with it.
  for (const base of bases.filter((b) => !bases.some((o) => o !== b && (o === "" || b.startsWith(`${o}/`))))) walk(root, base, candidates, seen, confine);
  const selected = candidates.filter((f) => selectedBy(globs, f.rel)).sort((a, b) => a.rel.localeCompare(b.rel));
  const escaping = selected.filter((f) => f.outside);
  if (escaping.length > 0) {
    throw new MachineError("outside-folder", `${escaping.map((f) => `${f.rel} links to ${f.outside}`).join("; ")}: outside ${confine}, so it is not sent`);
  }
  return selected.map(({ outside: _o, ...f }) => f);
}

/**
 * Everything a batch sends, found and checked here before any machine is
 * touched: the kit's files (each kit glob must find one), and each unit's
 * params and inputs (an input a param names must exist).
 */
export function prepareBatch(job: JobDeclaration, declarationDir: string, units: readonly BatchUnit[], bounds: BatchBounds = {}): PreparedBatch {
  if (units.length === 0) throw new MachineError("bad-unit", `a batch of ${job.name} needs at least one unit`);
  const ids = new Set<string>();
  const boundary = path.resolve(bounds.kitBoundary ?? defaultKitBoundary(declarationDir));
  if (!relativeFolder(job.kitRoot)) throw new MachineError("bad-job", `${job.name}: kitRoot "${job.kitRoot}" is not a relative folder`);
  const kitRoot = path.resolve(declarationDir, job.kitRoot);
  if (!insideFolder(boundary, kitRoot)) throw new MachineError("bad-job", `${job.name}: kitRoot "${job.kitRoot}" (${kitRoot}) leaves ${boundary}, the folder its declaration may reach`);
  const kit = job.install.kit.length > 0 ? selectFiles(kitRoot, job.install.kit, boundary) : [];
  for (const g of job.install.kit) {
    if (!g.startsWith("!") && !kit.some((f) => globToRegExp(g).test(f.rel))) throw new MachineError("bad-job", `${job.name}: the kit file(s) ${g} are not in ${kitRoot}`);
  }
  const prepared: PreparedUnit[] = [];
  for (const unit of units) {
    if (ids.has(unit.id)) throw new MachineError("bad-unit", `two units of the batch are called ${unit.id}`);
    ids.add(unit.id);
    const params = unitParams(job, unit);
    if (bounds.unitsRoot) {
      for (const [what, folder] of [["dir", unit.dir], ["outputDir", unit.outputDir]] as const) {
        if (!insideFolder(bounds.unitsRoot, folder)) throw new MachineError("bad-unit", `unit ${unit.id}: its ${what} ${folder} is outside ${bounds.unitsRoot}`);
      }
    }
    const globs = unitInputs(job, params);
    const files = selectFiles(unit.dir, globs, bounds.unitsRoot ?? unit.dir);
    job.inputs.forEach((g, k) => {
      if (placeholdersIn(g).length > 0 && !globs[k]!.startsWith("!") && !files.some((f) => globToRegExp(globs[k]!).test(f.rel))) {
        throw new MachineError("bad-unit", `unit ${unit.id}: ${globs[k]} is not in ${unit.dir}`);
      }
    });
    prepared.push({ id: unit.id, dir: unit.dir, outputDir: unit.outputDir, params, amount: unitAmount(job, params), files, command: unitCommand(job, params) });
  }
  const bytes = kit.reduce((n, f) => n + f.size, 0) + prepared.reduce((n, u) => n + u.files.reduce((m, f) => m + f.size, 0), 0);
  return { job, kit, units: prepared, amount: prepared.reduce((n, u) => n + u.amount, 0), bytes };
}

// ── This machine as an executor ──────────────────────────────────────────────

/** The POSIX shell for jobs run here: AVG_JOB_SHELL, else Git's bash on Windows (never WSL's), else bash. */
export function defaultJobShell(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  const named = env.AVG_JOB_SHELL?.trim();
  if (named) return named;
  if (platform !== "win32") return "bash";
  const candidates = [env.ProgramFiles, env.ProgramW6432, env["ProgramFiles(x86)"]].filter(Boolean).map((p) => path.join(p!, "Git", "bin", "bash.exe"));
  for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    if (existsSync(path.join(dir, "git.exe"))) candidates.push(path.join(dir, "..", "bin", "bash.exe"), path.join(dir, "..", "..", "bin", "bash.exe"));
  }
  return candidates.find((c) => existsSync(c)) ?? "bash";
}

/** An Exec that runs commands in a shell on this machine; the destination is ignored. */
export function localShellExec(program = defaultJobShell(), env?: NodeJS.ProcessEnv): Exec {
  return (_destination, command, input = {}) => new Promise<ExecResult>((resolve, reject) => {
    const child = spawn(program, ["-c", command], {
      stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...(env ? { env } : {}), ...(input.signal ? { signal: input.signal } : {}),
    });
    const out: Buffer[] = [];
    const tail: string[] = [];
    let partial = "";
    const line = (text: string) => {
      tail.push(text);
      if (tail.length > 40) tail.shift();
      input.onStderrLine?.(text);
    };
    child.stderr.setEncoding("utf-8");
    child.stderr.on("data", (chunk: string) => {
      const lines = (partial + chunk).split(/\r?\n/);
      partial = lines.pop() ?? "";
      for (const l of lines) line(l);
    });
    let written: Promise<void> = Promise.resolve();
    if (input.stdout) {
      const sink = input.stdout;
      child.stdout.pipe(sink);
      written = new Promise((done, fail) => {
        sink.on("finish", () => done());
        sink.on("error", fail);
      });
    } else child.stdout.on("data", (b: Buffer) => out.push(b));
    child.on("error", (e) => reject(input.signal?.aborted || e.name === "AbortError"
      ? new MachineError("interrupted", "the run was stopped as asked")
      : new MachineError("shell-unavailable", `${program} could not run: ${e.message}`)));
    child.on("close", (code) => {
      if (partial) line(partial);
      written.then(() => resolve({ code: code ?? SSH_FAILED, stdout: Buffer.concat(out).toString("utf-8"), stderr: tail.join("\n") }), reject);
    });
    child.stdin.on("error", () => undefined);
    const data = input.stdin;
    if (data === undefined) child.stdin.end();
    else if (typeof data === "string" || Buffer.isBuffer(data)) child.stdin.end(data);
    else Readable.from(data).on("error", (e) => child.stdin.destroy(e)).pipe(child.stdin);
  });
}

// ── The run ──────────────────────────────────────────────────────────────────

export interface JobTarget {
  /** The executor's name: "local", or a machine of machines.json. */
  name: string;
  kind: Exclude<ExecutorKind, "service">;
  exec: Exec;
  destination: string;
  /** Whether the run may install system packages (a rented machine); elsewhere they are only checked. */
  system: boolean;
  /** Parallel tar streams for the inputs. Default 4 (1 here). */
  streams?: number;
  /** The jobs' root on the machine. Default ~/.sergio-jobs. */
  root?: string;
}

export interface UnitResult {
  id: string;
  ok: boolean;
  code: number;
  /** Seconds its command ran. */
  seconds: number;
  /** Results kept, where they landed here. */
  outputs: string[];
  /** Intermediates, in the run's staging folder here. */
  staged: string[];
  /** The last lines of its log. */
  log: string;
}

export interface JobRunResult {
  executor: string;
  lanes: Lanes;
  facts: MachineFacts;
  units: UnitResult[];
  /** Seconds from the call until the install and inputs were done. */
  startSeconds: number;
  /** Seconds from ready until the last result was here. */
  workSeconds: number;
  sentBytes: number;
}

export interface RunJobOptions {
  runId: string;
  /** Where intermediates (keep: false) land here: <staging>/<unit>/<path>. */
  staging: string;
  signal?: AbortSignal;
  onLog?: (line: string) => void;
  /** Called once the machine is installed and has the inputs (a rented run's start ends here). */
  onReady?: () => void;
  /** Called as each unit's results and exit code are here. */
  onUnit?: (unit: UnitResult) => void;
  /**
   * Gives a result, whole at `made` in the staging, the name `file`, where
   * nothing is, and answers where it is then: elsewhere, when it may not be
   * there. Its folder may not be there yet. Default: it is made beside its
   * place, and renamed.
   */
  place?: (made: string, file: string, unit: string) => string | Promise<string>;
  /** Seconds between the pull's looks. Default 2. */
  pollSeconds?: number;
  /** Leave the run's folder on the machine (to look at it). */
  keepRun?: boolean;
  now?: () => number;
}

/** A name is taken by anything there, a link included: existsSync follows a link and calls a dangling one free, and a write would follow it. */
const nameTaken = (p: string) => lstatSync(p, { throwIfNoEntry: false }) !== undefined;

/** `file`, or `file-2`, `file-3`… : the first name not taken here, a link (dangling or not) counting as taken. */
export function uniquePath(file: string, taken: (p: string) => boolean = nameTaken): string {
  if (!taken(file)) return file;
  const ext = path.extname(file);
  const stem = file.slice(0, file.length - ext.length);
  for (let n = 2; ; n++) {
    const next = `${stem}-${n}${ext}`;
    if (!taken(next)) return next;
  }
}

/** Splits files over `n` streams, the largest first, each to the stream with the fewest bytes so far. */
export function splitStreams<T extends { size: number }>(files: readonly T[], n: number): T[][] {
  const streams = Array.from({ length: Math.max(1, n) }, () => ({ bytes: 0, files: [] as T[] }));
  for (const f of [...files].sort((a, b) => b.size - a.size)) {
    const least = streams.reduce((a, b) => (b.bytes < a.bytes ? b : a));
    least.files.push(f);
    least.bytes += f.size;
  }
  return streams.filter((s) => s.files.length > 0).map((s) => s.files);
}

function outputFor(job: JobDeclaration, rel: string): JobOutput | undefined {
  return job.outputs.find((o) => globToRegExp(o.glob).test(rel));
}

const tailOf = (text: string, lines = 30) => text.split(/\r?\n/).filter((l) => l.trim()).slice(-lines).join("\n");

/**
 * Runs a prepared batch on `target`. Units that fail are results, not
 * errors; an error is the run itself failing (the install, the inputs, the
 * connection). The run's folder on the machine is removed at the end, also
 * on an error, unless `keepRun`.
 */
export async function runJobOn(target: JobTarget, batch: PreparedBatch, options: RunJobOptions): Promise<JobRunResult> {
  const { job } = batch;
  const log = options.onLog ?? (() => undefined);
  const now = options.now ?? Date.now;
  const started = now();
  const root = target.root ?? "~/.sergio-jobs";
  const paths: RunPaths = { env: `${root}/env/${envName(job)}`, run: `${root}/runs/${options.runId}` };
  const run = remotePath(paths.run);
  const controller = new AbortController();
  const outer = options.signal;
  const onOuter = () => controller.abort(outer?.reason);
  outer?.addEventListener("abort", onOuter, { once: true });
  if (outer?.aborted) controller.abort(outer.reason);
  const signal = controller.signal;
  const exec = (command: string, input: Parameters<Exec>[2] = {}) => target.exec(target.destination, command, { ...input, signal });
  const failed = (what: string, r: ExecResult) => new MachineError("job-failed", `${job.name} on ${target.name}: ${what} (exit ${r.code})${r.stderr.trim() ? `: ${tailOf(r.stderr, 12)}` : ""}`);
  let touched = false;
  let reader: TarReader | undefined;

  try {
    // 1. the machine's folder and what it is
    touched = true;
    const probe = await exec(`mkdir -p ${run} && { ${PROBE_COMMAND}; }`);
    if (probe.code !== 0) throw failed("could not prepare the run's folder", probe);
    const facts = parseFacts(probe.stdout);
    const lanes = lanesFor(job, facts, batch.units.length);
    log(`${target.name}: ${lanes.cores} core(s)${facts.cpuQuota && facts.cpuQuota < facts.cores ? ` (quota of ${facts.cores})` : ""}${lanes.gpus > 0 ? `, ${lanes.gpus} GPU(s)` : ""}: ` +
      `${lanes.processes} unit(s) at once, ${lanes.threads} thread(s) each (${lanes.reason})`);

    // 2. install | inputs, side by side
    const sources: (TarSource & { size: number })[] = [
      ...batch.kit.map((f) => ({ name: `kit/${f.rel}`, file: f.local, size: f.size })),
      ...batch.units.flatMap((u) => u.files.map((f) => ({ name: `u/${u.id}/${f.rel}`, file: f.local, size: f.size }))),
    ];
    const scripts: (TarSource & { size: number })[] = [
      { name: "run.sh", data: runScript(job, paths, lanes), size: 0 },
      { name: "pull.sh", data: pullScript(job, paths, { pollSeconds: options.pollSeconds ?? 2 }), size: 0 },
      { name: "units.txt", data: `${batch.units.map((u) => u.id).join("\n")}\n`, size: 0 },
      ...batch.units.map((u) => ({ name: `cmd/${u.id}.sh`, data: u.command, size: 0 })),
    ];
    const streams = splitStreams(sources, target.streams ?? (target.kind === "here" ? 1 : 4));
    if (streams.length === 0) streams.push([]);
    streams[0]!.unshift(...scripts);
    log(`${target.name}: installing ${job.name} while ${sources.length} file(s) (${(batch.bytes / 1e6).toFixed(1)} MB) go in ${streams.length} stream(s)`);
    const install = exec(`cd ${run} && cat > install.sh && bash install.sh < /dev/null`, {
      stdin: installScript(job, paths, { system: target.system }),
      onStderrLine: (l) => l.startsWith("SJ ") && log(`${target.name}: ${l.slice(3)}`),
    }).then((r) => {
      if (r.code !== 0) throw failed("the install failed", r);
    });
    const sending = streams.map((files) => exec(`mkdir -p ${run} && tar -xf - -C ${run}`, { stdin: tarStream(files) }).then((r) => {
      if (r.code !== 0) throw failed("the inputs did not arrive", r);
    }));
    await Promise.all([install, ...sending].map((p) => p.catch((e: unknown) => {
      controller.abort(e);
      throw e;
    })));
    const readyAt = now();
    options.onReady?.();
    log(`${target.name}: ready after ${Math.round((readyAt - started) / 1000)} s; ${batch.units.length} unit(s)`);

    // 3. run | pull
    const results = new Map<string, UnitResult>();
    const pending = new Map<string, { outputs: string[]; staged: string[]; log: string }>();
    const units = new Map(batch.units.map((u) => [u.id, u]));
    const entry = (id: string) => {
      let p = pending.get(id);
      if (!p) pending.set(id, (p = { outputs: [], staged: [], log: "" }));
      return p;
    };
    // What is given its name may take a moment to be: one after the other, and a unit is told of once its results are.
    let line: Promise<unknown> = Promise.resolve();
    const inLine = (work: () => unknown) => {
      line = line.then(work);
      line.catch((e: unknown) => controller.abort(e));
    };
    reader = new TarReader(({ name }): TarSink | null => {
      const status = /^\.sergio\/([^/]+)\.(log|code)$/.exec(name);
      if (status) {
        const [, id, kind] = status;
        if (!units.has(id!)) return null;
        return memorySink((data) => {
          const p = entry(id!);
          if (kind === "log") return void (p.log = tailOf(data.toString("utf-8")));
          const [code = "255", seconds = "0"] = data.toString("utf-8").trim().split(/\s+/);
          inLine(() => {
            const result: UnitResult = { id: id!, ok: Number(code) === 0, code: Number(code), seconds: Number(seconds), outputs: p.outputs, staged: p.staged, log: p.log };
            results.set(id!, result);
            log(`${target.name}: ${id} ${result.ok ? "done" : `failed (exit ${result.code})`} in ${result.seconds} s, ${p.outputs.length} result(s)${result.ok ? "" : `: ${tailOf(p.log, 3)}`}`);
            options.onUnit?.(result);
          });
        }, 64 * 1024);
      }
      const slash = name.indexOf("/");
      const id = name.slice(0, slash);
      const unit = units.get(id);
      if (!unit || slash < 0) return null;
      const rel = name.slice(slash + 1);
      const spec = outputFor(job, rel);
      // a file no output glob declares (the machine's shell matched it more loosely) never lands in the library
      const keep = spec?.keep ?? false;
      if (!spec) log(`${target.name}: ${id}: ${rel} matches no output glob: staged, not kept`);
      const desired = path.join(keep ? unit.outputDir : path.join(options.staging, id), ...rel.split("/"));
      const partial = `${keep && options.place ? path.join(options.staging, id, ...rel.split("/")) : desired}.part-${process.pid}`;
      mkdirSync(path.dirname(partial), { recursive: true });
      return fileSink(partial, () => inLine(async () => {
        const named = keep ? uniquePath(desired) : desired;
        if (!keep) rmSync(named, { force: true });
        let final = named;
        if (keep && options.place) final = await options.place(partial, named, id);
        else renameSync(partial, named);
        (keep ? entry(id).outputs : entry(id).staged).push(final);
        if (keep) log(`${target.name}: ${id}: ${rel} → ${final}`);
      }));
    });
    const pulled = exec(`bash ${run}/pull.sh`, { stdout: reader as Writable });
    const ran = exec(`bash ${run}/run.sh`, { onStderrLine: (l) => l.startsWith("SJ ") && log(`${target.name}: ${l.slice(3)}`) }).then((r) => {
      // The run script ends with its lanes (0, whatever the units did); a lost connection is ssh's own exit code.
      if (r.code === SSH_FAILED) throw failed("the connection was lost during the run", r);
      // anything else stopped it before its lanes (its folder gone): the pull is stopped too, not left polling
      if (r.code !== 0) throw failed("the run script stopped before its units", r);
      return r;
    });
    await Promise.all([ran, pulled].map((p) => p.catch((e: unknown) => {
      controller.abort(e);
      throw e;
    }))).then(([, pull]) => {
      if ((pull as ExecResult).code !== 0) throw failed("bringing the results back failed", pull as ExecResult);
    }).finally(() => line);
    const done = now();
    const ordered = batch.units.map((u) => results.get(u.id) ?? {
      id: u.id, ok: false, code: 255, seconds: 0, outputs: entry(u.id).outputs, staged: entry(u.id).staged, log: "its exit code never came back",
    });
    return {
      executor: target.name, lanes, facts, units: ordered,
      startSeconds: (readyAt - started) / 1000, workSeconds: (done - readyAt) / 1000, sentBytes: batch.bytes,
    };
  } finally {
    outer?.removeEventListener("abort", onOuter);
    // a pull stopped in the middle of a result leaves no partial file (.part-<pid>) behind
    if (reader && !reader.writableFinished) reader.destroy();
    if (touched && !options.keepRun && target.kind !== "rented") {
      // A run cut short (cancelled, its connection lost) leaves its scripts running there: killing the local
      // shell or ssh client does not reach them. Unless its lanes ended (lanes.done: all.done is no sign, the
      // run script's EXIT trap writes it when that script is killed too), its lanes' process groups (what
      // each unit started), the run and the pull are stopped; then the services the install started, then the
      // run's folder. The environment stays for the next run. Awaited before a GPU lock is let go.
      const cleanup = [
        `if [ ! -e ${run}/lanes.done ]; then for f in lanes run pull; do if [ -f ${run}/$f.pid ]; then while read -r p; do kill -TERM -- "-$p" 2>/dev/null; kill -TERM "$p" 2>/dev/null; done < ${run}/$f.pid; fi; done; fi`,
        `if [ -f ${run}/services.pid ]; then while read -r p; do kill "$p" 2>/dev/null; done < ${run}/services.pid; fi`,
        `rm -rf ${run}`,
      ].join("; ");
      await target.exec(target.destination, cleanup, {}).catch((e: unknown) => log(`${target.name}: could not remove ${paths.run}: ${e instanceof Error ? e.message : String(e)}`));
    }
  }
}
