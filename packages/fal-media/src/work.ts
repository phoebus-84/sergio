// ─── A tool's work, read from a profile ───────────────────────────────
// A tool that is one model's own takes what the model takes, costs what its
// profile says and saves what comes back. All of it is in the profile, so a
// tool for a clip, a sound, a voice or a 3D model is not written: it is this,
// with a name, a folder and a sentence of its own (docs/how-to/add-a-model.md).
//
// Whoever hosts the tool hands each call the folder it works in, money and
// files (`WorkCall`); nothing here knows whose they are.
//
// Not for a model whose price is known only by measuring what it is given, or
// after the call: that one's tool measures it, and is written.

import { createHash, randomInt } from "node:crypto";
import { readdir } from "node:fs/promises";
import { dirname, extname } from "node:path";
import { createFalClient, type FalClientImpl } from "./client.js";
import { FalHttpError, FalValidationError } from "./errors.js";
import { modelProfileOf } from "./model-profiles.js";
import { describePrice, requirePrice } from "./pricing.js";
import { requireValidParameters } from "./profiles.js";
import type { CostBreakdown, EndpointProfile, GenerationResult, MediaKind, OutputAsset } from "./types.js";

/** What a paid call is expected to cost, and who is paid for what. */
export interface WorkPrice {
  capability: string;
  provider: "fal";
  model: string;
  estimate: { amount: number; currency: string };
}

/** What a call is handed by whoever hosts the tool. */
export interface WorkCall {
  signal: AbortSignal | undefined;
  onUpdate: ((update: unknown) => void) | undefined;
  readonly unit: { label: string };
  services: {
    keys: { get(name: string): Promise<string> };
    models: { own(when: string, model: string): Readonly<Record<string, unknown>> };
    paths: { inside(relative: string): Promise<string>; read(relative: string): Promise<Buffer> };
    files: { put(files: readonly { path: string; content: Uint8Array | string }[]): Promise<void> };
    money: {
      paid<T>(
        request: WorkPrice & { purpose: string; binding: Readonly<Record<string, unknown>> },
        perform: (spend: { readonly reserveId: string; sending(): void; refused(): void }) => Promise<{ value: T; cost?: CostBreakdown | null; providerRequestId?: string }>,
      ): Promise<T>;
      fetch(address: string, signal?: AbortSignal): Promise<Buffer>;
    };
  };
}

export interface WorkResult {
  content: { type: "text"; text: string }[];
  details: Record<string, unknown>;
}

export interface FalWork {
  /** The tool's parameters, as a JSON Schema: `name`, then the profile's own, a file by its path in the unit. */
  parameters: { type: "object"; properties: Record<string, unknown>; required: string[] };
  /** The price in words, from the profile: for the tool's description. */
  terms: string;
  /** What a call is reserved at. Throws on a name or a file it would refuse; what is missing, and what is not the endpoint's, is let through. */
  price(params: Record<string, unknown>): WorkPrice;
  /** The call: `when` is the kind of work it is asked for, as the tool declares it. */
  make(when: string, params: Record<string, unknown>, call: WorkCall): Promise<WorkResult>;
}

const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const HEARTBEAT_MS = 15_000;
const MAX_WAIT_MS = 900_000;

