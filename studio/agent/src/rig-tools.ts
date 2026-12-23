// ---------------------------------------------------------------------------
// A skeleton for a 3D model
// ---------------------------------------------------------------------------
// `pva_rig_model` sends a model that has no skeleton to a rigging service
// (through fal) and gets it back with one: the second step of a character's
// 3D form (ADR-0052, capability `rig.create`), after `pva_generate_model`.
//
// Two services, because a character can be anything:
//
// - Hyper3D rigs a human, a quadruped, a bird, a dragon, a kaiju, or a body
//   described in words; it takes a GLB or an FBX;
// - Meshy rigs humanoids only, on the skeleton standards animation tools
//   expect, and adds a walk and a run to every rig.
//
// Shaped like the other paid fal tools: paths are guarded, the model is
// uploaded, the call is reserved and settled on the episode's spend ledger at
// the profile's price, and what comes back lands under the episode with a
// provenance sidecar. What is its own: the rig is examined before the tool
// answers (rig-exam.ts). Automatic rigging fails quietly; the exam is how a
// broken rig is found now and not in the shot.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { fbxToGlb } from "@av/blender/model-file";
import {
  createFalClient,
  FalHttpError,
  FalValidationError,
  HYPER3D_CLIPS_ENDPOINT,
  HYPER3D_RIG,
  hyper3dRigging,
  readStockClips,
  MESHY_RIG,
  meshyRigging,
  requirePrice,
  type EndpointProfile,
} from "@av/fal-media";
import { referenceGuide, type GuidedBy } from "./reference-guidance.js";
import { workspaceOf } from "./workspace-target.js";
import { referenceLook } from "@studio/contracts/src/research.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { fetchOwed } from "./paid-work.js";
import { resolveConfig } from "./config.js";
import { guardEpisodePath, readCheckedFile, writePlace } from "./trust-guards.js";
import { falCall, paidCall, providerCost, type PaidPrice } from "./spend.js";
import { FACINGS, turnToFaceZ, type Facing } from "./glb.js";
import { describeRigExam, examineRig, type RigExam } from "./rig-exam.js";
import { pictureExtension } from "./model-tools.js";
import { jsonText, othersNamed, putInUnit, type Output } from "./unit-writes.js";
import { modelFor, notHere, unitOf, type Chosen } from "./model-choice.js";
import { falId, type Runs } from "./model-runs.js";
import type { ToolRoles } from "./tool-roles.js";

export const RIG_TOOL = "pva_rig_model";
/** What the tool asks a model for (ADR-0092). */
export const RIG_ROLES: ToolRoles = {
  asks: { "of a model": { role: "rig-for-a-model", files: { modelPath: "source", imagePath: "reference" } } },
  besides: { clips: "the ids of stock clips" },
  picks: { how: "choice", by: "engine", runs: rigsHere },
};

export type RigEngine = "hyper3d" | "meshy";
export const RIG_ENGINES: readonly [RigEngine, ...RigEngine[]] = ["hyper3d", "meshy"];

interface EngineTerms {
  profile: EndpointProfile;
  label: string;
  priceUsd: number;
  skeletons: readonly string[];
  /** The model files it takes, by extension. */
  takes: readonly string[];
  what: string;
}

export const RIG_ENGINE_TERMS: Readonly<Record<RigEngine, EngineTerms>> = {
  hyper3d: {
    profile: hyper3dRigging, label: "Hyper3D Rigging", priceUsd: requirePrice(hyper3dRigging),
    skeletons: HYPER3D_RIG.templates, takes: [".glb", ".fbx"],
    what: "a human, a quadruped, a bird, a dragon, a kaiju, or (custom) a body described in words",
  },
  meshy: {
    profile: meshyRigging, label: "Meshy Rigging", priceUsd: requirePrice(meshyRigging),
    skeletons: MESHY_RIG.templates, takes: [".glb"],
    what: "humanoids with clear limbs only, on a standard skeleton (mixamo, rigify, …), with a walk and a run added",
  },
};

