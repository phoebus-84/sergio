// Building this installation's prepared image (ADR-0060, "Prepared images
// belong to the installation"): a clean machine from the provider's base
// image, the role's install recipe run on it and verified, then the
// provider's own image step, the image recorded with the fingerprint of what
// it installed, and the builder always deleted.
//
// AWS: `create-image` WITH reboot (an image taken from a running disk had
// half-written files in our test), wait until available, tagged with the
// recipe, its fingerprint and the commit. RunPod starts from public Docker
// images: building one is not supported yet (a registry image is a later
// option), and the result says so before anything is started.
//
// Nothing here builds on its own: `ensureImage` only says whether the record
// still matches and, when not, what building would take and cost, so the tool
// asks the operator first.
//
// Recipes are generic: this package knows no engine. The Remotion engine's
// recipe belongs to @av/render-worker (which depends on this package, never
// the other way round): fingerprint = its setup.sh and engine.env.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { MachineError } from "./errors.js";
import type { Machines } from "./file.js";
import { isObject } from "./fields.js";
import {
  asksForRecordedImage, findImage, fingerprint, forgetRetiredImage, installationId, readImagesFile, readRetiredImages, recordImage, retireImage,
  type ImageRecord, type RetiredImage,
} from "./images.js";
import { rentedMachine, withRentedMachine, type Lease, type RentedSession, type WithRentedOptions } from "./lease.js";
import { type AwsCall, type AwsProvision, awsRun } from "./providers/aws.js";
import { RUNPOD_IMAGE_PLACE } from "./providers/runpod.js";
import { realSleep, runCommand, said, saysMore, type CommandRunner, type Provision, type ProvisionerDeps } from "./provision.js";
import { shellPath, type ExecInput, type ExecResult } from "./ssh.js";

/** What a recipe's steps get: the builder (or a machine just booted from the image), reached over SSH. */
export interface RecipeContext {
  /** Runs a shell command line on the machine. */
  exec: (command: string, input?: ExecInput) => Promise<ExecResult>;
  /** Runs it and returns stdout; a non-zero exit throws with its last stderr line. */
  run: (command: string, input?: ExecInput) => Promise<string>;
  destination: string;
  /** The machine's SSH port, for programs that connect on their own (git's push). */
  port?: number;
  /** The builder's lease: its known-hosts file (`knownHostsFile(lease)`), type and place. */
  lease?: Lease;
  signal: AbortSignal;
  log: (line: string) => void;
}

/** Files whose contents (in order) and words that make a recipe's fingerprint; or a string, hashed as it is. */
export type FingerprintInputs = string | { files: string[]; text?: string };

export interface ImageRecipe {
  /** The recipe recorded with the image: a role ("remotion") or a name of its own. */
  name: string;
  /** What the image installs: a changed input makes the recorded image stale. */
  fingerprint: FingerprintInputs;
  /** Installs the role on a clean machine. Throws when it fails. */
  install(context: RecipeContext): Promise<void>;
  /** Checks what was installed answers (an engine's version, a tool's --help). Throws when it does not. */
  verify(context: RecipeContext): Promise<void>;
  /**
   * Directories to read once, in parallel, right after a machine boots from
   * the image: a disk born from a snapshot fetches each block on first read,
   * so the first job is slow unless these are read before it (node_modules,
   * the engine's binaries, a browser).
   */
  warmUp?: string[];
  /** What a build takes, measured: seconds of builder time, and the image's size. */
  estimate?: { buildSeconds?: number; installSeconds?: number; imageGb?: number };
}

/** The provider's image step. One per provider; AWS is built in. */
export interface ImageMaker {
  /** The place an image of this builder is recorded for (an AWS region). */
  place(spec: Provision, lease: Lease): string;
  /** The account it will belong to, when the provider can say. */
  account?(spec: Provision, place: string): Promise<string | undefined>;
  /**
   * Takes the image of the builder, consistently (AWS: with a reboot). It gets
   * no abort signal: an image the provider registers is always known to the
   * caller, which records it before honouring an abort.
   */
  create(spec: Provision, request: { instance: string; place: string; name: string; description: string; tags: Record<string, string> }): Promise<string>;
  /** Resolves once the image can be started from; throws when it failed. */
  waitAvailable(spec: Provision, image: { id: string; place: string }, signal?: AbortSignal): Promise<{ sizeGb?: number }>;
  /**
   * Deletes the image and its own snapshots; returns the snapshots deleted.
   * Refuses (`image-not-ours`) an image it cannot show this installation
   * built: of this account, tagged by the builder with the recipe (and the
   * fingerprint, and the installation) given. `onSnapshots` is told every snapshot before the image
   * is deregistered, to record them; the snapshots given (recorded on an
   * earlier pass) are deleted too, also when the image is already gone. A
   * snapshot that cannot be deleted fails the call (`image-left`).
   */
  remove(
    spec: Provision,
    image: { id: string; place: string; recipe?: string; fingerprint?: string; installation?: string; snapshots?: string[] },
    onSnapshots?: (snapshots: string[]) => void,
  ): Promise<{ snapshots: string[] }>;
}

