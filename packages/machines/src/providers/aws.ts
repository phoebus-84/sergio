// AWS EC2 instances, through the aws CLI and its own credentials (its
// profile, or the environment it reads), as library/.cloud's prototype
// measured them: spot or on-demand, the types in order, the zones in order or
// from the cheapest spot price up, the next zone when one has no capacity,
// every instance and its disk tagged with the machine it is for, and
// terminate-then-wait-until-terminated to stop.

import { MachineError } from "../errors.js";
import { either, isObject, matching, oneOf, positive, positiveInteger, text, texts, type Check } from "../fields.js";
import { asksForRecordedImage, type ChosenImage } from "../images.js";
import {
  instanceName, MACHINE_TAG, runCommand, said,
  type CommandRunner, type Created, type PriceQuote, type ProviderDefinition, type Provision, type Provisioner, type ProvisionerDeps, type RentedInstance, type Started, type StartOptions,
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
  /** The EC2 key pair whose private key this machine's ssh holds. */
  keyName?: string;
  securityGroups?: string[];
  /** The on-demand price in $/h, as the operator read it (required on-demand: it is not looked up). */
  pricePerHour?: number;
  /** The aws CLI profile. */
  profile?: string;
}

const TYPE = /^[a-z][a-z0-9-]*\.[a-z0-9]+$/;
const AMI = /^ami-[0-9a-f]{8,}$/;
const REGION = /^[a-z]{2}(-[a-z]+)+-\d+$/;
const ZONE = /^[a-z]{2}(-[a-z]+)+-\d+[a-z]$/;
const STATES_ALIVE = "pending,running,stopping,stopped,shutting-down";

/** Errors after which another zone, type or region may still work. */
const NO_ROOM = /InsufficientInstanceCapacity|InsufficientCapacity|MaxSpotInstanceCountExceeded|SpotMaxPriceTooLow|InstanceLimitExceeded|VcpuLimitExceeded|Unsupported|capacity-not-available/;
const NO_CREDENTIALS = /UnauthorizedOperation|AuthFailure|Unable to locate credentials|ExpiredToken|InvalidClientTokenId|SignatureDoesNotMatch|NoCredentialProviders|could not be found.*profile|config profile .* could not be found/i;

const typesOf = (s: AwsProvision) => s.types ?? (s.type ? [s.type] : []);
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