const usd = (amount: number) => `$${Number(amount.toFixed(4))}`;

/** The engine a model of the list is, when it is one of this tool's. */
const engineOf = (id: string | undefined): RigEngine | undefined => RIG_ENGINES.find((engine) => falId(RIG_ENGINE_TERMS[engine].profile) === id);
function rigsHere(model: Parameters<Runs>[0]): string | null {
  return engineOf(model.id) ? null : `this tool rigs with ${RIG_ENGINES.join(" or ")} alone`;
}

/** The engine that rigs: the call's, else the one chosen for the unit; with why it. */
export function rigEngine(libraryRoot: string, p: RigAsk & { channel?: string; series?: string; episode?: string }): { engine: RigEngine; chosen: Chosen } {
  // An engine there is not is refused in the tool's own words.
  if (p.engine !== undefined && !RIG_ENGINE_TERMS[p.engine]) throw new Error(`engine is one of ${RIG_ENGINES.join(", ")}`);
  const chosen = modelFor(libraryRoot, { role: "rig-for-a-model", unit: unitOf(p), ...(p.engine ? { call: { from: "engine", model: falId(RIG_ENGINE_TERMS[p.engine].profile) } } : {}), runs: rigsHere });
  return { engine: engineOf(chosen.binding.model)!, chosen };
}

/** The engines and their prices, for the description and the status report. */
export function rigTerms(): string {
  return RIG_ENGINES.map((engine) => `${engine} ${usd(RIG_ENGINE_TERMS[engine].priceUsd)} a rig (${RIG_ENGINE_TERMS[engine].what})`).join("; ");
}

/** The call and its price: an engine has one, whatever this tool asks of it (Meshy's preset clip, which costs more, it cannot ask for). */
export function rigPrice(engine: RigEngine): PaidPrice {
  return falCall("rig.create", RIG_ENGINE_TERMS[engine].profile, rigRequestBody({ engine, modelUrl: "" }));
}

const SAFE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
/**
 * Hyper3D's skinning when none is asked for. The service's own default is
 * shell; on the two figures rigged both ways, core tore the surface a tenth
 * as often in the same poses (pva_rig_sheet), so core is the studio's.
 */
export const HYPER3D_SKINNING_DEFAULT = "core";

const HEARTBEAT_MS = 15_000;
const MAX_WAIT_MS = 900_000;
const MODEL_TYPES: Readonly<Record<string, string>> = { ".glb": "model/gltf-binary", ".fbx": "application/octet-stream" };
const IMAGE_TYPES: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

/** What can be refused from a rig's parameters alone. */
export interface RigAsk {
  rigId?: string; engine?: RigEngine; skeleton?: string; skeletonDescription?: string; skinning?: string;
  imagePath?: string; imageReferenceId?: string; fingers?: boolean; heightMeters?: number; clips?: string[]; inPlace?: boolean;
}