export type ImageMakers = Readonly<Record<string, (deps: ProvisionerDeps) => ImageMaker>>;

/** The most create-image is waited for (it answers once the image is registered, before the reboot ends). */
const CREATE_IMAGE_TIMEOUT_MS = 120_000;

/** Deletes of a snapshot still in use (right after its image was deregistered), 5 s apart: a minute. */
const SNAPSHOT_IN_USE_TRIES = 12;

/** The tags an image this package built carries. */
export const IMAGE_TAGS = {
  recipe: "av-recipe",
  fingerprint: "av-fingerprint",
  commit: "av-commit",
  machine: "av-built-on",
  /** The computer whose build made it (`installationId`): only that one deletes it. */
  installation: "av-installation",
} as const;

/** The recipe's fingerprint: its files' contents (relative to `root`) and its words. */
export function recipeFingerprint(recipe: Pick<ImageRecipe, "fingerprint">, root = process.cwd()): string {
  const inputs = recipe.fingerprint;
  if (typeof inputs === "string") return fingerprint([inputs]);
  if (inputs.files.length === 0 && inputs.text === undefined) throw new MachineError("bad-recipe", "a recipe's fingerprint needs files or text");
  return fingerprint([
    ...inputs.files.map((f) => {
      try {
        return readFileSync(path.resolve(root, f));
      } catch (e) {
        throw new MachineError("bad-recipe", `the recipe's fingerprint file ${f} cannot be read: ${e instanceof Error ? e.message : String(e)}`);
      }
    }),
    ...(inputs.text !== undefined ? [inputs.text] : []),
  ]);
}

/** A shell command that reads every file under the directories once, many at a time; a missing directory is skipped. */
export function warmUpCommand(directories: string[], parallel = 16): string {
  const each = directories.map((d) => `( [ -d ${shellPath(d)} ] && find ${shellPath(d)} -type f -print0 | xargs -0 -r -P ${parallel} -n 64 cat > /dev/null 2>&1 ) &`);
  return `${each.join(" ")} wait; true`;
}

/**
 * Reads the recipe's warm-up directories on a machine just booted from its
 * image. Never fatal: a warm-up that fails only leaves the first job slower.
 * Start it without awaiting to overlap it with sending the batch's files.
 */
export async function warmUp(
  session: Pick<RentedSession, "exec" | "destination"> & { signal?: AbortSignal },
  recipe: Pick<ImageRecipe, "warmUp">,
  options: { parallel?: number; now?: () => number } = {},
): Promise<{ ok: boolean; seconds: number; skipped?: true }> {
  const now = options.now ?? Date.now;
  if (!recipe.warmUp || recipe.warmUp.length === 0) return { ok: true, seconds: 0, skipped: true };
  const t0 = now();
  const answer = await session.exec(session.destination, warmUpCommand(recipe.warmUp, options.parallel), session.signal ? { signal: session.signal } : {}).catch(() => ({ code: 1 }));
  return { ok: answer.code === 0, seconds: (now() - t0) / 1000 };
}

/** The places a block's machine can start in, in the order a start tries them. */
export function imagePlaces(spec: Provision): string[] {
  if (spec.provider === "runpod") return [RUNPOD_IMAGE_PLACE];
  const s = spec as Partial<AwsProvision>;
  return s.regions ?? (s.region ? [s.region] : []);
}

// ---------------------------------------------------------------- AWS

