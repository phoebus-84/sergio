// AWS EC2 instances, through the aws CLI and its own credentials (its
// profile, or the environment it reads), as library/.cloud's prototype
// measured them: spot or on-demand, the types in order, the zones in order or
// from the cheapest spot price up, the next zone when one has no capacity,
// every instance and its disk tagged with the machine it is for, and
// terminate-then-wait-until-terminated to stop.
//
// An instance launches with instance-initiated-shutdown-behavior=terminate:
// powered off from inside, it is deleted. It also gets its own timer
// (`shutdown -h`, a margin after its time limit, the default one when the
// caller names none), so it ends even if the process that should delete it
// died. SSH needs a security group that lets
// port 22 in (checked before anything is launched) and a key: the EC2 key
// pair `keyName`, or the caller's public key, given through cloud-init.

import { randomUUID } from "node:crypto";
import { holdStart } from "@av/start-environment";
import { asMachineError, leftRunning, MachineError } from "../errors.js";
import { argument, either, isObject, matching, oneOf, positive, positiveInteger, text, texts, type Check } from "../fields.js";
import { asksForRecordedImage, type ChosenImage } from "../images.js";
import {
  BACKSTOP_MARGIN_SECONDS, DEFAULT_MAX_SECONDS, instanceName, MACHINE_TAG, NOT_FOUND_GRACE_MS, realSleep, REQUEST_TIMEOUT_MS, runCommand, said, saysMore,
  closeIt, type CommandResult, type CommandRunner, type Created, type PriceQuote, type ProviderDefinition, type Provision, type Provisioner, type ProvisionerDeps, type RentedInstance, type Started, type StartOptions,
  type StopTarget,
} from "../provision.js";

export interface AwsProvision extends Provision {
  provider: "aws";
  /** One instance type, or `types` in order of preference. */
  type?: string;
  types?: string[];
  /** Default on-demand. */
  market?: "spot" | "on-demand";
  /** "auto": every zone of the region, cheapest spot price first; or zones in order. Absent: AWS picks. */
  zones?: "auto" | string[];
  /**
   * The machine image: an AMI id, or one per region; or "auto"/absent: this
   * installation's prepared image for the region, else `baseImage`.
   */
  image?: string | Record<string, string>;
  /** The image to start from when none is prepared (the role installs at start). Default: the latest Ubuntu 24.04 LTS for the type's architecture. */
  baseImage?: string | Record<string, string>;
  /** The root disk, deleted with the instance. Absent: the image's own size. */
  diskGb?: number;
  /** One region, or `regions` in order. */
  region?: string;
  regions?: string[];
  /** The SSH user the image lets in (ubuntu, ec2-user, …). */
  user: string;
  /** The EC2 key pair whose private key this machine's ssh holds. Absent: the caller's public key is let in through cloud-init. */
  keyName?: string;
  /** Required: at least one of them must let SSH (tcp 22) in; the default group does not. */
  securityGroups: string[];
  /**
   * The on-demand price in $/h, as the operator read it (required on-demand:
   * it is not looked up). One number for one type; with several types, one
   * price per type ({ "c8a.12xlarge": 0.9, "c8a.24xlarge": 1.8 }).
   */
  pricePerHour?: number | Record<string, number>;
  /** The aws CLI profile. */
  profile?: string;
}

const TYPE = /^[a-z][a-z0-9-]*\.[a-z0-9]+$/;
const AMI = /^ami-[0-9a-f]{8,}$/;
const REGION = /^[a-z]{2}(-[a-z]+)+-\d+$/;
const INSTANCE = /^i-[0-9a-z]+$/;
const ZONE = /^[a-z]{2}(-[a-z]+)+-\d+[a-z]$/;
const STATES_ALIVE = "pending,running,stopping,stopped,shutting-down";
const NOT_FOUND = /InvalidInstanceID\.NotFound/;
/**
 * EC2 is eventually consistent: right after RunInstances, TerminateInstances
 * and DescribeInstances may answer NotFound for an instance that exists. A
 * NotFound is believed only for an instance older than this, or after
 * answering NotFound for this long.
 */
const NOT_FOUND_POLL_MS = 10_000;
/** Times a run-instances whose answer was lost is asked (with its client token). */
const LAUNCH_TRIES = 3;

/**
 * The CLI's exits that are an answer: 254, the service refused; 252 (2 for
 * version 1), the command itself is wrong; 253, it is not configured. Any other
 * says nothing of what was made (255: a connection lost, among others).
 */
const REFUSED_EXITS = new Set([2, 252, 253, 254]);

/** Errors after which another zone, type or region may still work. */
const NO_ROOM = /InsufficientInstanceCapacity|InsufficientCapacity|MaxSpotInstanceCountExceeded|SpotMaxPriceTooLow|InstanceLimitExceeded|VcpuLimitExceeded|Unsupported|capacity-not-available/;
const NO_CREDENTIALS = /UnauthorizedOperation|AuthFailure|Unable to locate credentials|ExpiredToken|InvalidClientTokenId|SignatureDoesNotMatch|NoCredentialProviders|could not be found.*profile|config profile .* could not be found/i;