/** Refuses it, for the engine that rigs: read by the tool and by pva_estimate_cost. */
export function checkRig(p: RigAsk, engine: RigEngine): void {
  if (p.rigId !== undefined && !SAFE_NAME.test(p.rigId)) throw new Error("rigId must contain only letters, numbers, underscores and hyphens (max 64)");
  const terms = RIG_ENGINE_TERMS[engine];
  // What each engine does not take is refused here, not after a paid 422.
  if (p.skeleton !== undefined && !terms.skeletons.includes(p.skeleton)) {
    throw new Error(`${terms.label} has no skeleton "${p.skeleton}": it has ${terms.skeletons.join(", ")}`);
  }
  if (engine === "hyper3d") {
    if (p.imagePath !== undefined && p.imageReferenceId !== undefined) throw new Error("one picture guides a skeleton: imagePath or imageReferenceId, not both");
    if (p.fingers !== undefined || p.heightMeters !== undefined) throw new Error("fingers and heightMeters are for engine meshy");
    if (p.inPlace !== undefined && !p.clips?.length) throw new Error("inPlace is for clips: name some");
    if (new Set(p.clips ?? []).size !== (p.clips ?? []).length) throw new Error("clips: the same clip is named twice");
    if (p.skeleton === "custom" && !p.skeletonDescription?.trim()) throw new Error("skeleton custom needs skeletonDescription: the body's anatomy and limbs in words");
    if (p.skeleton !== "custom" && p.skeletonDescription !== undefined) throw new Error("skeletonDescription is only for skeleton custom");
  } else if (p.skeletonDescription !== undefined || p.skinning !== undefined || p.imagePath !== undefined || p.imageReferenceId !== undefined) {
    throw new Error("skeletonDescription, skinning, imagePath and imageReferenceId are for engine hyper3d");
  } else if (p.clips !== undefined || p.inPlace !== undefined) {
    throw new Error("clips are hyper3d's stock clips: meshy adds a walk and a run to every rig, and nothing by name");
  }
}

export interface RigRequest {
  engine: RigEngine;
  modelUrl: string;
  skeleton?: string;
  skeletonDescription?: string;
  skinning?: string;
  imageUrl?: string;
  fingers?: boolean;
  heightMeters?: number;
  /** hyper3d: stock clips, by id. */
  clips?: string[];
  inPlace?: boolean;
}

/** A stock clip's name as a file's: lower case, words joined by dashes. */
export const clipSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);

/** The tool's request as each endpoint's own parameters. */
export function rigRequestBody(r: RigRequest): Record<string, unknown> {
  if (r.engine === "meshy") {
    return {
      model_url: r.modelUrl,
      ...(r.skeleton ? { skeleton_template: r.skeleton } : {}),
      ...(r.fingers ? { include_fingers: true } : {}),
      ...(r.heightMeters !== undefined ? { height_meters: r.heightMeters } : {}),
      enable_safety_checker: true,
    };
  }
  return {
    model_url: r.modelUrl,
    bone_template: r.skeleton ?? "auto",
    ...(r.skeletonDescription ? { skeleton_description: r.skeletonDescription } : {}),
    skinning_method: r.skinning ?? HYPER3D_SKINNING_DEFAULT,
    ...(r.imageUrl ? { image_url: r.imageUrl } : {}),
    ...(r.clips?.length ? { animation_presets: r.clips, ...(r.inPlace ? { in_place: true } : {}) } : {}),
    // A binary glTF is what the exam reads.
    geometry_file_format: "glb",
  };
}

/** A model file's extension from its first bytes, or null. */
function modelExtension(bytes: Uint8Array): ".glb" | ".fbx" | null {
  if (bytes.byteLength >= 4 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46) return ".glb";
  if (bytes.byteLength >= 18 && Buffer.from(bytes.subarray(0, 18)).toString("latin1") === "Kaydara FBX Binary") return ".fbx";
  return null;
}