const AWS_IMAGE_NAME_BAD = /[^A-Za-z0-9()[\] ./'@_-]/g;

export function awsImageMaker(deps: ProvisionerDeps = {}): ImageMaker {
  const run: CommandRunner = deps.run ?? runCommand;
  const sleep = deps.sleep ?? realSleep;
  const call = async (spec: Provision, region: string, args: AwsCall, signal?: AbortSignal, timeoutMs?: number) => {
    const profile = (spec as AwsProvision).profile;
    return awsRun(run, args, region, profile, {
      ...(signal ? { signal } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
  };
  const must = async <T>(spec: Provision, region: string, args: AwsCall, signal?: AbortSignal): Promise<T> => {
    const r = await call(spec, region, args, signal);
    if (r.code !== 0) throw new MachineError("provider-failed", `aws ${args.slice(0, 2).join(" ")} failed in ${region}: ${said(r.stderr)}`);
    const clean = r.stdout.replace(/\r/g, "").trim();
    return (clean ? JSON.parse(clean) : {}) as T;
  };
  type Described = {
    Images?: {
      State?: string;
      StateReason?: { Message?: string };
      OwnerId?: string;
      Tags?: { Key?: string; Value?: string }[];
      BlockDeviceMappings?: { Ebs?: { SnapshotId?: string; VolumeSize?: number } }[];
    }[];
  };
  const describe = async (spec: Provision, region: string, id: string) => {
    const r = await call(spec, region, ["ec2", "describe-images", ["--image-ids", id]]);
    if (r.code !== 0) {
      if (/InvalidAMIID\.(NotFound|Unavailable)/.test(r.stderr)) return undefined;
      throw new MachineError("provider-failed", `aws ec2 describe-images failed in ${region}: ${said(r.stderr)}`);
    }
    // only a list says that there is none: an image taken for gone is no longer said to bill
    const notSaid = () => new MachineError("provider-failed", `AWS did not say whether image ${id} exists in ${region} (its answer is not a list of images)`);
    let answer: unknown;
    try {
      answer = JSON.parse(r.stdout);
    } catch {
      throw notSaid();
    }
    if (!isObject(answer) || !Array.isArray(answer.Images) || answer.NextToken || saysMore(answer) || !answer.Images.every((i) => isObject(i))) throw notSaid();
    return (answer as Described).Images![0];
  };
  /** Deletes a snapshot: one still in use right after its image went is asked again for a minute; one not found is gone. */
  const deleteSnapshot = async (spec: Provision, region: string, id: string) => {
    for (let tries = 1; ; tries++) {
      const r = await call(spec, region, ["ec2", "delete-snapshot", ["--snapshot-id", id]]);
      if (r.code === 0 || /InvalidSnapshot\.NotFound/.test(r.stderr)) return;
      if (/InvalidSnapshot\.InUse/.test(r.stderr) && tries < SNAPSHOT_IN_USE_TRIES) {
        await sleep(5_000);
        continue;
      }
      throw new MachineError("provider-failed", `aws ec2 delete-snapshot failed in ${region}: ${said(r.stderr)}`);
    }
  };
  const account = async (spec: Provision, region: string) => {
    const r = await call(spec, region, ["sts", "get-caller-identity"]).catch(() => null);
    if (!r || r.code !== 0) return undefined;
    try {
      return (JSON.parse(r.stdout.replace(/\r/g, "").trim()) as { Account?: string }).Account;
    } catch {
      return undefined;
    }
  };
  /** Deregisters an image shown ours (refused otherwise); returns its snapshots, told to `onSnapshots` first. */
  const deregister = async (
    spec: Provision, image: { id: string; place: string; recipe?: string; fingerprint?: string; installation?: string }, found: NonNullable<Awaited<ReturnType<typeof describe>>>,
    recorded: string[], onSnapshots?: (snapshots: string[]) => void,
  ): Promise<string[]> => {
    // only an image this installation built: of this account, with the builder's tags
    const tags = Object.fromEntries((found.Tags ?? []).map((t) => [t.Key ?? "", t.Value ?? ""]));
    const ours = await account(spec, image.place);
    const problems: string[] = [];
    if (!ours) problems.push("this account could not be read (aws sts get-caller-identity), so the image cannot be shown ours");
    else if (found.OwnerId !== ours) problems.push(`it belongs to account ${found.OwnerId ?? "(not said)"}, not ${ours}`);
    const recipe = tags[IMAGE_TAGS.recipe];
    if (!recipe) problems.push(`it has no ${IMAGE_TAGS.recipe} tag: @av/machines did not build it`);
    else if (image.recipe !== undefined && recipe !== image.recipe) problems.push(`its ${IMAGE_TAGS.recipe} is ${recipe}, not ${image.recipe}`);
    if (image.fingerprint !== undefined && tags[IMAGE_TAGS.fingerprint] !== image.fingerprint) {
      problems.push(`its ${IMAGE_TAGS.fingerprint} is ${tags[IMAGE_TAGS.fingerprint] ?? "(none)"}, not the recorded ${image.fingerprint}`);
    }
    // the same account may hold another computer's images (a library synced between two): never delete those
    if (image.installation !== undefined) {
      const by = tags[IMAGE_TAGS.installation];
      if (!by) problems.push(`it has no ${IMAGE_TAGS.installation} tag, so no installation can be shown to have built it: delete it in AWS's console if it is not in use`);
      else if (by !== image.installation) problems.push(`its ${IMAGE_TAGS.installation} is ${by}, not this installation's ${image.installation}: the computer that built it deletes it`);
    }
    if (problems.length > 0) throw new MachineError("image-not-ours", `image ${image.id} in ${image.place} was not deleted: ${problems.join("; ")}`);
    const all = [...new Set([...recorded, ...(found.BlockDeviceMappings ?? []).map((m) => m.Ebs?.SnapshotId).filter((s): s is string => Boolean(s))])];
    // recorded before the image goes: should a snapshot's delete fail, it is still known
    onSnapshots?.(all);
    await must(spec, image.place, ["ec2", "deregister-image", ["--image-id", image.id]]);
    return all;
  };
  return {
    place: (_spec, lease) => lease.region!,
    account,
    async create(spec, request) {
      const tags = Object.entries({ Name: request.name, ...request.tags }).map(([Key, Value]) => ({ Key, Value }));
      const name = request.name.replace(AWS_IMAGE_NAME_BAD, "-").slice(0, 128);
      const timeoutMs = deps.requestTimeoutMs ?? CREATE_IMAGE_TIMEOUT_MS;
      const r = await call(spec, request.place, [
        "ec2", "create-image", ["--instance-id", request.instance],
        ["--name", name],
        ["--description", request.description.slice(0, 255)],
        // a consistent disk: AWS stops the system cleanly before the snapshot (an image of a running disk was corrupt)
        ["--reboot"],
        ["--tag-specifications", JSON.stringify(["image", "snapshot"].map((ResourceType) => ({ ResourceType, Tags: tags })))],
      ], undefined, timeoutMs);
      if (r.timedOut) {
        // the answer is lost, not necessarily the image: the name is unique to this build, so look for it
        for (let tries = 0; tries < 3; tries++) {
          if (tries > 0) await sleep(5_000);
          const found = await call(spec, request.place, ["ec2", "describe-images", ["--owners", "self"], ["--filters", `Name=name,Values=${name}`]]);
          const id = found.code === 0 ? (JSON.parse(found.stdout.trim() || "{}") as { Images?: { ImageId?: string }[] }).Images?.[0]?.ImageId : undefined;
          if (id) return id;
        }
        throw new MachineError("provider-failed", `aws ec2 create-image did not answer in ${Math.round(timeoutMs / 1000)} s, and no image named ${name} is listed in ${request.place}: check AWS's console for it`);
      }
      if (r.code !== 0) throw new MachineError("provider-failed", `aws ec2 create-image failed in ${request.place}: ${said(r.stderr)}`);
      const made = JSON.parse(r.stdout.replace(/\r/g, "").trim() || "{}") as { ImageId?: string };
      if (!made.ImageId) throw new MachineError("provider-failed", `aws ec2 create-image did not say the image it made of ${request.instance}`);
      return made.ImageId;
    },
    async waitAvailable(spec, image, signal) {
      // the CLI's waiter gives up after 10 minutes; a large disk takes longer, so wait in rounds (an hour at most)
      for (let round = 0; round < 6; round++) {
        signal?.throwIfAborted();
        await call(spec, image.place, ["ec2", "wait", "image-available", ["--image-ids", image.id]], signal);
        const found = await describe(spec, image.place, image.id);
        const state = found?.State ?? "missing";
        if (state === "available") {
          const sizes = (found!.BlockDeviceMappings ?? []).map((m) => m.Ebs?.VolumeSize ?? 0);
          const sizeGb = sizes.reduce((a, b) => a + b, 0);
          return sizeGb > 0 ? { sizeGb } : {};
        }
        if (state !== "pending") throw new MachineError("image-failed", `AWS image ${image.id} in ${image.place} is ${state}${found?.StateReason?.Message ? `: ${found.StateReason.Message}` : ""}`);
        await sleep(15_000);
      }
      throw new MachineError("image-failed", `AWS image ${image.id} in ${image.place} was still pending after an hour`);
    },
    async remove(spec, image, onSnapshots) {
      const found = await describe(spec, image.place, image.id);
      let snapshots = [...(image.snapshots ?? [])];
      if (found) snapshots = await deregister(spec, image, found, snapshots, onSnapshots);
      // the snapshots, also those recorded when the image went on an earlier pass: one not found is already deleted
      const left: string[] = [];
      for (const s of snapshots) {
        try {
          await deleteSnapshot(spec, image.place, s);
        } catch (e) {
          left.push(`${s}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (left.length > 0) {
        throw new MachineError("image-left", `image ${image.id} in ${image.place} is ${found ? "deregistered" : "gone"}, but its snapshots could not all be deleted (${left.join("; ")}): they bill each month until they are`);
      }
      return { snapshots };
    },
  };
}


/** The providers whose images this package can build. RunPod is not one yet. */
export const BUILT_IN_IMAGE_MAKERS: ImageMakers = Object.freeze({ aws: awsImageMaker });

// ---------------------------------------------------------------- build

export interface BuildImageOptions extends Omit<WithRentedOptions, "images"> {
  machines: Machines;
  /** The rented machine of the file to build on: its block says the provider, the types and the place. */
  machine: string;
  recipe: ImageRecipe;
  /** The installation's images record (the library's .render/images.json). */
  record: string;
  /** Where the recipe's fingerprint files are read from; default the current directory. */
  root?: string;
  /** The commit of the code installed: tagged and recorded. */
  commit?: string;
  /** This computer's installation id, tagged on the image; default `installationId()`. */
  installation?: string;
  /**
   * Delete the image this one replaces (and its snapshots) once the new one is
   * available. Default true. Until it is shown deleted it stays in the
   * record's retired list (`deleteRetiredImages` deletes it later). False
   * keeps it: retired and marked `kept`, which `deleteRetiredImages` leaves
   * alone unless told `includeKept`.
   */
  deleteReplaced?: boolean;
  imageMakers?: ImageMakers;
}

export type BuildResult =
  | {
    status: "built";
    record: ImageRecord;
    /** The builder: how long it lived and what it cost. */
    seconds: number;
    cost: number;
    lease: Lease;
    verified: true;
    /** The image this one replaced, and whether it is gone; when not, it stays in the record's retired list. */
    replaced?: { image: string; deleted: boolean; snapshots: string[]; problem?: string };
  }
  | { status: "unsupported"; provider: string; reason: string };

const UNSUPPORTED: Record<string, string> = {
  runpod: "RunPod starts from public Docker images; building one in a registry is a later option. The role installs at start.",
};

function recipeContext(session: RentedSession, log: (line: string) => void): RecipeContext {
  const exec = (command: string, input: ExecInput = {}) => session.exec(session.destination, command, { signal: session.signal, ...input });
  return {
    exec,
    async run(command, input) {
      const r = await exec(command, input);
      if (r.code !== 0) throw new MachineError("recipe-failed", `${command.slice(0, 80)} exited ${r.code}: ${said(r.stderr.split(/\r?\n/).filter(Boolean).pop() ?? "")}`);
      return r.stdout;
    },
    destination: session.destination,
    port: session.address.port,
    lease: session.lease,
    signal: session.signal,
    log,
  };
}

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");

/**
 * Builds the recipe's image on a clean machine started from the base image,
 * records it, and always deletes the builder (also on a failure or Ctrl-C).
 * An image that never became available is deleted before the error is thrown.
 * Only a call to this builds: `ensureImage` never does.
 */
export async function buildImage(options: BuildImageOptions): Promise<BuildResult> {
  const { machines, recipe } = options;
  const machine = rentedMachine(machines, options.machine);
  const spec = machine.provision!;
  const makers = options.imageMakers ?? BUILT_IN_IMAGE_MAKERS;
  const makerOf = makers[spec.provider];
  if (!makerOf) {
    return { status: "unsupported", provider: spec.provider, reason: UNSUPPORTED[spec.provider] ?? `building an image on ${spec.provider} is not supported` };
  }
  if (!asksForRecordedImage(spec.image)) {
    throw new MachineError("image-declared", `${machine.name} names its image in the machines file; set "image": "auto" to start from images this installation builds`);
  }
  const fp = recipeFingerprint(recipe, options.root);
  const maker = makerOf(options.deps ?? {});
  // read (or made) before anything is rented: a build whose images no one could delete is not started
  const installation = options.installation ?? installationId();
  const log = options.deps?.log ?? (() => undefined);
  const now = options.now ?? Date.now;
  let recorded: ImageRecord | undefined;
  let replaced: ImageRecord | undefined;

  // no `images`: the builder starts from the base image, never from the image it replaces
  const done = await withRentedMachine(machines, machine.name, async (session) => {
    const context = recipeContext(session, log);
    log(`image: installing ${recipe.name} on ${machine.name} (${session.lease.id})`);
    await recipe.install(context);
    log(`image: verifying ${recipe.name}`);
    await recipe.verify(context);
    const place = maker.place(spec, session.lease);
    const account = await maker.account?.(spec, place);
    const built = now();
    const name = `av-${recipe.name}-${options.commit ? `${options.commit}-` : ""}${stamp(built)}`;
    log(`image: taking ${name} of ${session.lease.id} (with a reboot)`);
    // never aborted, and held: a Ctrl-C or the time limit waits for its answer (the only place the id is said)
    // and its record before deleting the builder; the aws CLI runs in its own process group, out of the terminal's Ctrl-C
    const { id, made, unrecorded } = await session.hold(async () => {
      const id = await maker.create(spec, {
        instance: session.lease.id,
        place,
        name,
        description: `${recipe.name} installed by @av/machines${options.commit ? ` at commit ${options.commit}` : ""}`,
        tags: {
          [IMAGE_TAGS.recipe]: recipe.name,
          [IMAGE_TAGS.fingerprint]: fp,
          ...(options.commit ? { [IMAGE_TAGS.commit]: options.commit } : {}),
          [IMAGE_TAGS.machine]: machine.name,
          [IMAGE_TAGS.installation]: installation,
        },
      });
      // said at once: should the record below fail, the id is still in the log
      log(`image: made ${id} in ${place}, waiting for it to be available`);
      const made: ImageRecord = {
        provider: spec.provider,
        place,
        recipe: recipe.name,
        image: id,
        fingerprint: fp,
        built: new Date(built).toISOString(),
        ...(account ? { account } : {}),
        ...(options.commit ? { commit: options.commit } : {}),
      };
      // recorded at once, as unfinished: should the process end before it is available, it is still known, to delete
      let unrecorded: unknown = null;
      try {
        retireImage(options.record, made, "unfinished", { now, building: session.lease.file });
      } catch (e) {
        unrecorded = e;
      }
      return { id, made, unrecorded };
    });
    let size: { sizeGb?: number };
    try {
      // an image that could not be recorded is not kept: nothing would ever delete it
      if (unrecorded !== null) throw unrecorded;
      session.signal.throwIfAborted();
      size = await maker.waitAvailable(spec, { id, place }, session.signal);
    } catch (e) {
      // never leave a half-made image billing its snapshots
      const record = (problem?: string, snapshots?: string[]) => {
        try {
          retireImage(options.record, { ...made, ...(snapshots ? { snapshots } : {}) }, "unfinished", { ...(problem ? { problem } : {}), now });
          return true;
        } catch {
          return false;
        }
      };
      try {
        await maker.remove(spec, { id, place, recipe: recipe.name, fingerprint: fp, installation }, (snapshots) => void record(undefined, snapshots));
      } catch (removeError) {
        const kept = record(message(removeError));
        throw new MachineError("image-left", `${message(e)}; and image ${id} in ${place} could not be deleted: ${message(removeError)}; ${kept ? `it stays in ${options.record} under "retired"` : `no record names it (${options.record} cannot be written): delete it in AWS's console`}`);
      }
      try {
        forgetRetiredImage(options.record, made);
      } catch {
        // deleted: an entry that cannot be dropped names an image that is gone
      }
      throw e;
    }
    log(`image: ${id} available in ${place}`);
    recorded = { ...made, ...(size.sizeGb ? { sizeGb: size.sizeGb } : {}) };
    // recorded at once, in one write with the image it replaces moving to "retired":
    // should deleting the builder fail, both images are still known
    replaced = recordImage(options.record, recorded, now);
    return id;
  }, { ...options, owner: options.owner ?? `image:${recipe.name}` });

  const record: ImageRecord = { ...recorded!, cost: round(done.cost) };
  recordImage(options.record, record, now);
  const result: Extract<BuildResult, { status: "built" }> = { status: "built", record, seconds: done.seconds, cost: done.cost, lease: done.lease, verified: true };

  const old = replaced as ImageRecord | undefined;
  if (old && old.image !== record.image) {
    // an account nobody could read is not the same account: never delete on a guess
    const sameAccount = Boolean(old.account && record.account && old.account === record.account);
    const keep = (problem?: string) => {
      result.replaced = { image: old.image, deleted: false, snapshots: [], ...(problem ? { problem } : {}) };
      if (problem) retireImage(options.record, old, "replaced", { problem, now });
    };
    if (options.deleteReplaced === false) {
      // kept on purpose: recorded, so it is still known, and marked, so no clean-up deletes it unasked
      retireImage(options.record, old, "replaced", { kept: true, now });
      result.replaced = { image: old.image, deleted: false, snapshots: [] };
    }
    else if (!sameAccount) {
      keep(!old.account || !record.account
        ? `its account or this one is unknown (${old.account ?? "not recorded"} / ${record.account ?? "not read"}): not deleted`
        : `it belongs to account ${old.account}, not ${record.account}`);
      log(`image: kept the replaced ${old.image}: ${result.replaced!.problem}`);
    } else {
      try {
        const removed = await maker.remove(
          spec,
          { id: old.image, place: old.place, recipe: old.recipe, fingerprint: old.fingerprint, installation, ...(old.snapshots ? { snapshots: old.snapshots } : {}) },
          (snapshots) => retireImage(options.record, { ...old, snapshots }, "replaced", { now }),
        );
        forgetRetiredImage(options.record, old);
        result.replaced = { image: old.image, deleted: true, snapshots: removed.snapshots };
        log(`image: deleted the replaced ${old.image}${removed.snapshots.length ? ` and ${removed.snapshots.join(", ")}` : ""}`);
      } catch (e) {
        keep(message(e));
      }
    }
  }
  return result;
}

export interface DeleteRetiredOptions {
  machines: Machines;
  /** The rented machine whose provider (and its account settings: an AWS profile) the images are deleted through. */
  machine: string;
  record: string;
  deps?: ProvisionerDeps;
  imageMakers?: ImageMakers;
  now?: () => number;
  /** Delete also the images a build was told to keep (`deleteReplaced: false`); default false. */
  includeKept?: boolean;
  /** This computer's installation id: only images tagged with it are deleted; default `installationId()`. */
  installation?: string;
}

/**
 * Deletes the retired images of the machine's provider (replaced or
 * unfinished, see `readRetiredImages`): each only when the provider shows it
 * ours, and each taken off the list only once it is deleted. One that cannot
 * be deleted stays, with why.
 */
export async function deleteRetiredImages(options: DeleteRetiredOptions): Promise<{ deleted: { image: string; place: string; snapshots: string[] }[]; kept: RetiredImage[] }> {
  const machine = rentedMachine(options.machines, options.machine);
  const spec = machine.provision!;
  const makerOf = (options.imageMakers ?? BUILT_IN_IMAGE_MAKERS)[spec.provider];
  const deleted: { image: string; place: string; snapshots: string[] }[] = [];
  const kept: RetiredImage[] = [];
  const retired = readRetiredImages(options.record).filter((r) => r.provider === spec.provider);
  if (!makerOf) return { deleted, kept: retired };
  const maker = makerOf(options.deps ?? {});
  const installation = options.installation ?? installationId();
  for (const r of retired) {
    if (r.kept && !options.includeKept) {
      kept.push(r);
      continue;
    }
    // another process's build, waiting for this image: deleting it would fail that build
    if (r.why === "unfinished" && r.building && existsSync(r.building)) {
      kept.push({ ...r, problem: `its build may still be running: its builder's lease ${r.building} exists (it goes once that builder is stopped)` });
      continue;
    }
    try {
      const removed = await maker.remove(
        spec,
        { id: r.image, place: r.place, recipe: r.recipe, fingerprint: r.fingerprint, installation, ...(r.snapshots ? { snapshots: r.snapshots } : {}) },
        (snapshots) => retireImage(options.record, { ...r, snapshots }, r.why, options.now ? { now: options.now } : {}),
      );
      forgetRetiredImage(options.record, r);
      deleted.push({ image: r.image, place: r.place, snapshots: removed.snapshots });
    } catch (e) {
      kept.push(retireImage(options.record, r, r.why, { problem: message(e), ...(options.now ? { now: options.now } : {}) }));
    }
  }
  return { deleted, kept };
}

// ---------------------------------------------------------------- ensure

export interface EnsureImageOptions {
  machines: Machines;
  machine: string;
  recipe: ImageRecipe;
  record: string;
  root?: string;
  /**
   * What the estimate is made from. Dollars per GB-month of a snapshot (the
   * caller reads the provider's price); builder $/h, default the block's
   * maxPerHour (the most it may cost). Seconds and size default to the
   * recipe's estimate, else 900 s and 30 GB.
   */
  estimate: { pricePerGbMonth: number; pricePerHour?: number; buildSeconds?: number; installSeconds?: number; imageGb?: number };
  imageMakers?: ImageMakers;
}

export type EnsureResult =
  | {
    action: "use"; source: "recorded"; record: ImageRecord; fingerprint: string; place: string;
    /** Images of this provider, place and recipe retired and not yet deleted (they still bill): `deleteRetiredImages`. */
    retired?: RetiredImage[];
  }
  | { action: "use"; source: "declared"; image: string | Record<string, string> }
  | {
    action: "build" | "install-at-start";
    /** missing: no record for the place; stale: the record's fingerprint is not this recipe's. */
    reason: "missing" | "stale";
    fingerprint: string;
    place: string;
    /** The stale record, which a build replaces. */
    current?: ImageRecord;
    /**
     * build: the builder's time and cost, and what the image costs each month.
     * install-at-start: the minutes each start loses, nothing to pay.
     */
    estimate: { seconds: number; cost: { build: number; monthly: number } };
    /** The other way, with its estimate. */
    alternative?: { action: "install-at-start"; seconds: number };
    /** Why it cannot be built, when it cannot. */
    unsupported?: string;
    /** Images of this provider, place and recipe retired and not yet deleted (they still bill): `deleteRetiredImages`. */
    retired?: RetiredImage[];
  };

/**
 * Whether the installation's image for the machine and recipe still matches
 * (its first place, the one a start tries first). It builds nothing: a
 * missing or stale image comes back as what to do and what it would cost, for
 * the tool to ask the operator, and then call `buildImage`.
 */
export function ensureImage(options: EnsureImageOptions): EnsureResult {
  const machine = rentedMachine(options.machines, options.machine);
  const spec = machine.provision!;
  if (!asksForRecordedImage(spec.image)) return { action: "use", source: "declared", image: spec.image as string | Record<string, string> };
  const fp = recipeFingerprint(options.recipe, options.root);
  const place = imagePlaces(spec)[0];
  if (!place) throw new MachineError("bad-machines-file", `${machine.name} names no place to start in`);
  const file = readImagesFile(options.record);
  const key = { provider: spec.provider, place, recipe: options.recipe.name };
  const current = findImage(file.images, key);
  const left = (file.retired ?? []).filter((r) => r.provider === key.provider && r.place === key.place && r.recipe === key.recipe);
  const retired = left.length > 0 ? { retired: left } : {};
  if (current && current.fingerprint === fp) return { action: "use", source: "recorded", record: current, fingerprint: fp, place, ...retired };
  const e = options.estimate;
  const reason = current ? "stale" as const : "missing" as const;
  const installSeconds = e.installSeconds ?? options.recipe.estimate?.installSeconds ?? 240;
  const buildable = Boolean((options.imageMakers ?? BUILT_IN_IMAGE_MAKERS)[spec.provider]);
  if (!buildable) {
    return {
      action: "install-at-start", reason, fingerprint: fp, place, ...(current ? { current } : {}),
      estimate: { seconds: installSeconds, cost: { build: 0, monthly: 0 } },
      unsupported: UNSUPPORTED[spec.provider] ?? `building an image on ${spec.provider} is not supported`,
      ...retired,
    };
  }
  const seconds = e.buildSeconds ?? options.recipe.estimate?.buildSeconds ?? 900;
  const gb = e.imageGb ?? options.recipe.estimate?.imageGb ?? current?.sizeGb ?? 30;
  const perHour = e.pricePerHour ?? spec.maxPerHour;
  return {
    action: "build", reason, fingerprint: fp, place, ...(current ? { current } : {}),
    estimate: { seconds, cost: { build: round((seconds * perHour) / 3600), monthly: round(gb * e.pricePerGbMonth) } },
    alternative: { action: "install-at-start", seconds: installSeconds },
    ...retired,
  };
}

const round = (dollars: number) => Math.round(dollars * 10000) / 10000;

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