const typesOf = (s: AwsProvision) => s.types ?? (s.type ? [s.type] : []);
/** The declared on-demand price of `type`. */
const priceOf = (s: AwsProvision, type: string): number | undefined => (typeof s.pricePerHour === "number" ? s.pricePerHour : s.pricePerHour?.[type]);
const regionsOf = (s: AwsProvision) => s.regions ?? (s.region ? [s.region] : []);
const inRegion = (image: string | Record<string, string> | undefined, region: string) => (typeof image === "string" ? image : image?.[region]);

/** The base image when the block names none: Canonical's latest Ubuntu 24.04 LTS server, by architecture. */
export const AWS_BASE_IMAGE = { owner: "099720109477", name: (arch: "amd64" | "arm64") => `ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-${arch}-server-*` };
/** Graviton types (c7g, m8g, t4g, c7gn…) are arm64; the others x86_64. */
const archOf = (type: string): "amd64" | "arm64" => (/^[a-z]+\d+g[a-z]*\./.test(type) ? "arm64" : "amd64");

function parse<T>(stdout: string): T {
  const clean = stdout.replace(/\r/g, "").trim();
  return (clean ? JSON.parse(clean) : {}) as T;
}

interface DescribedInstance {
  InstanceId: string;
  InstanceType?: string;
  State?: { Name?: unknown };
  Tags?: { Key?: string; Value?: string }[];
}

/**
 * The instances a describe-instances answered with, or why its answer does not
 * say which there are: only the list EC2 documents does, whole (the CLI follows
 * its pages, and names a next one where it was told not to). Anything else is
 * never "none".
 */
function instancesIn(stdout: string): DescribedInstance[] | string {
  let answer: unknown;
  try {
    answer = JSON.parse(stdout);
  } catch {
    return stdout.trim() ? "its answer is not JSON" : "its answer is empty";
  }
  if (!isObject(answer) || !Array.isArray(answer.Reservations)) return "its answer is not a list of instances";
  if (saysMore(answer)) return "its answer has an error or a message beside its list";
  if (answer.NextToken) return "its list goes on, and the rest was not read";
  const found: unknown[] = [];
  for (const reservation of answer.Reservations as unknown[]) {
    if (!isObject(reservation) || !Array.isArray(reservation.Instances)) return "its list has a reservation without its instances";
    found.push(...reservation.Instances);
  }
  return found.every((i): i is DescribedInstance => isObject(i) && typeof i.InstanceId === "string" && i.InstanceId !== "") ? found : "its list has an instance without an id";
}

/**
 * The cloud-init user data: the caller's key let in for the image's default
 * user and for the block's `user` (created when the image does not have it:
 * top-level keys reach only the default user, and SSH would wait in vain),
 * and a timer that powers the instance off (so terminates it) a margin after
 * `maxSeconds` (default DEFAULT_MAX_SECONDS): every instance has one.
 */
export function awsUserData(publicKey: string | undefined, maxSeconds: number = DEFAULT_MAX_SECONDS, user?: string): string {
  const lines: string[] = [];
  if (publicKey) lines.push("ssh_authorized_keys:", `  - ${JSON.stringify(publicKey)}`);
  if (publicKey && user) {
    lines.push(
      "users:",
      "  - default",
      `  - name: ${JSON.stringify(user)}`,
      `    ssh_authorized_keys: [${JSON.stringify(publicKey)}]`,
      '    sudo: "ALL=(ALL) NOPASSWD:ALL"',
      "    shell: /bin/bash",
    );
  }
  lines.push("runcmd:", `  - [shutdown, -h, "+${Math.ceil((maxSeconds + BACKSTOP_MARGIN_SECONDS) / 60)}"]`);
  return ["#cloud-config", ...lines, ""].join("\n");
}

interface Permission {
  IpProtocol?: string;
  FromPort?: number;
  ToPort?: number;
  IpRanges?: unknown[];
  Ipv6Ranges?: unknown[];
  PrefixListIds?: unknown[];
}

/** Whether a security group's inbound rule lets SSH (tcp 22) in from some address. */
const letsSshIn = (p: Permission) =>
  (p.IpProtocol === "-1" || ((p.IpProtocol === "tcp" || p.IpProtocol === "6") && (p.FromPort ?? 0) <= 22 && (p.ToPort ?? 65535) >= 22))
  && ((p.IpRanges?.length ?? 0) + (p.Ipv6Ranges?.length ?? 0) + (p.PrefixListIds?.length ?? 0)) > 0;