export function awsProvisioner(deps: ProvisionerDeps = {}): Provisioner {
  const run: CommandRunner = deps.run ?? runCommand;
  const log = deps.log ?? (() => undefined);

  const aws = async (spec: AwsProvision, region: string, args: string[], signal?: AbortSignal) => {
    const full = [...args, "--region", region, "--output", "json", ...(spec.profile ? ["--profile", spec.profile] : [])];
    const result = await run("aws", full, signal ? { signal } : {});
    if (result.code !== 0 && NO_CREDENTIALS.test(result.stderr)) {
      throw new MachineError("no-credentials", `the aws CLI has no usable credentials for ${region}: ${said(result.stderr)}`);
    }
    return result;
  };
  const must = async <T>(spec: AwsProvision, region: string, args: string[], signal?: AbortSignal): Promise<T> => {
    const result = await aws(spec, region, args, signal);
    if (result.code !== 0) throw new MachineError("provider-failed", `aws ${args.slice(0, 2).join(" ")} failed in ${region}: ${said(result.stderr)}`);
    return parse<T>(result.stdout);
  };

  /** The latest spot price of `type` in each zone of `region`. */
  const spotPrices = async (spec: AwsProvision, region: string, type: string): Promise<Map<string, number>> => {
    const history = await must<{ SpotPriceHistory?: { AvailabilityZone?: string; SpotPrice?: string; Timestamp?: string }[] }>(spec, region, [
      "ec2", "describe-spot-price-history", "--instance-types", type, "--product-descriptions", "Linux/UNIX", "--start-time", new Date().toISOString(),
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
        "ec2", "describe-images", "--owners", AWS_BASE_IMAGE.owner,
        "--filters", `Name=name,Values=${AWS_BASE_IMAGE.name(archOf(type))}`, "Name=state,Values=available",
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
      const images = await must<{ Images?: { RootDeviceName?: string }[] }>(spec, region, ["ec2", "describe-images", "--image-ids", ami]);
      const name = images.Images?.[0]?.RootDeviceName;
      if (!name) throw new MachineError("provider-failed", `${ami} is not an image AWS knows in ${region}`);
      rootDevice.set(key, name);
    }
    return rootDevice.get(key)!;
  };

  const state = async (spec: AwsProvision, region: string, id: string): Promise<string> => {
    const result = await aws(spec, region, ["ec2", "describe-instances", "--instance-ids", id]);
    if (result.code !== 0) {
      if (/InvalidInstanceID\.NotFound/.test(result.stderr)) return "terminated";
      throw new MachineError("provider-failed", `aws ec2 describe-instances failed in ${region}: ${said(result.stderr)}`);
    }
    const found = parse<{ Reservations?: { Instances?: { State?: { Name?: string } }[] }[] }>(result.stdout);
    return found.Reservations?.[0]?.Instances?.[0]?.State?.Name ?? "terminated";
  };

  const stop = async (instance: { id: string; region?: string }, block: Provision): Promise<void> => {
    const spec = block as AwsProvision;
    const region = instance.region ?? regionsOf(spec)[0]!;
    const ended = await aws(spec, region, ["ec2", "terminate-instances", "--instance-ids", instance.id]);
    if (ended.code !== 0 && !/InvalidInstanceID\.NotFound/.test(ended.stderr)) {
      throw new MachineError("provider-failed", `AWS did not terminate ${instance.id} in ${region}: ${said(ended.stderr)}`);
    }
    // the CLI's waiter polls every 15 s for up to 10 minutes; its exit says only whether it saw the state
    await aws(spec, region, ["ec2", "wait", "instance-terminated", "--instance-ids", instance.id]);
    const now = await state(spec, region, instance.id);
    if (now !== "terminated") throw new MachineError("stop-unverified", `AWS instance ${instance.id} in ${region} is ${now}, not terminated: check it in the EC2 console`);
  };

  return {
    provider: "aws",
    async start(block, options): Promise<Started> {
      const spec = block as AwsProvision;
      const market = spec.market ?? "on-demand";
      const skipped: Started["skipped"] = [];
      let priceOnly = true;
      const tags = JSON.stringify(["instance", "volume"].map((ResourceType) => ({
        ResourceType,
        Tags: [{ Key: "Name", Value: instanceName(options.machine) }, { Key: MACHINE_TAG, Value: options.machine }],
      })));
      for (const region of regionsOf(spec)) {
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
            zones = (listed ?? [null]).map((zone) => ({ zone, price: spec.pricePerHour }));
          }
          for (const { zone, price } of zones) {
            const where = `${type} in ${zone ?? region}`;
            if (price !== undefined && price > spec.maxPerHour) {
              skipped.push({ what: where, reason: `costs ${price} $/h, over maxPerHour ${spec.maxPerHour}` });
              continue;
            }
            const args = [
              "ec2", "run-instances", "--image-id", ami, "--instance-type", type, "--count", "1",
              ...(spec.keyName ? ["--key-name", spec.keyName] : []),
              ...(spec.securityGroups ? ["--security-group-ids", ...spec.securityGroups] : []),
              ...(zone ? ["--placement", `AvailabilityZone=${zone}`] : []),
              ...(market === "spot"
                ? ["--instance-market-options", JSON.stringify({ MarketType: "spot", SpotOptions: { MaxPrice: String(spec.maxPerHour), SpotInstanceType: "one-time" } })]
                : []),
              ...(spec.diskGb
                ? ["--block-device-mappings", JSON.stringify([{ DeviceName: await rootDeviceOf(spec, region, ami), Ebs: { VolumeSize: spec.diskGb, VolumeType: "gp3", DeleteOnTermination: true } }])]
                : []),
              "--tag-specifications", tags,
            ];
            log(`aws: launching ${where} (${market}${price !== undefined ? `, ${price} $/h` : ""})`);
            const launched = await aws(spec, region, args, options.signal);
            if (launched.code !== 0) {
              const why = NO_ROOM.exec(launched.stderr)?.[0];
              if (!why) throw new MachineError("provider-failed", `aws ec2 run-instances failed for ${where}: ${said(launched.stderr)}`);
              priceOnly = false;
              skipped.push({ what: where, reason: why });
              log(`aws: ${where}: ${why}`);
              continue;
            }
            const instance = parse<{ Instances?: { InstanceId?: string; Placement?: { AvailabilityZone?: string } }[] }>(launched.stdout).Instances?.[0];
            if (!instance?.InstanceId) throw new MachineError("provider-failed", `aws ec2 run-instances did not say the instance it started for ${where}`);
            const id = instance.InstanceId;
            const landed = instance.Placement?.AvailabilityZone ?? zone;
            let cost = price;
            if (market === "spot" && landed && (cost === undefined || landed !== zone)) {
              cost = (await spotPrices(spec, region, type).catch(() => new Map<string, number>())).get(landed) ?? spec.maxPerHour;
            }
            const created: Created = { id, type, pricePerHour: cost ?? spec.maxPerHour, region };
            try {
              await options.onCreated?.(created);
              await must(spec, region, ["ec2", "wait", "instance-running", "--instance-ids", id], options.signal);
              const described = await must<{ Reservations?: { Instances?: { PublicIpAddress?: string }[] }[] }>(spec, region, ["ec2", "describe-instances", "--instance-ids", id], options.signal);
              const host = described.Reservations?.[0]?.Instances?.[0]?.PublicIpAddress;
              if (!host) throw new MachineError("provider-failed", `AWS instance ${id} has no public address (the subnet gives none?); it was terminated`);
              log(`aws: ${id} up in ${landed ?? region} at ${created.pricePerHour} $/h`);
              return { ...created, address: { host, port: 22, user: spec.user }, image, skipped };
            } catch (e) {
              await stop(created, spec);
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
    async list(block): Promise<RentedInstance[]> {
      const spec = block as AwsProvision;
      const found: RentedInstance[] = [];
      for (const region of regionsOf(spec)) {
        const listed = await must<{ Reservations?: { Instances?: { InstanceId?: string; InstanceType?: string; State?: { Name?: string }; Tags?: { Key?: string; Value?: string }[] }[] }[] }>(
          spec, region, ["ec2", "describe-instances", "--filters", `Name=tag-key,Values=${MACHINE_TAG}`, `Name=instance-state-name,Values=${STATES_ALIVE}`],
        );
        for (const r of listed.Reservations ?? []) {
          for (const i of r.Instances ?? []) {
            if (!i.InstanceId) continue;
            const machine = i.Tags?.find((t) => t.Key === MACHINE_TAG)?.Value;
            found.push({ id: i.InstanceId, region, state: i.State?.Name ?? "unknown", ...(machine ? { machine } : {}), ...(i.InstanceType ? { type: i.InstanceType } : {}) });
          }
        }
      }
      return found;
    },
    async prices(block): Promise<PriceQuote[]> {
      const spec = block as AwsProvision;
      const quotes: PriceQuote[] = [];
      for (const region of regionsOf(spec)) {
        for (const type of typesOf(spec)) {
          if ((spec.market ?? "on-demand") === "on-demand") quotes.push({ type, region, pricePerHour: spec.pricePerHour! });
          else for (const [zone, pricePerHour] of await spotPrices(spec, region, type)) quotes.push({ type, region: zone, pricePerHour });
        }
      }
      return quotes.sort((a, b) => a.pricePerHour - b.pricePerHour);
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
const regionList: Check = (v) => texts(v) ?? ((v as string[]).every((r) => REGION.test(r)) ? null : "names something that is not a region");
const zoneList: Check = (v) => texts(v) ?? ((v as string[]).every((z) => ZONE.test(z)) ? null : "names something that is not a zone");

export const aws: ProviderDefinition = {
  name: "aws",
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
    keyName: text,
    securityGroups: (v) => texts(v) ?? ((v as string[]).every((g) => /^sg-[0-9a-f]+$/.test(g)) ? null : "names something that is not a security group id (sg-…)"),
    pricePerHour: positive,
    profile: text,
  },
  required: ["user"],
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
      if (block.pricePerHour === undefined) problems.push(".pricePerHour: required on-demand (it is not looked up)");
      else if ((block.pricePerHour as number) > (block.maxPerHour as number)) problems.push(".pricePerHour: over maxPerHour");
    } else if (block.pricePerHour !== undefined) problems.push(".pricePerHour: only on-demand (a spot price is read from AWS)");
    return problems;
  },
  create: awsProvisioner,
};