/** The files a medium comes in, each with its type: what is sent, and by what name what came back is kept. The first is what is taken for granted. */
const FILES: Readonly<Partial<Record<MediaKind, Readonly<Record<string, string>>>>> = {
  image: { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" },
  video: { ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm" },
  audio: { ".wav": "audio/wav", ".mp3": "audio/mpeg", ".flac": "audio/flac", ".ogg": "audio/ogg", ".m4a": "audio/mp4" },
  model3d: { ".glb": "model/gltf-binary", ".fbx": "application/octet-stream" },
  motion: { ".fbx": "application/octet-stream", ".glb": "model/gltf-binary" },
};

const camel = (name: string) => name.replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const sentence = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a file that came back is called: by its own name, else its address, else its type, else its kind's usual one. */
function extensionOf(output: OutputAsset, kind: MediaKind): string {
  const known = FILES[kind] ?? {};
  const named = [output.fileName ?? "", URL.canParse(output.url) ? new URL(output.url).pathname : ""].map((name) => extname(name).toLowerCase()).find((extension) => extension in known);
  return named ?? Object.entries(known).find(([, type]) => type === output.contentType)?.[0] ?? Object.keys(known)[0] ?? ".bin";
}

/** `client` is for a test: a call asks fal through the package's own. */
export function falWork(
  profile: EndpointProfile,
  { capability, folder, client: clientFor = createFalClient }: { capability: string; folder: string; client?: (key: string) => Pick<FalClientImpl, "uploadFile" | "submitAndWait"> },
): FalWork {
  const { rule } = profile.pricing;
  if ((rule.per === "second" && "measured" in rule.seconds) || (rule.per === "token" && rule.reserve === undefined)) {
    throw new FalValidationError(`${profile.profileId} has a price that is not known from what a call says: its tool has to be written`, { profileId: profile.profileId });
  }
  const model = modelProfileOf(profile);
  const kind = profile.outputs[0]!.kind;
  /** Each parameter of the tool, by the endpoint's own name for it; a file is a path here and an address there. */
  const own = new Map(profile.parameterSchema.map((field) => {
    const { kind: medium = "text" } = profile.inputs[field.name] ?? {};
    const file = medium !== "text";
    return [file ? `${camel(field.name.replace(/_urls?$/, ""))}Path${field.type === "array" ? "s" : ""}` : camel(field.name), { field, medium, file }] as const;
  }));

  const properties: Record<string, unknown> = { name: { type: "string", description: `Safe name (letters, digits, _ and -): the file's, in ${folder}/` } };
  for (const [name, { field, medium, file }] of own) {
    const { formats } = profile.inputs[field.name] ?? {};
    const taken = (formats ?? Object.keys(FILES[medium] ?? {}).map((extension) => extension.slice(1))).join(", ");
    properties[name] = file
      ? { ...(field.type === "array" ? { type: "array", items: { type: "string" } } : { type: "string" }), description: `Unit-relative (${taken}). ${field.description}` }
      : model.parameters.properties[field.name] ?? { type: "string", description: field.description };
  }

  /** What is sent, under the endpoint's names, but for the files; and the files, by the endpoint's names too. */
  const read = (params: Record<string, unknown>) => {
    const { name, ...rest } = params;
    if (name !== undefined && !(typeof name === "string" && NAME.test(name))) throw new Error("name must contain only letters, numbers, underscores and hyphens (max 64)");
    const settings: Record<string, unknown> = {};
    const files: { parameter: string; list: boolean; medium: MediaKind; paths: string[] }[] = [];
    for (const [asked, value] of Object.entries(rest)) {
      if (value === undefined) continue;
      const one = own.get(asked);
      if (!one) throw new Error(`there is no parameter ${asked}: it is one of name, ${[...own.keys()].join(", ")}`);
      const { field, medium, file } = one;
      if (!file) { settings[field.name] = value; continue; }
      const paths = (Array.isArray(value) ? value : [value]) as string[];
      const types = profile.inputs[field.name]!.formats?.map((format) => `.${format}`) ?? Object.keys(FILES[medium] ?? {});
      for (const path of paths) if (!types.includes(extname(path).toLowerCase())) throw new Error(`${asked}: ${path} is not one of ${types.join(", ")}`);
      files.push({ parameter: field.name, list: field.type === "array", medium, paths });
    }
    return { settings, files };
  };

  const price = (params: Record<string, unknown>): WorkPrice => {
    // Asked beforehand, a call comes with what its host adds to say where it works: that is not the endpoint's.
    const { settings, files } = read(Object.fromEntries(Object.entries(params).filter(([asked]) => asked === "name" || own.has(asked))));
    return {
      capability, provider: "fal", model: profile.profileId,
      // A price may turn on how many files there are: a list counts as it will be sent.
      estimate: { amount: requirePrice(profile, { ...settings, ...Object.fromEntries(files.map(({ parameter, list, paths }) => [parameter, list ? paths : paths[0]])) }), currency: profile.pricing.currency },
    };
  };

  const make = async (when: string, params: Record<string, unknown>, { signal, onUpdate, unit, services }: WorkCall): Promise<WorkResult> => {
    const request = price(params);
    const { settings, files } = read(params);
    const name = params["name"];
    if (typeof name !== "string") throw new Error("name is needed: what is made is kept by it");
    // fal does not always say the seed it picked: picked here, the record says how to ask for the same again.
    const seeded = profile.parameterSchema.some((field) => field.name === "seed") ? { seed: randomInt(0, 2 ** 31 - 1), ...settings } : settings;
    // Refused for free: every parameter, before a file is sent.
    requireValidParameters(profile, { ...seeded, ...Object.fromEntries(files.map(({ parameter, list, paths }) => [parameter, list ? paths : paths[0]])) });
    const provenancePath = await services.paths.inside(`${folder}/${name}.provenance.json`);
    // What was made is not replaced: another attempt has another name (ADR-0021). By letters alone, as some file systems tell names.
    const there = await readdir(dirname(provenancePath)).catch(() => [] as string[]);
    if (there.some((file) => file.toLowerCase().startsWith(`${name.toLowerCase()}.`))) throw new Error(`${folder}/${name} already exists: pick another name`);
    const sent: { parameter: string; list: boolean; read: { path: string; bytes: Buffer; type: string }[] }[] = [];
    for (const { parameter, list, medium, paths } of files) {
      const read: (typeof sent)[number]["read"] = [];
      for (const path of paths) read.push({ path, bytes: await services.paths.read(path), type: FILES[medium]?.[extname(path).toLowerCase()] ?? "application/octet-stream" });
      sent.push({ parameter, list, read });
    }
    const inputs = sent.flatMap(({ parameter, read }) => read.map(({ path, bytes }) => ({ parameter, path, sha256: sha256(bytes) })));
    const binding = services.models.own(when, `fal:${profile.profileId}`);
    const client = clientFor(await services.keys.get("FAL_KEY"));

    const say = (text: string) => onUpdate?.({ content: [{ type: "text", text }], details: { name, profileId: profile.profileId } });
    say(`Submitting ${name} to ${profile.endpointId} (~$${request.estimate.amount})…`);
    const startedMs = Date.now();
    const heartbeat = setInterval(() => say(`${name}: waiting on fal… ${Math.round((Date.now() - startedMs) / 1000)}s`), HEARTBEAT_MS);
    heartbeat.unref?.();
    let reserveId = "";
    let result: GenerationResult;
    try {
      result = await services.money.paid({ ...request, purpose: `${kind} ${name}`, binding }, async (spend) => {
        reserveId = spend.reserveId;
        try {
          // The upload is free and comes first: if it fails, nothing was generated.
          const addresses: Record<string, unknown> = {};
          for (const { parameter, list, read } of sent) {
            const urls: string[] = [];
            for (const { path, bytes, type } of read) urls.push(await client.uploadFile({ bytes, fileName: `input${extname(path).toLowerCase()}`, contentType: type }, signal));
            addresses[parameter] = list ? urls : urls[0];
          }
          spend.sending();
          const made = await client.submitAndWait({
            idempotencyKey: `${unit.label.replaceAll("/", "-")}-${name}-${sha256(JSON.stringify([seeded, inputs])).slice(0, 20)}`,
            binding: { endpointId: profile.endpointId, contractVersion: profile.contractVersion, baseUrl: "" },
            parameters: { ...seeded, ...addresses },
            timeoutMs: MAX_WAIT_MS,
          }, signal, { maxWaitMs: MAX_WAIT_MS });
          return { value: made, cost: made.cost, providerRequestId: made.providerRequestId };
        } catch (e) {
          // Refused before it was sent, or by fal with a 4xx: nothing was made. Anything else may have been billed, and stays reserved.
          if (e instanceof FalValidationError || (e instanceof FalHttpError && e.status >= 400 && e.status < 500 && e.status !== 429)) spend.refused();
          throw e;
        }
      });
    } finally {
      clearInterval(heartbeat);
    }

    const [main, ...others] = result.outputs;
    if (!main) throw new Error(`${profile.endpointId} completed and made nothing (fal request ${result.providerRequestId})`);
    const data = await services.money.fetch(main.url, signal).catch((e: unknown) => {
      throw new Error(`Failed to download what ${profile.endpointId} made, which is paid for (fal request ${result.providerRequestId}): ${sentence(e)}`, { cause: e });
    });
    const path = `${folder}/${name}${extensionOf(main, kind)}`;
    const put: { path: string; content: Uint8Array | string }[] = [{ path, content: data }];
    const missing: string[] = [];
    for (const [i, other] of others.entries()) {
      const role = (other.role ?? String(i + 2)).replace(/[^a-zA-Z0-9_-]+/g, "-");
      const medium = profile.outputs.find((one) => one.role === other.role)?.kind ?? kind;
      // What comes beside is a convenience: without it what was asked for is still there.
      try { put.push({ path: `${folder}/${name}.${role}${extensionOf(other, medium)}`, content: await services.money.fetch(other.url, signal) }); }
      catch (e) { missing.push(`${role} did not come: ${sentence(e)}`); }
    }
    const provenance = {
      version: 1, provider: "fal.ai", endpointId: profile.endpointId, profileId: result.profileId, binding, schemaFingerprint: result.schemaFingerprint,
      providerRequestId: result.providerRequestId, reserveId, idempotencyKey: result.idempotencyKey,
      ...(typeof seeded["prompt"] === "string" ? { prompt: seeded["prompt"] } : {}),
      parameters: seeded, references: inputs, ...(result.details ? { said: result.details } : {}),
      estimatedCost: request.estimate, cost: result.cost, outputUrl: main.url, outputSha256: sha256(data), files: put.map((file) => file.path),
      completedAt: result.completedAt.toISOString(),
    };
    await services.files.put([...put, { path: `${folder}/${name}.provenance.json`, content: `${JSON.stringify(provenance, null, 2)}\n` }]);
    const cost = result.cost ? `$${result.cost.amount}` : `~$${request.estimate.amount}`;
    return {
      content: [{ type: "text", text: [`✅ ${put.map((file) => file.path).join(", ")} — ${(data.length / 1024 / 1024).toFixed(1)}MB, ${cost} (${result.profileId})`, ...missing.map((one) => `⚠️ ${one}`)].join("\n") }],
      details: { outputPath: path, provenancePath, size: data.length, profileId: result.profileId, providerRequestId: result.providerRequestId, cost: result.cost, estimatedCostUsd: request.estimate.amount },
    };
  };

  return {
    parameters: { type: "object", properties, required: ["name", ...[...own].filter(([, { field }]) => field.required).map(([name]) => name)] },
    terms: describePrice(profile),
    price, make,
  };
}