const matches = (pattern: RegExp) => (value: string) => pattern.test(value);
const isName = (value: string) => argument(value) === null;
const [isInstance, isImage, isSnapshot, isGroup] = [INSTANCE, /^ami-[0-9a-z]+$/, /^snap-[0-9a-z]+$/, /^sg-[0-9a-z]+$/].map(matches) as [typeof isName, typeof isName, typeof isName, typeof isName];
/** The CLI's options this package uses, each with the shape of its values. */
const OPTIONS: Record<string, (value: string) => boolean> = {
  "--instance-id": isInstance, "--instance-ids": isInstance, "--image-id": isImage, "--image-ids": isImage, "--snapshot-id": isSnapshot,
  "--group-ids": isGroup, "--security-group-ids": isGroup,
  ...Object.fromEntries([
    "--block-device-mappings", "--client-token", "--count", "--description", "--filters", "--instance-initiated-shutdown-behavior", "--instance-market-options",
    "--instance-type", "--instance-types", "--key-name", "--name", "--owners", "--placement", "--product-descriptions", "--reboot", "--start-time", "--tag-specifications",
  ].map((option) => [option, isName])),
  // cloud-init's text, made here: of several lines, which a name never is
  "--user-data": matches(/^#cloud-config\n/),
};
/** Those that take no value. */
const FLAGS = new Set(["--reboot"]);

/** One call of the CLI: its words, and each option with its values. */
export type AwsCall = readonly (string | readonly [option: string, ...values: string[]])[];
/** The CLI's own exits for arguments it did not take, its version 2's and version 1's: nothing was asked of AWS. */
const BAD_USAGE = new Set([252, 2]);

/**
 * The aws CLI's arguments for one call in `region`. The CLI says where its
 * credentials go: what a file gives (an id, a name, a region) is a value here,
 * of the shape of the option it is given to, and one that is not is refused
 * before the CLI is run.
 */
export function awsArguments(call: AwsCall, region: string, profile?: string): string[] {
  const refuse = (what: string) => new MachineError("refused-argument", `${what}: the aws CLI was not run. It is from the machines file, a lease or the record of images: correct it there`);
  if (!REGION.test(region)) throw refuse(`${said(region, 80) || "nothing"} is not an AWS region`);
  const args: string[] = [];
  for (const part of call) {
    if (typeof part === "string") {
      args.push(part);
      continue;
    }
    const [option, ...values] = part;
    const fits = Object.hasOwn(OPTIONS, option) ? OPTIONS[option]! : undefined;
    if (!fits) throw new MachineError("refused-argument", `${option} is not an option this package gives the aws CLI`);
    if (values.length === 0 && !FLAGS.has(option)) throw refuse(`${option} is given no value`);
    for (const value of values) if (!fits(value)) throw refuse(`${said(value, 80) || "nothing"} is not a value of ${option}`);
    args.push(option, ...values);
  }
  if (profile !== undefined && !isName(profile)) throw refuse(`${said(profile, 80)} is not the name of a profile`);
  return [...args, "--region", region, "--output", "json", ...(profile ? ["--profile", profile] : [])];
}

/** Runs the CLI for one call, in the person's own environment alone. One it does not understand asked AWS nothing. */
export async function awsRun(run: CommandRunner, call: AwsCall, region: string, profile: string | undefined, options: { signal?: AbortSignal; timeoutMs?: number }): Promise<CommandResult> {
  const args = awsArguments(call, region, profile);
  try {
    holdStart();
  } catch (e) {
    throw asMachineError(e);
  }
  const result = await run("aws", args, options);
  if (BAD_USAGE.has(result.code) && !result.timedOut) throw new MachineError("refused-argument", `the aws CLI did not take its arguments, and asked AWS nothing: ${said(result.stderr)}`);
  return result;
}

export function awsProvisioner(deps: ProvisionerDeps = {}): Provisioner {
  const run: CommandRunner = deps.run ?? runCommand;
  const log = deps.log ?? (() => undefined);
  const sleep = deps.sleep ?? realSleep;
  const clock = deps.now ?? Date.now;
  const launchTimeout = deps.requestTimeoutMs ?? 2 * REQUEST_TIMEOUT_MS;

  const aws = async (spec: AwsProvision, region: string, args: AwsCall, signal?: AbortSignal, timeoutMs?: number) => {
    const result = await awsRun(run, args, region, spec.profile, { ...(signal ? { signal } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
    if (result.code !== 0 && NO_CREDENTIALS.test(result.stderr)) {
      throw new MachineError("no-credentials", `the aws CLI has no usable credentials for ${region}: ${said(result.stderr)}`);
    }
    return result;
  };
  /** The account the block's profile (or the CLI's default credentials) is in; undefined when it cannot be read. */
  const callerAccount = async (spec: AwsProvision, region: string): Promise<string | undefined> => {
    const result = await aws(spec, region, ["sts", "get-caller-identity"]).catch(() => null);
    if (!result || result.code !== 0) return undefined;
    try {
      const { Account } = parse<{ Account?: unknown }>(result.stdout);
      return typeof Account === "string" && Account ? Account : undefined;
    } catch {
      return undefined;
    }
  };
  const must = async <T>(spec: AwsProvision, region: string, args: AwsCall, signal?: AbortSignal): Promise<T> => {
    const result = await aws(spec, region, args, signal);
    if (result.code !== 0) throw new MachineError("provider-failed", `aws ${args.slice(0, 2).join(" ")} failed in ${region}: ${said(result.stderr)}`);
    return parse<T>(result.stdout);
  };

  /** The latest spot price of `type` in each zone of `region`. */
  const spotPrices = async (spec: AwsProvision, region: string, type: string): Promise<Map<string, number>> => {
    const history = await must<{ SpotPriceHistory?: { AvailabilityZone?: string; SpotPrice?: string; Timestamp?: string }[] }>(spec, region, [
      "ec2", "describe-spot-price-history", ["--instance-types", type], ["--product-descriptions", "Linux/UNIX"], ["--start-time", new Date().toISOString()],
    ]);
    const latest = new Map<string, { price: number; at: string }>();
    for (const h of history.SpotPriceHistory ?? []) {
      if (!h.AvailabilityZone || h.SpotPrice === undefined) continue;
      const seen = latest.get(h.AvailabilityZone);
      if (!seen || (h.Timestamp ?? "") > seen.at) latest.set(h.AvailabilityZone, { price: Number(h.SpotPrice), at: h.Timestamp ?? "" });
    }
    return new Map([...latest].map(([z, v]) => [z, v.price]));
  };

  const ubuntu = new Map<string, string>();
  const imageFor = async (spec: AwsProvision, region: string, type: string, recorded: StartOptions["imageFor"]): Promise<ChosenImage> => {
    if (!asksForRecordedImage(spec.image)) return { id: inRegion(spec.image, region)!, source: "declared" };
    const mine = recorded?.(region);
    if (mine) return { id: mine.id, source: "recorded", ...(mine.fingerprint ? { fingerprint: mine.fingerprint } : {}) };
    const base = inRegion(spec.baseImage, region);
    if (base) return { id: base, source: "base" };
    const key = `${region}/${archOf(type)}`;
    if (!ubuntu.has(key)) {
      const found = await must<{ Images?: { ImageId?: string; CreationDate?: string }[] }>(spec, region, [
        "ec2", "describe-images", ["--owners", AWS_BASE_IMAGE.owner],
        ["--filters", `Name=name,Values=${AWS_BASE_IMAGE.name(archOf(type))}`, "Name=state,Values=available"],
      ]);
      const latest = (found.Images ?? []).filter((i) => i.ImageId).sort((a, b) => (a.CreationDate ?? "").localeCompare(b.CreationDate ?? "")).pop();
      if (!latest) throw new MachineError("provider-failed", `no Ubuntu 24.04 image for ${archOf(type)} in ${region}: name baseImage`);
      ubuntu.set(key, latest.ImageId!);
    }
    return { id: ubuntu.get(key)!, source: "base" };
  };

  const rootDevice = new Map<string, string>();
  const rootDeviceOf = async (spec: AwsProvision, region: string, ami: string) => {
    const key = `${region}/${ami}`;
    if (!rootDevice.has(key)) {
      const images = await must<{ Images?: { RootDeviceName?: string }[] }>(spec, region, ["ec2", "describe-images", ["--image-ids", ami]]);
      const name = images.Images?.[0]?.RootDeviceName;
      if (!name) throw new MachineError("provider-failed", `${ami} is not an image AWS knows in ${region}`);
      rootDevice.set(key, name);
    }
    return rootDevice.get(key)!;
  };

  /**
   * Its state, or "not-found" when EC2 does not know the id (gone long ago, or
   * launched a moment ago), which it says by its error. A list without that
   * instance, or no list, is no answer about it: that throws.
   */
  const state = async (spec: AwsProvision, region: string, id: string): Promise<string> => {
    const result = await aws(spec, region, ["ec2", "describe-instances", ["--instance-ids", id]]);
    if (result.code !== 0) {
      if (NOT_FOUND.test(result.stderr) && !result.timedOut) return "not-found";
      throw new MachineError("provider-failed", `aws ec2 describe-instances failed in ${region}: ${said(result.stderr)}`);
    }
    const found = instancesIn(result.stdout);
    const notSaid = (why: string) => new MachineError("stop-unverified", `AWS did not say whether instance ${id} exists in ${region} (${why}): check it in the EC2 console`);
    if (typeof found === "string") throw notSaid(found);
    const instance = found.find((i) => i.InstanceId === id);
    if (!instance) throw notSaid("its answer is not about that instance");
    // listed, it is there, also where its state is not said
    const name = instance.State?.Name;
    return typeof name === "string" && name ? name : "in a state it does not say";
  };

  const sshChecked = new Set<string>();
  /** Refuses, before anything is launched, security groups none of which lets SSH in. */
  const checkSsh = async (spec: AwsProvision, region: string) => {
    const key = `${region}/${spec.securityGroups.join(",")}`;
    if (sshChecked.has(key)) return;
    const groups = await must<{ SecurityGroups?: { GroupId?: string; IpPermissions?: Permission[] }[] }>(spec, region, [
      "ec2", "describe-security-groups", ["--group-ids", ...spec.securityGroups],
    ]);
    if (!(groups.SecurityGroups ?? []).some((g) => (g.IpPermissions ?? []).some(letsSshIn))) {
      throw new MachineError("provider-failed", `none of the security groups ${spec.securityGroups.join(", ")} lets SSH (tcp 22) in, in ${region}: add an inbound rule, or the machine could never be reached`);
    }
    sshChecked.add(key);
  };

  /** Where a leased instance is asked after, with whose credentials, and when a NotFound about it is believed. */
  const reach = (instance: StopTarget, block: Provision): { region: string; spec: AwsProvision; gone: () => Promise<boolean>; seen: () => void } => {
    let isSeen = false;
    const region = instance.region ?? regionsOf(block as AwsProvision)[0]!;
    const wrong = !INSTANCE.test(instance.id) ? `${said(instance.id, 80)}, which is not an instance's id` : !REGION.test(region) ? `${said(region, 80)}, which is not a region` : null;
    if (wrong) {
      throw new MachineError("refused-argument", `${instance.file ?? "the lease"} names ${wrong}: the aws CLI was not run, and the machine may still be running. ` +
        `Look for it in the EC2 console (it has the ${MACHINE_TAG} tag) and terminate it there, then ${closeIt(instance)}`);
    }
    // a lease that recorded its account is stopped with its own profile (none when it had none), not the file's of today
    const { profile: _today, ...rest } = block as AwsProvision;
    const spec: AwsProvision = instance.account === undefined ? (block as AwsProvision) : { ...rest, ...(instance.credential ? { profile: instance.credential } : {}) };
    /** A NotFound is believed only from the account the lease recorded: another account's says nothing about this instance. */
    let checked: Promise<void> | null = null;
    const sameAccount = () => (checked ??= (async () => {
      if (instance.account === undefined) return;
      const now = await callerAccount(spec, region);
      if (now === instance.account) return;
      throw new MachineError(
        now === undefined ? "stop-unverified" : "wrong-account",
        `AWS instance ${instance.id} was created in account ${instance.account}${instance.credential ? ` (profile ${instance.credential})` : ""}; ` +
          `the credentials now ${now === undefined ? "cannot say their account (aws sts get-caller-identity failed)" : `are account ${now}`}, whose "not found" says nothing about it: ` +
          `point ${instance.credential ? `profile ${instance.credential}` : "the aws CLI"} at account ${instance.account} again, and stop it again`,
      );
    })());
    const started = instance.started ? Date.parse(instance.started) : NaN;
    let unseen = 0;
    /** After one more NotFound: whether to believe it gone (else it has waited a poll and asks again). */
    const gone = async () => {
      await sameAccount();
      unseen++;
      const young = !(clock() - started >= NOT_FOUND_GRACE_MS); // unknown age counts as young
      if (!young || unseen * NOT_FOUND_POLL_MS >= NOT_FOUND_GRACE_MS) {
        // a lease that names no account, or no region: only where this one took its terminate is it known to be there that it was made
        const unnamed = [...(instance.account === undefined ? ["account"] : []), ...(instance.region === undefined ? ["region"] : [])].join(" and the ");
        if (unnamed && !isSeen) {
          throw new MachineError("stop-unverified", `the lease of AWS instance ${instance.id} does not say the ${unnamed} it was made in, and the one asked now does not have it, which says nothing about whether it still runs: ` +
            `look for it in the EC2 console, then ${closeIt(instance)}`);
        }
        return true;
      }
      log(`aws: ${instance.id} not found yet in ${region} (just launched?); asking again`);
      await sleep(NOT_FOUND_POLL_MS);
      return false;
    };
    return { region, spec, gone, seen: () => void (isSeen = true) };
  };

  const exists = async (instance: StopTarget, block: Provision): Promise<boolean> => {
    const { region, spec, gone } = reach(instance, block);
    for (;;) {
      const now = await state(spec, region, instance.id);
      if (now === "terminated") return false;
      if (now !== "not-found") return true;
      if (await gone()) return false;
    }
  };

  const stop = async (instance: StopTarget, block: Provision): Promise<void> => {
    const { region, spec, gone, seen } = reach(instance, block);
    for (;;) {
      const ended = await aws(spec, region, ["ec2", "terminate-instances", ["--instance-ids", instance.id]]);
      if (ended.code === 0) {
        seen();
        break;
      }
      if (!NOT_FOUND.test(ended.stderr)) throw new MachineError("provider-failed", `AWS did not terminate ${instance.id} in ${region}: ${said(ended.stderr)}`);
      if (await gone()) {
        // EC2 documents that a NotFound to a terminate does not confirm it: only what describe-instances says does
        const now = await state(spec, region, instance.id);
        if (now === "terminated" || now === "not-found") return;
        throw new MachineError("stop-unverified", `AWS answered that it has no instance ${instance.id} in ${region} to terminate, and lists it as ${now}: check it in the EC2 console`);
      }
    }
    // the CLI's waiter polls every 15 s for up to 10 minutes; its exit says only whether it saw the state
    await aws(spec, region, ["ec2", "wait", "instance-terminated", ["--instance-ids", instance.id]]);
    for (;;) {
      const now = await state(spec, region, instance.id);
      if (now === "terminated") return;
      if (now !== "not-found") throw new MachineError("stop-unverified", `AWS instance ${instance.id} in ${region} is ${now}, not terminated: check it in the EC2 console`);
      if (await gone()) return;
    }
  };

  const provisioner = {
    provider: "aws",
    /** `asked` says whether a machine may have been made, though this throws and no lease names it. */
    async start(block: Provision, options: StartOptions, asked: { mayHaveMade: boolean }): Promise<Started> {
      const spec = block as AwsProvision;
      const market = spec.market ?? "on-demand";
      if (!spec.keyName && !options.publicKey) {
        throw new MachineError("provider-failed", "an AWS machine needs keyName or the SSH public key to let in (none was given): it could never be reached");
      }
      if (!spec.securityGroups?.length) throw new MachineError("provider-failed", "an AWS machine needs securityGroups, one of which lets SSH (tcp 22) in");
      const userData = awsUserData(options.publicKey, options.maxSeconds, spec.user);
      const skipped: Started["skipped"] = [];
      let priceOnly = true;
      // the account it is made in, read once before the first launch: the lease records it, a stop checks it
      let account: string | undefined | null = null;
      const tags = JSON.stringify(["instance", "volume"].map((ResourceType) => ({
        ResourceType,
        Tags: [{ Key: "Name", Value: instanceName(options.machine) }, { Key: MACHINE_TAG, Value: options.machine }],
      })));
      for (const region of regionsOf(spec)) {
        await checkSsh(spec, region);
        for (const type of typesOf(spec)) {
          options.signal?.throwIfAborted();
          const image = await imageFor(spec, region, type, options.imageFor);
          const ami = image.id;
          // the zones to try, each with the price it would cost there (undefined: AWS picks, or not known yet)
          let zones: { zone: string | null; price: number | undefined }[];
          const listed = Array.isArray(spec.zones) ? spec.zones.filter((z) => z.startsWith(region)) : null;
          if (market === "spot") {
            const prices = await spotPrices(spec, region, type);
            if (spec.zones === "auto") {
              zones = [...prices].sort((a, b) => a[1] - b[1]).map(([zone, price]) => ({ zone, price }));
              if (zones.length === 0) {
                priceOnly = false;
                skipped.push({ what: `${type} in ${region}`, reason: "no spot price: not offered there" });
              }
            } else if (listed) zones = listed.map((zone) => ({ zone, price: prices.get(zone) }));
            else zones = [{ zone: null, price: prices.size > 0 ? Math.min(...prices.values()) : undefined }];
          } else {
            const price = priceOf(spec, type);
            if (price === undefined) {
              priceOnly = false;
              skipped.push({ what: `${type} in ${region}`, reason: "no on-demand price declared for it" });
              continue;
            }
            zones = (listed ?? [null]).map((zone) => ({ zone, price }));
          }
          for (const { zone, price } of zones) {
            const where = `${type} in ${zone ?? region}`;
            if (price !== undefined && price > spec.maxPerHour) {
              skipped.push({ what: where, reason: `costs ${price} $/h, over maxPerHour ${spec.maxPerHour}` });
              continue;
            }
            // idempotent: asked again with the same token, EC2 answers with the instance it already made
            const token = randomUUID();
            const args: AwsCall = [
              "ec2", "run-instances", ["--image-id", ami], ["--instance-type", type], ["--count", "1"], ["--client-token", token],
              ...(spec.keyName ? [["--key-name", spec.keyName] as const] : []),
              ["--security-group-ids", ...spec.securityGroups],
              // powered off from inside (its own timer, or a shutdown), it is deleted, never kept stopped
              ["--instance-initiated-shutdown-behavior", "terminate"],
              ["--user-data", userData],
              ...(zone ? [["--placement", `AvailabilityZone=${zone}`] as const] : []),
              ...(market === "spot"
                ? [["--instance-market-options", JSON.stringify({ MarketType: "spot", SpotOptions: { MaxPrice: String(spec.maxPerHour), SpotInstanceType: "one-time" } })] as const]
                : []),
              ...(spec.diskGb
                ? [["--block-device-mappings", JSON.stringify([{ DeviceName: await rootDeviceOf(spec, region, ami), Ebs: { VolumeSize: spec.diskGb, VolumeType: "gp3", DeleteOnTermination: true } }])] as const]
                : []),
              ["--tag-specifications", tags],
            ];
            if (account === null) account = await callerAccount(spec, region);
            log(`aws: launching ${where} (${market}${price !== undefined ? `, ${price} $/h` : ""})`);
            // never aborted: a launch AWS accepted names its instance only in the answer; an abort is honoured once it is recorded.
            // Its own timeout only: then it is asked again with the same client token, which never launches a second one
            asked.mayHaveMade = true;
            // An answer that never came, which no later one makes up for: a machine may have been made.
            let lost = false;
            // Thrown is a call the CLI could not make.
            const launch = () => aws(spec, region, args, undefined, launchTimeout).catch((e: unknown) => {
              asked.mayHaveMade = lost;
              throw e;
            });
            let launched = await launch();
            for (let again = 1; launched.timedOut && again < LAUNCH_TRIES; again++) {
              log(`aws: run-instances for ${where} did not answer in ${launchTimeout / 1000} s; asking again with its client token`);
              lost = true;
              launched = await launch();
            }
            if (launched.timedOut) {
              throw new MachineError("provider-failed", `aws ec2 run-instances for ${where} did not answer in ${launchTimeout / 1000} s, ${LAUNCH_TRIES} times: ` +
                `an instance it may have made carries the client token ${token} (describe-instances --filters Name=client-token,Values=${token}), and the ${MACHINE_TAG} tag leftovers lists`);
            }
            if (launched.code !== 0) {
              // EC2 answered that it does not, or the CLI never asked it: nothing was made
              lost ||= !REFUSED_EXITS.has(launched.code);
              asked.mayHaveMade = lost;
              const why = NO_ROOM.exec(launched.stderr)?.[0];
              // With an answer lost nothing else is tried: there could be two machines, and one of them on no record.
              if (lost || !why) throw new MachineError("provider-failed", `aws ec2 run-instances failed for ${where}: ${said(launched.stderr)}` +
                (lost ? `; an answer was lost, so an instance may have been made: it carries the client token ${token}, and the ${MACHINE_TAG} tag leftovers lists. Nothing else was tried` : ""));
              priceOnly = false;
              skipped.push({ what: where, reason: why });
              log(`aws: ${where}: ${why}`);
              continue;
            }
            const instance = (() => {
              try {
                return parse<{ Instances?: { InstanceId?: string; Placement?: { AvailabilityZone?: string } }[] }>(launched.stdout).Instances?.[0];
              } catch {
                return undefined; // an answer nobody can read: said below
              }
            })();
            if (!instance?.InstanceId) throw new MachineError("provider-failed", `aws ec2 run-instances did not say the instance it started for ${where}: ` +
              `one it may have made carries the client token ${token} (describe-instances --filters Name=client-token,Values=${token}), and the ${MACHINE_TAG} tag leftovers lists`);
            const id = instance.InstanceId;
            const landed = instance.Placement?.AvailabilityZone ?? zone;
            let cost = price;
            if (market === "spot" && landed && (cost === undefined || landed !== zone)) {
              cost = (await spotPrices(spec, region, type).catch(() => new Map<string, number>())).get(landed) ?? spec.maxPerHour;
            }
            const created: Created = {
              id, type, pricePerHour: cost ?? spec.maxPerHour, region,
              ...(account ? { account } : {}), ...(spec.profile ? { credential: spec.profile } : {}),
            };
            if (!account) {
              log(`aws: the account could not be read (aws sts get-caller-identity), so the lease of ${id} names none: stop it with these same credentials; ` +
                "if it is gone before a stop, what is left is to close its lease by hand");
            }
            let leased = false;
            try {
              await options.onCreated?.(created);
              leased = options.onCreated !== undefined;
              options.signal?.throwIfAborted();
              await must(spec, region, ["ec2", "wait", "instance-running", ["--instance-ids", id]], options.signal);
              const described = await must<{ Reservations?: { Instances?: { PublicIpAddress?: string }[] }[] }>(spec, region, ["ec2", "describe-instances", ["--instance-ids", id]], options.signal);
              const host = described.Reservations?.[0]?.Instances?.[0]?.PublicIpAddress;
              if (!host) throw new MachineError("provider-failed", `AWS instance ${id} has no public address (the subnet gives none?); it was terminated`);
              log(`aws: ${id} up in ${landed ?? region} at ${created.pricePerHour} $/h`);
              return { ...created, address: { host, port: 22, user: spec.user }, image, skipped };
            } catch (e) {
              try {
                await stop(created, spec);
              } catch (stopError) {
                throw leftRunning(e, `AWS instance ${id} in ${region}`, stopError, `${leased ? "its lease names it" : "no lease names it"}; check it in the EC2 console`);
              }
              throw e;
            }
          }
        }
      }
      const tried = skipped.map((s) => `${s.what}: ${s.reason}`).join("; ");
      if (priceOnly && skipped.length > 0) throw new MachineError("over-price", `everything costs more than maxPerHour ${spec.maxPerHour} now: ${tried}`);
      throw new MachineError("no-capacity", `no type has capacity in the allowed zones now: ${tried || "nothing to try"}`);
    },
    stop,
    exists,
    async account(block: Provision, profile?: string) {
      const { profile: _file, ...rest } = block as AwsProvision;
      const spec: AwsProvision = profile === undefined ? (block as AwsProvision) : { ...rest, profile };
      return callerAccount(spec, regionsOf(spec)[0]!);
    },
    async list(block: Provision, ids: readonly string[] = []): Promise<RentedInstance[]> {
      const spec = block as AwsProvision;
      const found: RentedInstance[] = [];
      for (const region of regionsOf(spec)) {
        const result = await aws(spec, region, ["ec2", "describe-instances", ["--filters", `Name=instance-state-name,Values=${STATES_ALIVE}`]]);
        if (result.code !== 0) throw new MachineError("provider-failed", `aws ec2 describe-instances failed in ${region}: ${said(result.stderr)}`);
        const listed = instancesIn(result.stdout);
        if (typeof listed === "string") throw new MachineError("provider-failed", `AWS did not list the instances in ${region} (${listed})`);
        for (const i of listed) {
          const tag = i.Tags?.find((t) => t.Key === MACHINE_TAG);
          if (!tag && !ids.includes(i.InstanceId)) continue;
          const machine = tag?.Value;
          found.push({ id: i.InstanceId, region, state: typeof i.State?.Name === "string" ? i.State.Name : "unknown", ...(machine ? { machine } : {}), ...(i.InstanceType ? { type: i.InstanceType } : {}) });
        }
      }
      return found;
    },
    async prices(block: Provision): Promise<PriceQuote[]> {
      const spec = block as AwsProvision;
      const quotes: PriceQuote[] = [];
      for (const region of regionsOf(spec)) {
        for (const type of typesOf(spec)) {
          if ((spec.market ?? "on-demand") === "on-demand") {
            const price = priceOf(spec, type);
            if (price !== undefined) quotes.push({ type, region, pricePerHour: price });
          }
          else for (const [zone, pricePerHour] of await spotPrices(spec, region, type)) quotes.push({ type, region: zone, pricePerHour });
        }
      }
      return quotes.sort((a, b) => a.pricePerHour - b.pricePerHour);
    },
  } satisfies Omit<Provisioner, "start"> & Record<string, unknown>;

  return {
    ...provisioner,
    async start(block, options) {
      const asked = { mayHaveMade: false };
      try {
        return await provisioner.start(block, options, asked);
      } catch (e) {
        // The reason it was cut short is not this start's alone to mark.
        if (e instanceof MachineError && e !== options.signal?.reason) e.madeNothing = !asked.mayHaveMade;
        throw e;
      }
    },
  };
}

const image: Check = (v) => {
  if (v === "auto") return null;
  return amis(v);
};
const amis: Check = (v) => {
  if (typeof v === "string") return AMI.test(v) ? null : "is not an AMI id (ami-…)";
  if (!isObject(v) || Object.keys(v).length === 0) return "is not an AMI id, or an object of one AMI id per region";
  for (const [region, ami] of Object.entries(v)) {
    if (!REGION.test(region)) return `has ${region}, which is not a region`;
    if (typeof ami !== "string" || !AMI.test(ami)) return `has ${region}: ${String(ami)}, which is not an AMI id`;
  }
  return null;
};
const prices: Check = (v) => {
  if (positive(v) === null) return null;
  if (!isObject(v) || Object.keys(v).length === 0) return "is not a price in $/h, or an object of one price per instance type";
  for (const [type, price] of Object.entries(v)) {
    if (!TYPE.test(type)) return `has ${type}, which is not an instance type`;
    if (positive(price) !== null) return `has ${type}: ${String(price)}, which is not a positive number`;
  }
  return null;
};
const regionList: Check = (v) => texts(v) ?? ((v as string[]).every((r) => REGION.test(r)) ? null : "names something that is not a region");
const zoneList: Check = (v) => texts(v) ?? ((v as string[]).every((z) => ZONE.test(z)) ? null : "names something that is not a zone");

export const aws: ProviderDefinition = {
  name: "aws",
  credentialGoesTo: { program: "aws" },
  fields: {
    type: matching(TYPE, "an instance type (c8a.24xlarge)"),
    types: (v) => texts(v) ?? ((v as string[]).every((t) => TYPE.test(t)) ? null : "names something that is not an instance type"),
    market: oneOf("spot", "on-demand"),
    zones: either(oneOf("auto"), zoneList, `"auto" or a list of zones`),
    image,
    baseImage: amis,
    diskGb: positiveInteger,
    region: matching(REGION, "a region (eu-north-1)"),
    regions: regionList,
    user: text,
    keyName: argument,
    securityGroups: (v) => texts(v) ?? ((v as string[]).every((g) => /^sg-[0-9a-f]+$/.test(g)) ? null : "names something that is not a security group id (sg-…)"),
    pricePerHour: prices,
    profile: argument,
  },
  required: ["user", "securityGroups"],
  check(block) {
    const problems: string[] = [];
    if ((block.type === undefined) === (block.types === undefined)) problems.push("type, or types, one of them");
    if ((block.region === undefined) === (block.regions === undefined)) problems.push("region, or regions, one of them");
    const regions = (block.regions as string[] | undefined) ?? (block.region ? [block.region as string] : []);
    for (const k of ["image", "baseImage"]) {
      if (isObject(block[k])) for (const r of regions) if (!(block[k] as Record<string, string>)[r]) problems.push(`.${k}: no image for ${r}`);
    }
    if (Array.isArray(block.zones)) for (const z of block.zones as string[]) if (!regions.some((r) => z.startsWith(r))) problems.push(`.zones: ${z} is in none of the regions`);
    if ((block.market ?? "on-demand") === "on-demand") {
      const types = (block.types as string[] | undefined) ?? (block.type ? [block.type as string] : []);
      const price = block.pricePerHour;
      if (price === undefined) problems.push(".pricePerHour: required on-demand (it is not looked up)");
      else if (typeof price === "number") {
        if (types.length > 1) problems.push(".pricePerHour: one price per type ({ \"<type>\": <$/h>, … }): types has several, each with its own price");
        else if (price > (block.maxPerHour as number)) problems.push(".pricePerHour: over maxPerHour");
      } else {
        const map = price as Record<string, number>;
        for (const t of types) {
          if (map[t] === undefined) problems.push(`.pricePerHour: no price for ${t}`);
          else if (map[t]! > (block.maxPerHour as number)) problems.push(`.pricePerHour.${t}: over maxPerHour`);
        }
        for (const t of Object.keys(map)) if (!types.includes(t)) problems.push(`.pricePerHour: ${t} is not one of the types`);
      }
    } else if (block.pricePerHour !== undefined) problems.push(".pricePerHour: only on-demand (a spot price is read from AWS)");
    return problems;
  },
  create: awsProvisioner,
};