export function registerRigTools(pi: ExtensionAPI): void {
  const LIBRARY_ROOT = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
  const skeletons = [...new Set(RIG_ENGINES.flatMap((engine) => RIG_ENGINE_TERMS[engine].skeletons))];

  pi.registerTool({
    name: RIG_TOOL,
    label: "Rig 3D Model",
    description:
      "Give a 3D model a skeleton and skin weights, so it can be posed and animated: a rigging service through fal.ai. " +
      `Paid: ${rigTerms()}; reserved on the episode's spend ledger. ` +
      "The model is an episode file (a .glb or an .fbx), as pva_generate_model leaves it or brought in; a light one — 10,000–50,000 faces — rigs better than a heavy one. " +
      "It must face +z: say which way it faces with `faces` and it is turned before it is sent (a model from pva_generate_model faces +x). " +
      "An FBX that must be turned, or is sent to meshy, is first written again as a .glb in Blender, here; the file on disk is not changed. " +
      "Saves assets/models/<rigId>.glb (the rigged model), any clips that came with it as <rigId>.clip.<name>.glb, and <rigId>.provenance.json. " +
      "hyper3d can add stock clips to the rig it makes, at no price of their own: name them by id in `clips` (pva_stock_clips lists them). The tool " +
      "examines the rig — vertices no bone moves, bones outside the body, nothing near the ground, a left with no right — and says what it found. " +
      "A rig that fails the exam is kept on disk and must not be released: make another attempt, with another engine, skeleton or skinning. " +
      "A rig that passes is still not proven: pose it and look, with pva_rig_sheet. Check pva_budget_status first.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      rigId: Type.String({ description: "Safe name (letters, digits, _ and -) for the rigged model; not the name of the model it is made from" }),
      modelPath: Type.String({ description: "The model with no skeleton, episode-relative: assets/models/<modelId>.glb" }),
      engine: Type.Optional(StringEnum(RIG_ENGINES, { description: "Omitted: the one chosen for the unit, else hyper3d. hyper3d: any of six kinds of body, or one described. meshy: humanoids, on a standard skeleton, with a walk and a run" })),
      skeleton: Type.Optional(StringEnum(skeletons as [string, ...string[]], {
        description: `The kind of skeleton. hyper3d: ${HYPER3D_RIG.templates.join(", ")} (default auto). meshy: ${MESHY_RIG.templates.join(", ")} (default meshyrig)`,
      })),
      skeletonDescription: Type.Optional(Type.String({ description: "hyper3d with skeleton custom: the body's anatomy and limbs in words" })),
      skinning: Type.Optional(StringEnum(HYPER3D_RIG.skinning as unknown as [string, ...string[]], { description: `hyper3d: core (weights held close to the joints; the default here, it tears less) or shell (the service's own default, smoother and looser)` })),
      imagePath: Type.Optional(Type.String({ description: "hyper3d: a picture of the character, episode-relative, to guide auto and custom skeletons" })),
      imageReferenceId: Type.Optional(Type.String({ description: "Instead of imagePath: a reference picture of the character, by its id (pva_reference_pictures), the episode's own or its series' or channel's; in a film, its scene's or the film's" })),
      fingers: Type.Optional(Type.Boolean({ description: "meshy: rig the fingers" })),
      heightMeters: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 100, description: `meshy: about how tall the character is, in metres (default ${MESHY_RIG.defaultHeightMeters})` })),
      clips: Type.Optional(Type.Array(Type.String(), { maxItems: HYPER3D_RIG.maxClips, description: `hyper3d: stock clips to come with the rig, by id (pva_stock_clips lists them; up to ${HYPER3D_RIG.maxClips}, at no price of their own)` })),
      inPlace: Type.Optional(Type.Boolean({ description: "hyper3d, with clips: clips that loop are played on the spot" })),
      faces: Type.Optional(StringEnum(FACINGS as unknown as [Facing, ...Facing[]], { default: "+z", description: "Which way the model faces in its file. Other than +z, it is turned to face +z before it is sent (an FBX is written as a .glb first)" })),
      overwrite: Type.Optional(Type.Boolean({ default: false, description: "Replace an existing rig of this rigId" })),
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      const { engine, chosen } = rigEngine(LIBRARY_ROOT, params);
      checkRig(params, engine);
      const terms = RIG_ENGINE_TERMS[engine];
      const dir = episodePath(LIBRARY_ROOT, params.channel, params.series, params.episode);

      const guard = await guardEpisodePath(LIBRARY_ROOT, params.channel, params.series, params.episode, params.modelPath);
      if (!guard.allowed) throw new Error(guard.reason ?? `Model path rejected: ${params.modelPath}`);
      const modelFull = guard.resolved!;
      if (!existsSync(modelFull) || !statSync(modelFull).isFile()) throw new Error(`Model not found: ${params.modelPath}`);
      // Sent to the provider: read as checked (#280).
      const sourceBytes = await readCheckedFile(dir, modelFull);
      const kind = modelExtension(sourceBytes);
      if (!kind) throw new Error(`${params.modelPath} is neither a binary glTF nor a binary FBX`);

      const modelDir = join(dir, "assets", "models");
      // What the rig's name will hold is cleared before it is written: it must not be the model it is made from.
      if (resolve(modelFull).startsWith(resolve(modelDir) + "/") && basename(modelFull).startsWith(`${params.rigId}.`)) {
        throw new Error(`rigId "${params.rigId}" is the name of the model it is made from: give the rig its own name`);
      }
      // Placed before anything is spent, and again at each write: a folder or a name linked out of the episode is refused for free.
      await writePlace(LIBRARY_ROOT, dir, modelDir);
      const provenancePath = await writePlace(LIBRARY_ROOT, dir, join(modelDir, `${params.rigId}.provenance.json`));
      if (existsSync(provenancePath) && !params.overwrite) {
        throw new Error(`assets/models/${params.rigId} already exists: pick another rigId, or pass overwrite: true`);
      }

      const faces: Facing = params.faces ?? "+z";
      let sendBytes: Buffer = sourceBytes;
      let sendKind = kind;
      // Only a .glb is turned here, and Meshy takes nothing else: an FBX (a quad mesh comes back as one)
      // is written again as a .glb, in Blender, before anything is reserved. The file on disk stays as it was.
      const rewritten = kind === ".fbx" && (faces !== "+z" || !terms.takes.includes(kind));
      if (rewritten) {
        const work = mkdtempSync(join(tmpdir(), "rig-fbx-"));
        try {
          sendBytes = readFileSync((await fbxToGlb({ fbxPath: modelFull, outputDir: join(work, "glb") }, signal ? { signal } : {})).glbPath);
        } catch (e) {
          throw new Error(`${params.modelPath} is an FBX, to be written again as a .glb in Blender before it is turned or sent to Meshy, and that failed: ${e instanceof Error ? e.message : String(e)}. ` +
            "Write it as a .glb yourself (Blender: import the FBX, export glTF binary with its textures, no turn) and rig the .glb");
        } finally {
          rmSync(work, { recursive: true, force: true });
        }
        sendKind = ".glb";
      }
      if (faces !== "+z") {
        const turned = turnToFaceZ(sendBytes, faces);
        if (!turned) throw new Error(`${params.modelPath} could not be read to turn it`);
        sendBytes = turned;
      }

      let imageFull: string | null = null;
      let imageReference: (GuidedBy & { path?: string }) | null = null;
      let imageBytes: Buffer | null = null;
      if (params.imagePath !== undefined) {
        const imageGuard = await guardEpisodePath(LIBRARY_ROOT, params.channel, params.series, params.episode, params.imagePath);
        if (!imageGuard.allowed) throw new Error(imageGuard.reason ?? `Image path rejected: ${params.imagePath}`);
        imageFull = imageGuard.resolved!;
        if (!existsSync(imageFull) || !statSync(imageFull).isFile()) throw new Error(`Image not found: ${params.imagePath}`);
        if (!IMAGE_TYPES[extname(imageFull).toLowerCase()]) throw new Error(`Unsupported image type: ${extname(imageFull) || "no extension"} (png, jpg or webp)`);
        imageReference = referenceLook(LIBRARY_ROOT, params.channel).reference(imageFull);
      } else if (params.imageReferenceId !== undefined) {
        const guide = await referenceGuide(LIBRARY_ROOT, workspaceOf(LIBRARY_ROOT, { channel: params.channel, series: params.series, episode: params.episode }), params.imageReferenceId);
        if (!IMAGE_TYPES[extname(guide.file).toLowerCase()]) throw new Error(`Unsupported image type of the reference ${params.imageReferenceId}: ${extname(guide.file) || "no extension"} (png, jpg or webp)`);
        imageFull = guide.file;
        imageBytes = guide.bytes;
        imageReference = { ...guide.reference, path: guide.path };
      }

      const config = await resolveConfig();
      if (!config.falKeyRef) throw notHere(LIBRARY_ROOT, chosen, "FAL_KEY env var not set", unitOf(params));

      const modelSha256 = createHash("sha256").update(sourceBytes).digest("hex");
      const settings = {
        engine,
        ...(params.skeleton !== undefined ? { skeleton: params.skeleton } : {}),
        ...(params.skeletonDescription !== undefined ? { skeletonDescription: params.skeletonDescription } : {}),
        ...(engine === "hyper3d" ? { skinning: params.skinning ?? HYPER3D_SKINNING_DEFAULT } : {}),
        ...(params.fingers ? { fingers: true } : {}),
        ...(params.heightMeters !== undefined ? { heightMeters: params.heightMeters } : {}),
        ...(params.clips?.length ? { clips: params.clips, ...(params.inPlace ? { inPlace: true } : {}) } : {}),
        faces,
      };
      // A rig has no seed: asking twice is two attempts, and each is its own request.
      const requestHash = createHash("sha256").update(JSON.stringify({ ...settings, modelSha256, at: Date.now() })).digest("hex").slice(0, 20);
      const what = `${params.rigId} (${terms.label}${params.skeleton ? `, ${params.skeleton}` : ""}, ~${usd(terms.priceUsd)})`;

      const client = createFalClient(config.falKeyRef);
      // Stock clips are looked up before anything is paid for: one that does not exist is refused here,
      // and each is filed under the name the catalogue gives it.
      const clipNames = new Map<string, string>();
      if (params.clips?.length) {
        const known = new Map(readStockClips(await client.lookup(HYPER3D_CLIPS_ENDPOINT, {}, signal)).map((clip) => [clip.id, clip]));
        const unknown = params.clips.filter((id) => !known.has(id));
        if (unknown.length > 0) throw new Error(`no stock clip has the id ${unknown.join(", ")}: pva_stock_clips lists them`);
        for (const id of params.clips) {
          let name = clipSlug(known.get(id)!.name) || id;
          if ([...clipNames.values()].includes(name)) name = `${name}-${id.replace(/\D+/g, "")}`;
          clipNames.set(id, name);
        }
      }
      const startedMs = Date.now();
      const heartbeat = setInterval(() => {
        onUpdate?.({
          content: [{ type: "text" as const, text: `Rig ${params.rigId}: waiting on fal… ${Math.round((Date.now() - startedMs) / 1000)}s` }],
          details: { rigId: params.rigId, elapsedMs: Date.now() - startedMs },
        });
      }, HEARTBEAT_MS);
      heartbeat.unref?.();

      let result;
      try {
        result = await paidCall(
          { libraryRoot: LIBRARY_ROOT, channel: params.channel, series: params.series, episode: params.episode },
          {
            ...rigPrice(engine),
            purpose: `rig ${params.rigId}`,
            binding: chosen.binding,
          },
          async (spend) => {
            try {
              onUpdate?.({
                content: [{ type: "text" as const, text: `Submitting ${what}…` }],
                details: { rigId: params.rigId, profileId: terms.profile.profileId },
              });
              // The uploads are free and come first: if they fail, nothing was rigged.
              const modelUrl = await client.uploadFile({ bytes: sendBytes, fileName: `model${sendKind}`, contentType: MODEL_TYPES[sendKind]! }, signal);
              const imageUrl = imageFull
                ? await client.uploadFile({ bytes: imageBytes ?? await readCheckedFile(dir, imageFull), fileName: `image${extname(imageFull).toLowerCase()}`, contentType: IMAGE_TYPES[extname(imageFull).toLowerCase()]! }, signal)
                : undefined;
              spend.sending();
              const rigged = await client.submitAndWait({
                idempotencyKey: `${params.channel}-${params.series}-${params.episode}-${params.rigId}-${requestHash}`,
                binding: { endpointId: terms.profile.endpointId, contractVersion: terms.profile.contractVersion, baseUrl: "" },
                parameters: rigRequestBody({
                  engine, modelUrl, skeleton: params.skeleton, skeletonDescription: params.skeletonDescription, skinning: params.skinning,
                  imageUrl, fingers: params.fingers, heightMeters: params.heightMeters, clips: params.clips, inPlace: params.inPlace,
                }),
                timeoutMs: MAX_WAIT_MS,
              }, signal, { maxWaitMs: MAX_WAIT_MS });
              return { value: rigged, cost: providerCost(rigged.cost), providerRequestId: rigged.providerRequestId };
            } catch (e) {
              // Refused before submit, or by fal with a 4xx: nothing rigged. Anything else may have been billed and stays reserved.
              if (e instanceof FalValidationError || (e instanceof FalHttpError && e.status >= 400 && e.status < 500 && e.status !== 429)) spend.refused();
              throw e;
            }
          },
        );
      } finally {
        clearInterval(heartbeat);
      }

      const fetchBytes = (url: string, what: string): Promise<Buffer> => fetchOwed(url, signal).catch((e: unknown) => {
        throw new Error(`Failed to download ${what} (fal request ${result.providerRequestId}): ${e instanceof Error ? e.message : String(e)}`, { cause: e });
      });
      const rigOutput = result.outputs.find((o) => o.role === "rig");
      if (!rigOutput) throw new Error(`${terms.label} completed without a rigged model`);
      const rigBytes = await fetchBytes(rigOutput.url, "the rig");
      const rigKind = modelExtension(rigBytes) ?? ([".glb", ".fbx"].includes(extname(rigOutput.fileName ?? "").toLowerCase()) ? extname(rigOutput.fileName!).toLowerCase() : ".glb");
      const rigFile = `${params.rigId}${rigKind}`;

      const outputs: Output[] = [{ path: join(modelDir, rigFile), content: rigBytes }];
      const files: { role: string; file: string; sha256: string; bytes: number }[] = [
        { role: "rig", file: rigFile, sha256: createHash("sha256").update(rigBytes).digest("hex"), bytes: rigBytes.length },
      ];

      // Everything else is kept when it can be: a rig without its extras is still a rig.
      const clips: { name: string; file: string; exam: RigExam }[] = [];
      const lost: string[] = [];
      for (const output of result.outputs) {
        if (output === rigOutput || !output.role) continue;
        try {
          const bytes = await fetchBytes(output.url, output.role);
          const ext = modelExtension(bytes) ?? pictureExtension(bytes) ?? (extname(output.fileName ?? "").toLowerCase() || ".bin");
          const clip = output.role.startsWith("clip:") ? clipNames.get(output.role.slice(5)) ?? output.role.slice(5) : null;
          const file = clip ? `${params.rigId}.clip.${clip}${ext}`
            : output.role === "rig-with-clips" ? `${params.rigId}.with-clips${ext}`
            : output.role === "rig-fbx" ? `${params.rigId}.fbx`
            : null;
          if (!file || file === rigFile) continue;
          outputs.push({ path: join(modelDir, file), content: bytes });
          files.push({ role: output.role, file, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length });
          if (clip) clips.push({ name: clip, file, exam: examineRig(bytes) });
        } catch {
          lost.push(output.role);
        }
      }

      const exam = examineRig(rigBytes);
      const taskId = result.details?.taskId ?? null;
      const provenance = {
        version: 1,
        provider: "fal.ai",
        model: terms.label,
        endpointId: terms.profile.endpointId,
        profileId: result.profileId,
        binding: chosen.binding,
        schemaFingerprint: result.schemaFingerprint,
        providerRequestId: result.providerRequestId,
        ...(taskId ? { providerTaskId: taskId } : {}),
        idempotencyKey: result.idempotencyKey,
        rigId: params.rigId,
        modelPath: params.modelPath,
        modelSha256,
        ...(rewritten ? { sent: "the FBX written again as a .glb, in Blender" } : {}),
        ...(params.imagePath !== undefined ? { imagePath: params.imagePath } : {}),
        // Which reference-only picture guided it, when that is what the picture is (ADR-0095).
        ...(imageReference ? { imageReference } : {}),
        ...settings,
        estimatedCost: { amount: terms.priceUsd, currency: "USD" },
        cost: result.cost,
        output: rigFile,
        files,
        exam,
        clips: clips.map((clip) => ({ name: clip.name, file: clip.file, clips: clip.exam.clips, findings: clip.exam.findings })),
        completedAt: result.completedAt.toISOString(),
      };
      outputs.push({ path: provenancePath, content: jsonText(provenance) });
      // A second attempt may come back with other files: what the name held before goes, kept.
      await putInUnit(LIBRARY_ROOT, dir, outputs, { remove: othersNamed(modelDir, `${params.rigId}.`, outputs) });

      const clipLines = clips.map((clip) => {
        const inside = clip.exam.clips.find((one) => !one.still) ?? clip.exam.clips[0];
        const broken = clip.exam.findings.filter((finding) => finding.level === "fail").map((finding) => finding.message);
        return `   clip ${clip.name}: assets/models/${clip.file}` +
          (inside ? ` — ${inside.seconds}s, moves ${inside.joints} joints` : clip.exam.format === "glb" ? " — ⚠️ no animation inside" : "") +
          (broken.length > 0 ? ` — ❌ ${broken.join("; ")}` : "");
      });
      return {
        content: [{
          type: "text" as const,
          text: [
            `${exam.ok ? "✅" : "❌"} assets/models/${rigFile} — ${(rigBytes.length / 1024 / 1024).toFixed(1)}MB, ${terms.label}` +
              `${params.skeleton ? ` (${params.skeleton})` : ""}, ${result.cost ? `$${result.cost.amount}` : `~${usd(terms.priceUsd)}`} (${result.profileId})`,
            ...(rewritten ? [`   sent as a .glb: ${params.modelPath} written again in Blender${faces !== "+z" ? `, then turned from ${faces} to face +z` : ""}`] : []),
            ...describeRigExam(exam).map((line) => `   ${line}`),
            ...clipLines,
            ...(lost.length > 0 ? [`   ⚠️ not downloaded: ${lost.join(", ")} (fal request ${result.providerRequestId})`] : []),
            exam.ok
              ? `   pose it and look before anything else: pva_rig_sheet { channel, series, episode, rigPath: "assets/models/${rigFile}" }\n` +
                "   then, to make it a character's form: copy the rig, its clips and this provenance into characters/<id>/forms/<form>/<release>/ and record it " +
                `with pva_update_character { form: { id, medium: "rig-3d", can: { actions: [${clips.map((clip) => `"${clip.name}"`).join(", ")}] } }, release: { form, release, entry: "${rigFile}", ` +
                `madeWith: [{ tool: "${RIG_TOOL}", provider: "fal", model: "${terms.profile.endpointId}" }] } }`
              : "   it is kept for you to look at, and must not be released. Another attempt is another paid call: change the engine, the skeleton or the skinning, or lighten and clean the model first",
          ].join("\n"),
        }],
        details: {
          outputPath: join(modelDir, rigFile),
          provenancePath,
          size: rigBytes.length,
          exam,
          clips: clips.map((clip) => ({ name: clip.name, path: join(modelDir, clip.file) })),
          profileId: result.profileId,
          providerRequestId: result.providerRequestId,
          ...(taskId ? { providerTaskId: taskId } : {}),
          cost: result.cost,
          estimatedCostUsd: terms.priceUsd,
        },
      };
    },
  });
}
