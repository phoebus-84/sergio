// ---------------------------------------------------------------------------
// A location's 3D set (ADR-0057)
// ---------------------------------------------------------------------------
// A film's location is an entry in its bible and a few pictures. A *set* is
// that place in three dimensions, made once from those pictures by World Labs
// Atlas, from which every angle is then taken: stills to hold a generated
// shot to, a mesh for Blender's camera, a plate to build on.
//
// It is made in the order Atlas's own workflow guides give, each step paid,
// each looked at before the next:
//
//   pva_location_set     pictures → posed frames (cameras and depth)
//   pva_location_views   posed frames + a path of cameras → stills (with
//                        depth, they can join the splat), or a plate
//   pva_location_splat   frames → a Gaussian splat: a draft first, the
//                        refined one only on the operator's word
//   pva_location_mesh    a splat → a GLB for pva_stage_shot
//   pva_location_sets    what a film's sets hold, and their jobs
//
// Shaped like the other paid tools: paths are guarded, every paid step is
// reserved and settled on the film's spend ledger at the price of what is
// asked, and everything lands in the film, under locations/<name>/sets/<set>/,
// with a provenance record per operation and the licence it was made under.
// What is its own:
//
// - a job outlasts a tool call. An operation's id is written into the set
//   (jobs/<step>.json) the moment Atlas accepts it; a wait that runs out, or
//   a session that ends, is taken up by calling the same tool again, which
//   waits on that operation and submits nothing. And every submission is
//   named (Idempotency-Key) from the film, the set, the step and what was
//   asked: should the note itself be lost, the same call gets the same
//   operation back from Atlas, not a second one;
// - Atlas publishes one price, a splat's, and says to read the rest on the
//   account's rate card: the operator writes them in
//   library/.render/worldlabs-atlas.json. Without one a step is unpriced,
//   and a film with a budget refuses it. An operation does not say what it
//   was charged, so the ledger is settled at these prices;
// - a set is never written over: a quality's splat is made once, a views id
//   is used once, a retake is another set.
//
// A place of a channel or of a series (ADR-0133) has sets by the same tools
// (ADR-0137): `channel`, `series` and `episode` then name the episode that asks,
// which sees the place and pays on its own ledger, and the set is the place's,
// for every episode that goes back to it. What differs is the job: one at a
// time for a set, whoever asks, noted before it is sent (place-jobs.ts).
//
// Written from Atlas's documentation, and run against the service once, on
// 2026-11-29: posing, a draft splat and a mesh. What the tools say about
// that comes from the package's own marks (`WIRE.ranLive`,
// `WIRE.verifiedLive`): a step that has not run says so.
// ---------------------------------------------------------------------------

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type, type TSchema } from "typebox";
import { ffmpegOf } from "@av/media-input/programs";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import {
  API_KEY_ENV, ATLAS_TARGET_SIZES, BASE_URL_ENV, AtlasCancelledError, AtlasHttpError, AtlasOperationError, AtlasValidationError, FAILED_RUNS_FREE, KEY_SCOPES, MESH_CAMERAS,
  MESH_TEXTURES, PLACE_MODELS, POSED_PICTURES, SPLAT_FRAME_LIMITS, WIRE, atlasGenerateBody, createAtlasClient, describePrices, estimate, frameCamera, images2PosedRGBDBody, orbit,
  placed, posedFrame, posedImages2SplatsBody, provenanceOf, push, readGeneratedFrames, readMesh, readPosedFrames, readSplat, sceneFocus, sha256, splats2MeshBody,
  wireCamera,
  type AtlasCamera, type AtlasClient, type AtlasClientOptions, type AtlasEstimate, type AtlasEvent, type AtlasTask, type GeneratedFrame, type MeshCameras,
  type MeshTexture, type PosedFrame, type PosedResult, type PriceKey, type TaskAsset, type TaskRun,
} from "@av/worldlabs-atlas";
import { findPlace, listPlaces, ownerDir, ownerLabel, readPlace, type Owner } from "@studio/cast";
import { withNameHeld } from "@studio/contracts/src/file-locks.mjs";
import { atTheDoors, isRefusal } from "@studio/contracts/src/doors.mjs";
import { toMicros } from "@studio/contracts/src/budget.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
import { LOCATIONS_DIR, PLACE_JOBS_DIR, SELF, channelPath, episodePath, isLevelName, placeSetPath, projectKind } from "@studio/contracts/src/layout.mjs";
import { ATLAS_SETTINGS_RELATIVE, readAtlasSettings, type AtlasSettings } from "./atlas-settings.js";
import { environmentAddress, readEnv } from "./config.js";
import { accessorReader, readGlb, transformPoint, worldMatrices } from "./glb.js";
import { describeModel, pictureExtension, summarizeModel, type ModelSummary } from "./model-tools.js";
import { needsFfmpeg } from "./media-programs.js";
import { budgetToBeRead, paidCall } from "./spend.js";
import { guardPath, readCheckedFile, writePlaceSync } from "./trust-guards.js";
import { arrived, withStagingTaken } from "./paid-work.js";
import { NotOne, countEnded, countMade, dropPlaceJob, heldBelow, idOf, jobSeen, knowAnswered, knownOf, labelOf, letGo, nameOf, notesOf, passedBy, placeJob, releaseUnsent, requestOf, stepsNoted, takeOldNote, takeUnread, unreadOf, wasNeverSent, whoseJob, type AskingEpisode, type PlaceJob, type PlaceSetAt } from "./place-jobs.js";
import { changeSetRecord, framesHash, framesIn, inSet, madeIn, readSetRecord, type FileRecord, type LocationSetRecord, type StepRecord } from "./set-record.js";
import { runBy } from "./run-context.js";
import { keptElsewhere, putInUnit, withStaging, type Output } from "./unit-writes.js";
import { modelFor, type Chosen } from "./model-choice.js";
import { runsOnly, type Runs } from "./model-runs.js";
import type { ToolRoles } from "./tool-roles.js";
import { folderNow } from "@studio/contracts/src/folder-now.mjs";
import { OutputRefused, type ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";

export type { LocationSetRecord };
export { ATLAS_SETTINGS_RELATIVE, readAtlasSettings, type AtlasSettings };
export const LOCATION_SET_TOOL = "pva_location_set";
export const LOCATION_VIEWS_TOOL = "pva_location_views";
export const LOCATION_SPLAT_TOOL = "pva_location_splat";
export const LOCATION_MESH_TOOL = "pva_location_mesh";
export const LOCATION_SETS_TOOL = "pva_location_sets";
/** What each tool that makes something of a place asks a model for (ADR-0092). */
export const LOCATION_ROLES: Readonly<Record<string, ToolRoles>> = {
  [LOCATION_SET_TOOL]: { asks: { "from pictures": { role: "place-posed", files: { pictures: "source" } } }, picks: { how: "choice", runs: runsOnly(PLACE_MODELS.posed) } },
  [LOCATION_VIEWS_TOOL]: { asks: { "from a set's frames": { role: "place-seen", held: "the set's posed frames" } }, picks: { how: "choice", runs: runsOnly(PLACE_MODELS.seen) } },
  [LOCATION_SPLAT_TOOL]: { asks: { "from a set's frames, a draft or refined": { role: "place-as-splat", held: "the set's posed frames" } }, picks: { how: "choice", by: "quality", runs: runsOnly(PLACE_MODELS.draft, PLACE_MODELS.refined), needs: goAhead } },
  [LOCATION_MESH_TOOL]: { asks: { "from a set's splat": { role: "place-as-mesh", held: "the set's splat" } }, picks: { how: "choice", runs: runsOnly(PLACE_MODELS.mesh) } },
};

/** What a refined splat waits for, whoever chose it. */
function goAhead(model: Parameters<Runs>[0]): string | null {
  return model.id === PLACE_MODELS.refined ? "the set has a draft and the call says who approved the refining (approvedBy)" : null;
}

/** The unit that asks for a step, and whose ledger pays it: a film, or the episode a call names. */
const payerOf = ({ film, channel, series, episode }: { film?: string | undefined; channel?: string | undefined; series?: string | undefined; episode?: string | undefined }): AskingEpisode =>
  film === undefined ? { channel: channel!, series: series!, episode: episode! } : { channel: film, series: SELF, episode: SELF };

/** The model for a step of a set: what is chosen for the film, or for the episode that asks, or what the call names. */
export const placeModelOf = (libraryRoot: string, tool: string, { quality, ...asked }: { film?: string | undefined; channel?: string | undefined; series?: string | undefined; episode?: string | undefined; quality?: string | undefined }): Chosen =>
  placeModel(libraryRoot, tool, payerOf(asked), quality === undefined ? undefined : { from: "quality", model: PLACE_MODELS[quality as SplatQuality] });

function placeModel(libraryRoot: string, tool: string, unit: AskingEpisode, call?: { from: string; model: string }): Chosen {
  const { asks, picks } = LOCATION_ROLES[tool]!;
  const [ask] = Object.values(asks);
  return modelFor(libraryRoot, { role: ask!.role, unit, ...(call ? { call } : {}), ...(picks?.how === "choice" ? { runs: picks.runs } : {}) });
}

export const ATLAS_PROVIDER = "worldlabs-atlas";
/** Atlas's own limits: 1 to 64 pictures in a posing; about 1,500 target cameras in a render with eight context frames, refused there when too many. */
export const LOCATION_LIMITS = { pictures: POSED_PICTURES.max, views: 1500 } as const;
export const SPLAT_QUALITIES = ["draft", "refined"] as const;
export type SplatQuality = (typeof SPLAT_QUALITIES)[number];
export const VIEW_PATHS = ["orbit", "push", "cameras"] as const;
export const VIEW_SIZES = ATLAS_TARGET_SIZES.map(([width, height]) => `${width}x${height}`) as [string, ...string[]];

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PICTURE_TYPES: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

const HEARTBEAT_MS = 15_000;
const DEFAULT_SIZE = VIEW_SIZES[0];
const gridOf = (size: string) => size.split("x").map(Number) as [number, number];

const usd = (amount: number) => `$${Number(amount.toFixed(4))}`;
const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)}MB`;
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

// ── The operator's settings ─────────────────────────────────────────────────

/**
 * Under which terms a set may be used: World Labs' Terms of Service, as
 * dated 11.10.26. What was made through "Eligible Paid Access" (paid API
 * access among it) is the customer's, for any purpose; what was made through
 * "Low-Tier Access" (a free or Standard tier, a trial, promotional credits)
 * stays World Labs', licensed for personal, non-commercial use, and stays so
 * after an upgrade. The API does not say which a key's usage was, so the
 * operator states it, and an unstated plan is treated as the stricter one.
 * The studio writes this down; it does not judge it.
 */
export function licenceOf(settings: AtlasSettings): Record<string, unknown> {
  const paid = settings.plan === "paid";
  return {
    version: 1,
    provider: "World Labs Atlas",
    plan: settings.plan ?? "unstated",
    access: paid ? "Eligible Paid Access" : "Low-Tier Access",
    statedBy: settings.plan ? `the operator, in ${ATLAS_SETTINGS_RELATIVE}` : null,
    commercialUse: paid,
    basis: paid
      ? "Terms of Service 2.3(b): the customer owns Outputs generated through Eligible Paid Access and may use them for any purpose, including Commercial Purposes, subject to the Terms (1.12 for API access)."
      : settings.plan === "free"
        ? "Terms of Service 2.3(a): World Labs retains all rights in Output generated through Low-Tier Access and licenses it solely for personal, Non-Commercial Use. 2.3(c): this holds even after an upgrade."
        : `No plan was stated (${ATLAS_SETTINGS_RELATIVE}, "plan"): treated as Low-Tier Access, not for commercial use, until it is.`,
    inputs: paid
      ? "2.6: World Labs may use what is uploaded and generated to improve its services and train models; the account can opt out (Settings → General, \"Use my data to improve models\"), from then on."
      : "2.6: for Low-Tier Access the licence to use what is uploaded and generated, training included, is irrevocable and has no opt-out.",
    obligations: "2.7: do not misrepresent how an Output was made; identify World Labs as the service provider on its reasonable request; leave provenance data in place. 1.10(d): Outputs may not be used to train or build a competing model.",
    terms: "https://docs.atlas.worldlabs.ai/terms-of-service",
    termsDated: "11.10.26",
    note: "A summary by the studio, not legal advice: read the Terms, and any Order Form, before a set or anything made from it is published.",
  };
}

const licenceLine = (settings: AtlasSettings) => settings.plan === "paid"
  ? "licence: paid access, as the operator states it — yours to use, commercially too, under World Labs' Terms (licence.json)"
  : `⚠️ licence: ${settings.plan === "free" ? "free or trial access" : `no plan stated in ${ATLAS_SETTINGS_RELATIVE}`} — personal, non-commercial use only, and it stays so (licence.json)`;

// ── A set on disk ───────────────────────────────────────────────────────────

interface SetPlace {
  libraryRoot: string;
  /** The folder of the film; or of the channel or the series whose place it is. */
  levelDir: string;
  /** Absolute. */
  dir: string;
  /** Relative to that folder, as it is shown. */
  shown: string;
  /** Whose ledger pays. */
  payer: AskingEpisode;
  /** What `payer` is called by in a call. */
  names: string;
  /** The set, as far as its jobs go; of a film's, once the step is known. */
  at: PlaceSetAt;
  /** The same, of a place of a channel or of a series, and of no film's. */
  shared?: PlaceSetAt;
}

function setPlace(libraryRoot: string, film: string, location: string, set: string): SetPlace {
  for (const [what, value] of [["film", film], ["location", location], ["set", set]] as const) {
    if (!NAME.test(value)) throw new Error(`${what} is a slug: lower-case letters, digits, underscores and hyphens (max 64), not "${value}"`);
  }
  if (projectKind(libraryRoot, film) !== "film") throw new Error(`${film} is not a film: a location's set belongs to a film (library/${film}/film.yaml). Create one with pva_create_film`);
  const filmDir = channelPath(libraryRoot, film);
  const shown = `locations/${location}/sets/${set}`;
  return { libraryRoot, levelDir: filmDir, dir: join(filmDir, shown), shown, payer: payerOf({ film }), names: "film", at: { libraryRoot, owner: [film], levelDir: filmDir, location, set, shown } };
}

/** What a call names a place's set by: a film's, or the episode that asks for one of a place it sees. */
interface AskedSet { film?: string | undefined; channel?: string | undefined; series?: string | undefined; episode?: string | undefined; location: string; set: string; /** What cannot be read of its jobs is to be let go: it stops nothing here. */ free?: boolean | undefined }

/** The set of `location` in the channel or the series `owner`. */
const sharedSet = (libraryRoot: string, owner: Owner, location: string, set: string): PlaceSetAt => ({
  libraryRoot, owner, levelDir: ownerDir(libraryRoot, owner), location, set, shown: `${LOCATIONS_DIR}/${location}/sets/${set}`,
});

const sharedPlace = (at: PlaceSetAt, payer: AskingEpisode): SetPlace => ({
  libraryRoot: at.libraryRoot, levelDir: at.levelDir, dir: placeSetPath(at.libraryRoot, { channel: at.owner[0], ...(at.owner.length === 2 ? { series: at.owner[1] } : {}) }, at.location, at.set), shown: at.shown,
  payer, names: "channel, series, episode", at, shared: at,
});

/** The episode a call names: there, whole, and no film's. */
function askingEpisode(libraryRoot: string, { film, channel, series, episode }: Omit<AskedSet, "location" | "set">): AskingEpisode {
  if (film !== undefined) throw new Error("name the film, or the episode that asks (channel, series and episode), and not both");
  if (channel === undefined || series === undefined || episode === undefined) {
    throw new Error("whose place is it? Give `film` for a film's; for one of a channel or of a series, give `channel`, `series` and `episode`: the episode that asks for it, which pays on its own ledger");
  }
  if (![channel, series, episode].every(isLevelName)) throw new Error("channel, series and episode are the names of an episode, each one folder's");
  if (projectKind(libraryRoot, channel) === "film") throw new Error(`${channel} is a film: name it by \`film\``);
  if (!lstatSync(episodePath(libraryRoot, channel, series, episode), { throwIfNoEntry: false })) throw new Error(`there is no episode ${channel}/${series}/${episode}: the one that asks for a set pays it, so it has to be there`);
  return { channel, series, episode };
}

/** The set a call is for: of the film's place; or of the place that the episode's series means by that id, its own before its channel's (ADR-0133). */
async function setAsked(libraryRoot: string, asked: AskedSet): Promise<SetPlace> {
  const { film, location, set } = asked;
  if (film !== undefined && asked.channel === undefined && asked.series === undefined && asked.episode === undefined) return setPlace(libraryRoot, film, location, set);
  const payer = askingEpisode(libraryRoot, asked);
  const { channel, series } = payer;
  const own = await readPlace(libraryRoot, [channel, series], location);
  // What is made goes in one place's folder, and is paid: not in the channel's while the series has one that a person is about to mend.
  if (own?.state === "broken") throw new Error(`${channel}/${series} has a place "${location}" of its own that cannot be used (${own.problems.map((p) => `${p.path} ${p.message}`).slice(0, 3).join("; ").replace(/\s+/g, " ")}): mend it, or take it away, before a set is made`);
  const found = await findPlace(libraryRoot, { channel, series }, location);
  if ("missing" in found) throw new Error(found.missing);
  if (found.owner.length === 2) {
    // The series was given a place of its own while a job of this episode was under way for the channel's: that one is collected first.
    const above = sharedSet(libraryRoot, [channel], location, set);
    const job = await placeJob(above).catch((error: unknown) => { if (asked.free && error instanceof NotOne) return "unread" as const; throw error; });
    if (job === "unread" || (job && !job.over && (await whoseJob(libraryRoot, payer, job)).is === "ours")) return sharedPlace(above, payer);
  }
  return sharedPlace(sharedSet(libraryRoot, found.owner, location, set), payer);
}

/** The mesh of a set, for whoever stages in it (pva_stage_shot): of the place an episode sees, or of a film's. */
export async function setMesh(libraryRoot: string, unit: AskingEpisode, { location, set, mesh }: { location: string; set: string; mesh?: string | undefined }): Promise<{ file: string; shown: string; of: string }> {
  const { channel, series } = unit;
  const found = await findPlace(libraryRoot, { channel, series }, location);
  if ("missing" in found) throw new Error(found.missing);
  const at = sharedSet(libraryRoot, found.owner, location, set);
  const { dir } = sharedPlace(at, unit);
  const named = mesh ?? (lstatSync(join(dir, "refined.glb"), { throwIfNoEntry: false }) ? "refined" : "draft");
  if (!NAME.test(named)) throw new Error("locationSet: mesh is lower-case letters, digits, underscores and hyphens (max 64)");
  const file = heldBelow(at.levelDir, join(dir, `${named}.glb`));
  if (!existsSync(file) || !statSync(file).isFile()) {
    throw new Error(`the place ${location} of ${ownerLabel(at.owner)} has no ${at.shown}/${named}.glb: make the set's mesh with pva_location_mesh { channel: "${channel}", series: "${series}", episode: "${unit.episode}", location: "${location}", set: "${set}" }`);
  }
  return { file, shown: `${at.shown}/${named}.glb`, of: ownerLabel(at.owner) };
}

const inLevel = inSet;

/** Put files in the set, or none: each by its own place, looked at as it is now. */
async function putInSet(place: SetPlace, files: readonly Output[], options: { by: ChangeBy; rescue?: boolean }): Promise<void> {
  let error: unknown;
  try {
    if (place.shared) for (const file of files) heldBelow(place.levelDir, file.path);
  } catch (caught) {
    error = caught;
  }
  if (error !== undefined) throw options.rescue === false ? error : await keptElsewhere(place.levelDir, files, options.by, error);
  await putInUnit(place.libraryRoot, place.levelDir, files, options);
}

function requireRecord(place: SetPlace): LocationSetRecord {
  const record = readSetRecord(place);
  if (!record?.posed) throw new Error(`${place.shown} has no posed frames yet: start it with ${LOCATION_SET_TOOL} { ${place.names}, location, set, pictures }`);
  return record;
}

/** Put one step's files in the set, and then its result in the set's record. */
async function keepStep(ctx: StepContext, files: readonly Output[], started: LocationSetRecord, change: (record: LocationSetRecord) => void): Promise<void> {
  await putInSet(ctx.place, files, { by: ctx.by });
  await changeSetRecord(ctx.place, started, change);
}

/** A picture's size from its first bytes: PNG and JPEG. null for anything else. */
export function pictureSize(bytes: Uint8Array): { width: number; height: number } | null {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.length >= 24 && data.readUInt32BE(0) === 0x89504e47) return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  for (let at = 2; at + 9 < data.length;) {
    if (data[at] !== 0xff) return null;
    const marker = data[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: data.readUInt16BE(at + 5), width: data.readUInt16BE(at + 7) };
    at += 2 + data.readUInt16BE(at + 2);
  }
  return null;
}

// ── A paid step ─────────────────────────────────────────────────────────────

export interface LocationToolDeps {
  /** In tests: a client that talks to a fake. */
  client?: (options: Pick<AtlasClientOptions, "onEvent">) => AtlasClient;
}

interface StepContext {
  libraryRoot: string;
  /** The model this step asks, and why it. */
  chosen: Chosen;
  place: SetPlace;
  settings: AtlasSettings;
  /** The run: everything a call keeps, whenever it does, is one step in the history. */
  by: ChangeBy;
  client: () => AtlasClient;
  /** Whether the client asked for something again, since this was last put back: the answer before was no answer. */
  retried: { is: boolean };
  /** The job the set, or a film's step, has, which this call goes on with; and whether that is this call's still. */
  going: PlaceJob | null;
  stillHeld: () => Promise<boolean>;
  /** What of the job's money or its note could not be closed: said with the result. */
  left: string | null;
  /** What was found open for the set before, and stays: said with the result. */
  notices: readonly string[];
  signal: AbortSignal | undefined;
  say: (text: string) => void;
}

interface Step {
  /** The step's name in the set: one job of it can be pending. */
  step: string;
  task: AtlasTask;
  capability: "world.reconstruct" | "world.mesh" | "world.render";
  purpose: string;
  price: AtlasEstimate;
  /** What decides the result, as the caller asked for it: two calls that differ here are two jobs. */
  asked: unknown;
  /** The request's body. What it needs uploaded is uploaded here: free, and before anything is sent. */
  prepare: (client: AtlasClient) => Promise<Record<string, unknown>>;
  /** Done once Atlas has the job, before its note is written. */
  accepted?: () => Promise<void>;
}

const priceText = (price: AtlasEstimate) => price.priced
  ? `~${usd(price.usd)} (${price.credits} credits, ${price.basis === "operator" ? "the operator's price" : "published"})`
  : "no price known";

interface StepDone {
  run: TaskRun;
  request: Record<string, unknown>;
  resumed: boolean;
  /** Atlas had made it before it was asked for now, and nothing was paid for it. */
  isPaidBefore?: boolean;
  /** Call when what the job made is on disk and in the set's record: only then is its note dropped. */
  collected: () => Promise<void>;
}

/** A job that ended there, or that Atlas was asked to stop, is not one to take up again. */
const over = (e: unknown): boolean => e instanceof AtlasOperationError || (e instanceof AtlasCancelledError && e.cancelledThere);

/** What an error of a step says besides: where a price goes, what the account lacks. */
function saidOf(e: unknown, step: Step, accepted: boolean): unknown {
  if ((e as { code?: string }).code === "BUDGET_UNPRICED") {
    return new Error(
      `${(e as Error).message}. Atlas publishes no price for ${step.price.key}: read it on the account's rate card (atlas.worldlabs.ai, Settings → Developer Platform) and write it, in credits, ` +
        `in library/${ATLAS_SETTINGS_RELATIVE} as { "credits": { "${step.price.key}": <credits> } } (1,000 credits to the dollar)`,
    );
  }
  if (e instanceof AtlasHttpError && e.unpaid) e.message += `. The account is out of credits or at a spend limit (${e.providerCode ?? "402"}): add credits or raise the limit at atlas.worldlabs.ai, then call this tool again unchanged`;
  if (e instanceof AtlasHttpError && e.status === 403 && !accepted) e.message += `. A key needs ${KEY_SCOPES.join(", ")} for this`;
  return e;
}

/** How long a request that may have been lost on its way is sent again under its name. How long Atlas remembers a name is not in its documentation: past this, a repeat could begin a second job. */
const SENT_AGAIN_FOR_MS = 24 * 60 * 60_000;

/** What Atlas answered a new request with had been made before: it is collected, and not paid for. */
class MadeBefore extends Error {
  constructor(readonly run: TaskRun) {
    super("its answer was a job that had been made before, and was not paid for again");
  }
}
/**
 * Reserve, submit, wait, settle; or, when the step has a job noted, go on with
 * that one and reserve nothing more. One road for a film's set and for a
 * place's, which any episode may ask for (ADR-0137, ADR-0138).
 *
 * The note of a job is written before its request leaves, with the request beside
 * it. So a call that finds a note never prepares another request: it waits for
 * the job, or sends that same request again under its name, on the reservation it
 * has. The note outlives the wait: it goes by `collected`, once the files are
 * kept, so that a download that fails is one more call and not one more payment.
 *
 * A caller who gives up stops the waiting, not the job: stopping a job is asked
 * for by name (pva_location_sets { cancel }).
 *
 * It is called while the set, or the film's step, is held (`onlyOneAtTheSet`),
 * and another episode's job was refused before (`begin`).
 */
async function paidStep(ctx: StepContext, step: Step): Promise<StepDone> {
  const { place } = ctx;
  const { at } = place;
  let found = ctx.going;
  if (!place.shared && at.step !== step.step) throw new Error(`${place.shown} was given another splat while this call began, so what it is to make changed: call again. Nothing was submitted`);
  for (const name of ["set.json", "licence.json", "provenance", "posed", "views"]) inLevel(place, join(place.dir, name));
  const notes = notesOf(at);
  const asked = sha256(JSON.stringify(step.asked));
  const wait = { maxWaitMs: ctx.settings.maxWaitMinutes * 60_000, ...(ctx.signal ? { signal: ctx.signal } : {}) };
  const isFree = (e: unknown): boolean => e instanceof AtlasOperationError && e.state === "failed" && FAILED_RUNS_FREE.includes(step.task);
  const again = `call this tool again with the same arguments, for ${labelOf(place.payer)}, to go on with it without paying twice, or stop it with ${LOCATION_SETS_TOOL} { cancel }`;
  const kept = (e: unknown): unknown => {
    if (e instanceof Error) e.message += `. The job of ${nameOf(at)} is noted: ${again}`;
    return e;
  };
  /** The job as it is noted, once it is. */
  let job = found;
  /** Mark a job over, and let it go: what is left of it is said. */
  const end = async (spent: boolean): Promise<void> => {
    if (!job) return;
    const over = { ...job, over: { spent } };
    ctx.left = await notes.write(over).then(/* also when the note is gone: its money is then closed, if it is open */ () => letGo(at, place.payer, over, ctx.chosen.binding), (error: Error) => `the note of the job ${job!.step} could not be closed: ${error.message}. The next asking of ${labelOf(place.payer)} goes on with it, at no new charge`);
  };
  /** What an error says besides, when the job's money or its note is not closed. */
  const alsoLeft = <E>(e: E): E => {
    if (e instanceof Error && ctx.left) e.message += `. ⚠️ ${ctx.left}`;
    return e;
  };
  /** Its files are kept: that is written first, so that the note of a call which lost the set meanwhile is known for what it is. */
  const collected = async (spent = true): Promise<void> => {
    if (job) await countMade(at, step.step, job.key);
    await end(spent);
  };

  /** Too long ago for its request to be sent again under the same name. */
  const isOld = found !== null && !(Date.now() - Date.parse(found.startedAt) <= SENT_AGAIN_FOR_MS);
  if (found && (found.step !== step.step || found.asked !== asked || isOld) && wasNeverSent(at, found)) {
    // Noted by a call that ended before it sent anything: it is in nobody's way.
    const left = await letGo(at, place.payer, { ...found, over: { spent: false } }, ctx.chosen.binding);
    if (left) throw new Error(`${left}. Nothing was submitted`);
    found = job = null;
  }
  if (found && (found.step !== step.step || found.asked !== asked)) {
    throw new Error(
      `${nameOf(at)} has a job under way (${found.step}, begun ${found.startedAt}), and it was asked for something else: a ${place.shared ? "set" : "step"} has one at a time. ` +
        `Call the tool of that step with the arguments it was started with to collect it, or stop it with ${LOCATION_SETS_TOOL} { cancel }: nothing was submitted now`,
    );
  }
  const whose = found && await whoseJob(ctx.libraryRoot, place.payer, found);
  if (found && !found.operationId && isOld) {
    throw new Error(`whether Atlas has the job of ${nameOf(at)} (${found.step}, begun ${found.startedAt}) was never heard, and it is too long ago to ask again under the same name: look at the project's jobs at atlas.worldlabs.ai, and then give it up with ${LOCATION_SETS_TOOL} { cancel: { …, giveUp: true } }. Nothing was submitted now`);
  }
  // Nothing is asked of Atlas, a job that was noted and not heard of among it, while what it costs or what may be spent cannot be read.
  if (!found?.operationId) {
    if (ctx.settings.unusable) throw new Error(`${ctx.settings.unusable}. What a step costs is not known until the operator mends it: nothing was submitted or reserved`);
    await budgetToBeRead({ libraryRoot: ctx.libraryRoot, ...place.payer });
  }

  /** What is noted once Atlas has the job. Not written, the note still has the request: sent again under its name, Atlas answers with this job. */
  const taken = async (operationId: string) => {
    job = { ...job!, operationId };
    await Promise.all([notes.write(job), knowAnswered(at, job.key)]).catch((error: unknown) => ctx.say(`Atlas has the job (operation ${operationId}), but its note does not say so yet: ${error instanceof Error ? error.message : String(error)}`));
    await step.accepted?.();
  };

  if (found && (found.operationId || (whose?.is === "ours" && whose.paid))) {
    // Of a job that Atlas has, it is only told how it was made.
    const request = await requestOf(at, found).catch((error: unknown) => { if (found.operationId) return {}; throw error; });
    ctx.say(found.operationId
      ? `Taking up Atlas operation ${found.operationId} again (${step.step}, begun ${found.startedAt}): nothing is submitted, nothing more is reserved`
      : `Asking Atlas again, under the same name, for the job begun ${found.startedAt} (${step.step}), whose answer was not heard: it is one job, and nothing more is reserved`);
    try {
      if (!found.operationId && !(await notes.sending(found, await ctx.stillHeld()) && await ctx.stillHeld())) throw new Error(`the set was taken by another call while this one was held up: ${nameOf(at)}. Nothing was submitted by this one`);
      const run = found.operationId
        ? await ctx.client().resume(found.task, found.operationId, wait)
        : await ctx.client().run(found.task, request, { ...wait, idempotencyKey: found.key, onSubmitted: ({ id }) => taken(id) });
      return { run, request, resumed: true, collected: () => collected() };
    } catch (e) {
      if (!over(e)) throw kept(saidOf(e, step, true));
      await countEnded(at, step.step);
      await end(!isFree(e));
      throw alsoLeft(e);
    }
  }

  await notes.ask();
  let request: Record<string, unknown> = found ? await requestOf(at, found) : {};
  const known = await knownOf(at, step.step);
  let accepted = false;
  /** Set when the job is over with nothing made: whether its money stays spent. Its note goes once the ledger says so. */
  let spent: boolean | null = null;
  /** Set when the call lost the set once its job was noted: nothing more is done with either. */
  let isLeft = false;
  try {
    // What is made is put in the folder of the channel or the series: that something can be is proven before anything is paid, as it is of the episode.
    const run = await withStagingTaken([place.levelDir], () => paidCall<TaskRun>(
      { libraryRoot: ctx.libraryRoot, ...place.payer },
      {
        capability: step.capability, provider: ATLAS_PROVIDER, model: `${ATLAS_PROVIDER}/${step.price.key}`, purpose: step.purpose, binding: ctx.chosen.binding, detail: known.detail,
        estimate: { estimate: { currency: "USD", micros: toMicros(step.price.usd) }, priced: step.price.priced, profile: `${ATLAS_PROVIDER}/${step.price.key}` },
      },
      async (spend) => {
        let isSent = false;
        /** Whether what Atlas answered with had ended before it was asked for now. */
        let isEarlier = false;
        try {
          if (!found) request = await step.prepare(ctx.client());
          ctx.say(`Submitting ${step.purpose} to Atlas (tasks:${step.task}, ${priceText(step.price)})…`);
          const asking = {
            version: 1 as const, step: step.step, task: step.task, asked, by: place.payer, reserveId: spend.reserveId, purpose: step.purpose, price: step.price,
            key: found?.key ?? `sergio-${sha256(`${idOf(at)}/${step.step}/${asked}/${known.ended}/${sha256(JSON.stringify(request))}`).slice(0, 40)}`,
            startedAt: found?.startedAt ?? new Date().toISOString(), mark: known.mark, madeBefore: known.made, operationId: null, over: null,
          };
          // Uploads take a while, and a process may be stopped for longer: whether the set is this call's still, and has not what is asked for, is looked at again.
          if (!(await ctx.stillHeld())) throw new Error(`another call came to be at work on ${nameOf(at)} while this one was held up. Nothing was submitted: look at the set again`);
          job = await notes.begin(asking, request, found, () => {
            const record = readSetRecord(place);
            if (!record && step.step !== "pose") throw new Error(`${place.shown} was moved or taken away while this call was held up. Nothing was submitted`);
            if (!found && madeIn(place, record, step.step)) throw new Error(`${nameOf(at)} was given what this step makes while this call was held up. Nothing was submitted`);
          });
          // The last moment nothing has been sent. A process stopped as the note took its name may have lost the set meanwhile, and then another may have taken the note up,
          // and be waiting for its job: this one is as a call that ended there. It leaves the note and the money as they are, for the next asking.
          const isHeld = await ctx.stillHeld();
          if (isHeld && ctx.signal?.aborted) {
            if (!found) await dropPlaceJob(at, job);
            throw new Error("interrupted before anything was sent to Atlas: nothing was submitted or spent");
          }
          // Said just before the request leaves, and only while the job is noted still: what is not said was never sent.
          // And looked at once more after: stopped in that writing, the call may have lost the set, and its job been let go as one that was never sent.
          if (!(await notes.sending(job, isHeld) && await ctx.stillHeld())) {
            isLeft = true;
            spend.keepOpen();
            throw new Error(`the set was taken by another call while this one was held up: ${nameOf(at)}. Nothing was submitted by this one. If the job it noted is there still, the next asking of ${labelOf(place.payer)} goes on with it`);
          }
          ctx.retried.is = false;
          isSent = true;
          spend.sending();
          const done = await ctx.client().run(step.task, request, {
            ...wait, idempotencyKey: job.key,
            onSubmitted: async (operation) => {
              accepted = true;
              // An answer that had ended already is of an earlier asking when this machine knows that Atlas had a job by this name, and it was asked for once now. By nothing
              // else, the provider's clock least: what is not known to be earlier is this asking's own, and is paid.
              isEarlier = operation.done && !found && !ctx.retried.is && known.hadAnswered(asking.key);
              await taken(operation.id);
            },
          });
          if (isEarlier) {
            spend.refused();
            throw new MadeBefore(done);
          }
          return { value: done, made: done.operation.response, sent: request, cost: null, providerRequestId: done.operation.id };
        } catch (e) {
          if (e instanceof MadeBefore) throw e;
          // Turned away at its first asking: nothing runs. Asked before (by a job taken over, or again after an answer that was lost), it may be running, and its note and its money stay.
          if (isSent && !accepted && !found && !ctx.retried.is && (e instanceof AtlasValidationError || (e instanceof AtlasHttpError && e.notAccepted))) spent = false;
          if (over(e)) {
            spent = !(isEarlier || isFree(e));
            if (isEarlier && e instanceof Error) e.message += `. That job had ended before it was asked for now: nothing was paid. The step, asked for again, is a new job`;
            await countEnded(at, step.step);
          }
          if (spent === false) spend.refused();
          throw e;
        }
      },
    ));
    return { run, request, resumed: false, collected: () => collected() };
  } catch (e) {
    if (e instanceof MadeBefore) return { run: e.run, request, resumed: true, isPaidBefore: true, collected: () => collected(false) };
    if (isLeft) throw e;
    if (spent !== null) await end(spent);
    const said = saidOf(e, step, accepted);
    throw said === e && spent === null && await placeJob(at).catch(() => null) ? kept(e) : alsoLeft(said);
  }
}

/**
 * What a call finds at a set, or at a film's step, before it does anything: a job that is
 * over, or never was sent, is let go, and money that a call of this asker set aside and never used is given
 * back; a job that another episode began is that one's to collect, and the call
 * is told so. Answers the job this call goes on with.
 */
async function begin(place: SetPlace, say: (text: string) => void): Promise<PlaceJob | null> {
  const { at } = place;
  await takeOldNote(at, place.payer);
  const job = await placeJob(at);
  const open = await releaseUnsent(at, place.payer, job);
  if (open) say(`⚠️ ${open}`);
  if (!job) return null;
  const { is } = job.over ? { is: "ours" } : await whoseJob(place.libraryRoot, place.payer, job);
  // One that was never sent is let go by whoever asks, but by its own asker, who goes on with it on the money set aside: unless its request is not there, or the step was made since.
  const isUnsent = !job.over && wasNeverSent(at, job);
  const isToGo = isUnsent && (is !== "ours" || passedBy(at, job) || await requestOf(at, job).then(() => false, () => true));
  if (isToGo && is !== "ours") say(`⚠️ a job ${job.step} that a call of ${labelOf(job.by)} noted was never sent: what was set aside for it is given back`);
  const over = job.over ?? (isToGo ? { spent: false } : !isUnsent && passedBy(at, job) ? { spent: true } : null);
  if (over) {
    if (!job.over && !isToGo) say(`⚠️ the job ${job.step} that a call of ${labelOf(job.by)} noted was passed by, the step was made without it: what was set aside for it stays counted as spent, since a job may run for it`);
    const left = await letGo(at, place.payer, { ...job, over });
    if (left) throw new Error(`the last job of ${nameOf(at)} (${job.step}) is over, and ${left}. Nothing was submitted or reserved`);
    return null;
  }
  if (is !== "theirs") return job;
  throw new Error(
    `${nameOf(at)} has a job under way (${job.step}, begun ${job.startedAt}) that the episode ${labelOf(job.by)} asked for, and pays: a set has one at a time, whoever asks. ` +
      `${labelOf(job.by)} collects it, and then what it made is there for every episode. Nothing was submitted or reserved for ${labelOf(place.payer)}`,
  );
}

/** Do a call's work at a set while no other call is at it; of a film's set, at the step it makes. */
async function onlyOneAtTheSet<T>(libraryRoot: string, asked: AskedSet, step: string | null, work: (held: () => Promise<boolean>) => Promise<T>): Promise<T> {
  // Held by the names of a call: whichever of the two places of one id is meant, the two are refused beside each other. Which is meant may change until the set is held, and a job of the channel's place is collected by a call that means the series'.
  const held = new Error("held");
  try {
    return await withNameHeld(libraryRoot, setHold(libraryRoot, asked, step), work, () => held);
  } catch (error) {
    if (error !== held) throw error;
  }
  // Whose job is noted, once one is: who began it, which need not be who is at it. What is wrong with this one is said as it would be with the set free.
  const { at, shared } = atStep(await setAsked(libraryRoot, asked), step);
  const job = await placeJob(at).catch(() => null);
  const noted = job && !job.over ? ` (a job is noted there${shared ? ` for the episode ${labelOf(job.by)}` : ""}: ${job.step}, begun ${job.startedAt})` : "";
  throw new Error(shared
    ? `another call is at work on the set ${asked.set} of ${asked.location} now${noted}: a set has one job at a time, whoever asks. Wait for it, and look again (${LOCATION_SETS_TOOL}): what it makes is there for every episode. Nothing was submitted or reserved`
    : `another call is at work on this step of ${at.shown} now${noted}: a step has one job at a time. Wait for it, and look again (${LOCATION_SETS_TOOL}). Nothing was submitted or reserved`);
}

/** A film's set, at one of its steps; a place's is one whatever the step. */
const atStep = (place: SetPlace, step: string | null | undefined): SetPlace => (place.shared || !step ? place : { ...place, at: { ...place.at, step } });

/** Whether what is done now is a person's run, and not the agent's call. */
const isPersons = (): boolean => runBy().origin === "human";

/** What is said to who would close what another is at. */
const isBusy = (what: string): string => `somebody is at ${what} now: a call that waits for it, or another who closes it. Nothing was changed: look again, and if it is a call, end that call first`;

/** Do `work` while no call is at the set, or at the film's step; `otherwise` when one is. */
function aloneAt<T>({ at, payer }: SetPlace, work: () => Promise<T>, otherwise: () => Promise<T>): Promise<T> {
  const held = new Error("held");
  return withNameHeld(at.libraryRoot, setHold(at.libraryRoot, { channel: payer.channel, location: at.location, set: at.set }, at.step ?? null), work, () => held).catch((error: unknown) => (error === held ? otherwise() : Promise.reject(error)));
}

/**
 * Let a set go whose job cannot be told, since its note, or what is known beside
 * it, cannot be read: a person's alone, who looked at the provider's own list.
 * Whether a job runs is then not known, so no money is given back. A note that can
 * be read, beside what cannot, stays. Looked at again with the set held: what is there then is what is let go.
 */
async function freeUnread(place: SetPlace, step: string | undefined): Promise<string> {
  const all = place.shared ? [place] : stepsNoted(place.at, true).filter((one) => step === undefined || one === step).map((one) => atStep(place, one));
  const found: string[] = [];
  for (const one of all) {
    const { at, payer } = one;
    if (!(await unreadOf(at, payer))) continue;
    if (!isPersons()) throw new Error(`the job of ${nameOf(at)} cannot be read, and only a person lets it go: whether one runs at Atlas is not known, and its step may be paid again. Ask them to look at atlas.worldlabs.ai, and to run ${LOCATION_SETS_TOOL} with the same { cancel: { …, free: true } } from the application. Nothing was changed`);
    await aloneAt(one, async () => {
      const unread = await unreadOf(at, payer);
      if (!unread) return;
      // One that can be read stays as it is: it is collected, stopped or given up.
      const job = unread.note ? null : await placeJob(at);
      await takeUnread(at, unread);
      found.push(`🛑 ${nameOf(at)} is let go on a person's word, and Atlas was not asked: ${Object.values(unread).join("; ")}. ` +
        (job && !job.over ? `Its job ${job.step} is noted still, for ${labelOf(job.by)}: collect it with the step's tool, or stop it` : "Whatever was set aside for its job stays counted on the ledger of whoever asked for it"));
    }, () => Promise.reject(new Error(isBusy(nameOf(at)))));
  }
  const { at } = place;
  if (found.length === 0 && !(place.shared ? await placeJob(at) : stepsNoted(at).some((one) => step === undefined || one === step))) throw new Error(`no job is noted of ${at.shown}${step ? ` (${step})` : ""}, so there is nothing to let go`);
  if (found.length === 0) throw new Error(`what is noted of the jobs of ${place.at.shown}${step ? ` (${step})` : ""} can be read, so nothing is let go: stop its job with { cancel: { …, step } }, or give it up with { cancel: { …, step, giveUp: true } }`);
  return found.join("\n");
}

/**
 * Stop a job of a set, for the film or the episode that asked for it. The note goes
 * only once the job is over: while it runs, another would be a second one.
 */
async function stopJob(place: SetPlace, { step, giveUp }: { step?: string | undefined; giveUp?: boolean | undefined }, atlas: () => AtlasClient, signal: AbortSignal | undefined): Promise<string> {
  const { at } = place;
  await takeOldNote(at, place.payer);
  if (step === undefined) throw new Error(`which job of ${place.at.shown}? Give its \`step\`, as listed`);
  const job = await placeJob(at);
  if (!job || job.over || job.step !== step) throw new Error(`${nameOf(at)} has no job named ${step}: ${job && !job.over ? `its job is ${job.step}` : place.shared ? "it has none" : `its jobs are ${stepsNoted(at).join(", ") || "none"}`}`);
  const { is } = await whoseJob(at.libraryRoot, place.payer, job);
  /** Where its price stays; of a job whose episode was deleted, nowhere. */
  const stays = is === "nobodys" ? `No ledger has its price: ${labelOf(job.by)}, which asked for it, is gone` : `Its price stays on the ledger of ${labelOf(place.payer)} (${priceText(job.price)})`;
  if (is === "theirs") throw new Error(`the job ${job.step} of ${nameOf(at)} was asked for by ${labelOf(job.by)}, which pays it: that episode stops it, and ${labelOf(place.payer)} does not. Nothing was asked of Atlas`);
  /** The money of a job stopped by its asker stays counted at its price: what Atlas charged is not said, but of a run that failed and is free. Counted as ended, the step asked for again is a new job. */
  const forget = async (spent = true, closed?: string) => {
    const ended = { ...job, over: { spent, ...(closed ? { closed } : {}) } };
    await countEnded(at, job.step);
    await notesOf(at).write(ended);
    const left = await letGo(at, place.payer, ended);
    return left ? `. ⚠️ ${left}` : "";
  };
  // While a call waits for the job, its note is that call's.
  const alone = <T>(work: () => Promise<T>, otherwise: () => Promise<T>): Promise<T> => aloneAt(place, work, otherwise);
  if (wasNeverSent(at, job)) {
    return alone(async () => {
      const left = await letGo(at, place.payer, { ...job, over: { spent: false } });
      return `🛑 the job ${job.step} of ${nameOf(at)} was noted and never sent: it is let go, and what was set aside for it is given back to ${labelOf(place.payer)}${left ? `. ⚠️ ${left}` : ""}`;
    }, () => Promise.reject(new Error(isBusy(`the job ${job.step} of ${nameOf(at)}`))));
  }
  if (giveUp) {
    return alone(async () => {
      const left = await forget(true, `given up on ${isPersons() ? "a person's" : "the agent's"} word: its provider was not asked`);
      return `🛑 the job ${job.step} of ${nameOf(at)}${job.operationId ? ` (Atlas operation ${job.operationId})` : ""} is given up${isPersons() ? " on a person's word" : ""}, and Atlas was not asked: whether it ended is not known. ${stays}; the step, asked for again, is a new job and a new payment${left}`;
    }, () => Promise.reject(new Error(isBusy(`the job ${job.step} of ${nameOf(at)}`))));
  }
  const { operationId } = job;
  if (!operationId) throw new Error(`whether Atlas has the job ${job.step} of ${nameOf(at)} was not heard, so there is nothing to stop yet: call the step's tool again with the same arguments, which asks under the same name and pays nothing more; or forget it with { cancel: { …, giveUp: true } }`);
  let after;
  try {
    after = await atlas().cancelOperation(operationId, { reason: "stopped from the studio" }, signal);
  } catch (e) {
    if (!(e instanceof AtlasHttpError && e.refused)) {
      if (e instanceof Error) e.message += `. Whether Atlas heard it is not known. Nothing was changed here: ask again, or give it up with { cancel: { …, giveUp: true } }`;
      throw e;
    }
    return `⚠️ Atlas would not stop ${operationId} (${nameOf(at)}, ${job.step}; HTTP ${e.status}${e.status === 403 ? ": the key lacks operations.cancel" : ""}): it may be running, so the set keeps it. Call the step's tool again to collect it, or forget it with { cancel: { …, giveUp: true } }`;
  }
  if (after.state === "succeeded") return `ℹ️ ${operationId} (${nameOf(at)}, ${job.step}) had already finished: call the step's tool again with the same arguments to collect it, at no new charge`;
  if (!after.done) return `🛑 asked Atlas to stop ${operationId} (${nameOf(at)}, ${job.step}): it is ${after.state} still. The set takes no other job until it has ended: ask again, or call the step's tool, which sees it end`;
  return alone(async () => {
    const left = await forget(!(after.state === "failed" && FAILED_RUNS_FREE.includes(job.task)));
    return `🛑 Atlas stopped ${operationId} (${nameOf(at)}, ${job.step}). It stays on the ledger of ${labelOf(place.payer)} at ${priceText(job.price)}; what Atlas charged for it, if anything, is on the account's Usage page${left}`;
  }, async () => `🛑 Atlas stopped ${operationId} (${nameOf(at)}, ${job.step}): whoever is at it, a call that waits for it or another who stops it, closes it`);
}

/** By where the channel's folder really is: it may have two names. */
function setHold(libraryRoot: string, { film, channel, location, set }: Omit<AskedSet, "series" | "episode">, step: string | null): string {
  let of = String(film ?? channel);
  try {
    if (isLevelName(of)) of = realpathSync(channelPath(libraryRoot, of));
  } catch { /* it is not there: the call says so */ }
  return `${step === null ? "" : `the step ${step} of `}the set ${set} of the place ${location} in ${of}`;
}

/** What a set's licence.json says, in words; one that cannot be read is said, and is nobody's reason to fail. */
function licenceOfSet(place: SetPlace): string {
  const file = join(place.dir, "licence.json");
  try {
    const at = place.shared ? heldBelow(place.levelDir, file) : file;
    const said = lstatSync(at, { throwIfNoEntry: false }) ? JSON.parse(readRegularFileSync(at, { maxBytes: LONGEST_LICENCE }).toString("utf-8")) as { plan?: unknown; commercialUse?: unknown } | null : {};
    if (said === null || typeof said !== "object") throw new Error("it is no licence");
    return `plan ${typeof said.plan === "string" ? said.plan : "unstated"}, ${said.commercialUse === true ? "yours to use, commercially too" : "personal, non-commercial use only"}`;
  } catch (error) {
    return `licence.json cannot be read (${error instanceof Error ? error.message : String(error)}): what may be done with the set is not known from here`;
  }
}
const LONGEST_LICENCE = 64 * 1024;

/** A job of a set as it is shown to whoever asks. */
interface JobShown {
  step: string;
  startedAt: string;
  /** Who asked for it, and pays: the film, or the episode, at which it is stopped or given up. */
  askedBy: string;
  /** Whether that is who asks now; null when no episode asks. One that nobody has any more (its episode was deleted) is anyone's. */
  isYours: boolean | null;
  operationId: string | null;
  /** Nothing was ever sent for it, which is known on the machine that noted it. */
  neverSent: boolean;
  /** What is set aside for it, as the engine has it. */
  price: PlaceJob["price"];
  /** Where it stands at the provider, and when that was asked; null when it was not asked now. */
  provider: { state: string | null; done: boolean | null; askedAt: string; problem: string | null } | null;
}

async function shownJob(place: SetPlace, at: PlaceSetAt, job: Omit<PlaceJob, "requestSha256">, isAsked: boolean): Promise<JobShown> {
  const whole = { ...job, requestSha256: "" };
  return {
    step: job.step, startedAt: job.startedAt, askedBy: labelOf(job.by), isYours: isAsked ? (await whoseJob(place.libraryRoot, place.payer, whole)).is !== "theirs" : null,
    operationId: job.operationId, neverSent: await isKnown(() => wasNeverSent(at, whole)), price: job.price, provider: null,
  };
}
/** What is known is not read for what is only shown: false then. */
const isKnown = async (ask: () => boolean): Promise<boolean> => { try { return ask(); } catch { return false; } };

/** Whose place a set is of, as its records say it. */
const whoseOf = ({ shared, payer }: SetPlace): Pick<LocationSetRecord, "film" | "of" | "askedBy"> =>
  shared ? { of: { channel: shared.owner[0], ...(shared.owner.length === 2 ? { series: shared.owner[1] } : {}) }, askedBy: payer } : { film: payer.channel };

/** The place in the line a step has on the ledger. */
const purposeOf = ({ shared }: SetPlace, { location, set }: { location: string; set: string }): string => `location ${location}${shared ? ` of ${ownerLabel(shared.owner)}` : ""}, set ${set}`;

/** How a step was made, to be kept beside what it made. */
function provenanceFile(ctx: StepContext, step: Step, done: StepDone, tool: string): { record: StepRecord; file: Output } {
  const file = { path: inLevel(ctx.place, join(ctx.place.dir, "provenance", `${done.run.operation.id}.json`)), content: json({
    tool, ...whoseOf(ctx.place), set: ctx.place.shown, step: step.step, capability: step.capability, binding: ctx.chosen.binding,
    ...provenanceOf(done.run, done.request, step.price),
    ...(done.resumed ? { resumed: true } : {}),
    licence: licenceOf(ctx.settings),
  }) };
  return { file, record: {
    operationId: done.run.operation.id, at: new Date().toISOString(),
    costUsd: done.isPaidBefore ? 0 : step.price.priced ? step.price.usd : null,
    costBasis: done.isPaidBefore ? "made before: nothing was paid for it now" : step.price.priced ? `estimate (${step.price.basis})` : "unknown",
    ...(ctx.place.shared ? { askedBy: ctx.place.payer } : {}),
  } };
}

const costText = (record: StepRecord) => record.costUsd === null ? "cost not known: see the account's Usage page" : `~${usd(record.costUsd)} (${record.costBasis})`;

/** Whether a task has run against the real service (`WIRE.ranLive`), or every task has (`WIRE.verifiedLive`). */
const ranLive = (task: string): boolean => Boolean(WIRE.verifiedLive) || (WIRE.ranLive.tasks as readonly string[]).includes(task);

/** What has run against the service and what has not, in a few words. */
const liveText = () => `run against the service on ${WIRE.ranLive.on}: ${WIRE.ranLive.tasks.join(", ")}; not yet: ${WIRE.ranLive.notYet.join(", ")}`;

/** Said with a step's result while that step has not run against the service. */
const unverifiedLine = (task: string) => ranLive(task)
  ? null
  : `   ⚠️ ${task} follows Atlas's documentation and has not yet run against the service (${liveText()}): if what came back looks wrong, read provenance/<operation>.json before paying again`;

/** The frames a task takes, from frames a task returned: each must have its depth. */
function framesFor(frames: readonly (PosedResult | GeneratedFrame)[], what: string): PosedFrame[] {
  return frames.map((frame, index) => {
    const posed = posedFrame(frame);
    if (!posed) throw new Error(`${what}, frame ${index + 1}, has no camera or no depth: it cannot be context, or a splat's frame`);
    return posed;
  });
}

/** The Atlas key, from the environment first and then the project's untracked .env, as the other providers'; and its API root, from the environment alone. */
export async function atlasEnv(): Promise<NodeJS.ProcessEnv> {
  const key = (await readEnv())[API_KEY_ENV];
  const root = process.env[BASE_URL_ENV];
  return { ...(key ? { [API_KEY_ENV]: key } : {}), ...(root ? { [BASE_URL_ENV]: root } : {}) };
}

/** What an Atlas client is made from: `atlasEnv`, refused when a file names the root its key would be sent to (ADR-0114). */
export async function atlasClientEnv(): Promise<NodeJS.ProcessEnv> {
  await environmentAddress(BASE_URL_ENV);
  return atlasEnv();
}

/**
 * What a place's mesh says of the place, that its whole box does not. A mesh
 * made from a splat also holds stray pieces where no camera looked closely
 * (through a door, a window): its box can be twice the room. Its points are
 * mostly floor, walls and ceiling, so the height a share of them lies between
 * holds; across, the floor the cameras stood on is what is known to be open.
 */
export interface PlaceMeasure {
  /** The floor's height, and the height most of the place stays under (1st and 99th percentiles of its points), in the file's units, y up. */
  floor: number;
  top: number;
  /** Where the cameras stood, on the stage (x, and y = -z of the file), before any setScale, setTurn or setMove: open floor. */
  stood: { x: [number, number]; y: [number, number] } | null;
}

/** A place's floor, height and open floor, from its mesh and the cameras its pictures were taken from; null when the file holds no points. */
export function measurePlace(bytes: Uint8Array, cameras: readonly (readonly number[])[]): PlaceMeasure | null {
  const glb = readGlb(bytes);
  if (!glb) return null;
  const { world } = worldMatrices(glb.json);
  const heights: number[] = [];
  (glb.json.nodes ?? []).forEach((node, index) => {
    for (const primitive of glb.json.meshes?.[node.mesh ?? -1]?.primitives ?? []) {
      const points = accessorReader(glb, primitive.attributes?.POSITION);
      if (!points || points.size !== 3) continue;
      for (let i = 0; i < points.count; i++) heights.push(transformPoint(world[index]!, points.get(i))[1]);
    }
  });
  if (heights.length === 0) return null;
  const sorted = Float64Array.from(heights).sort();
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]!;
  const round = (value: number) => Math.round(value * 100) / 100;
  const span = (values: number[]): [number, number] => [round(Math.min(...values)), round(Math.max(...values))];
  const stood = cameras.filter((c) => c.length === 3 && c.every(Number.isFinite));
  return {
    floor: round(at(0.01)), top: round(at(0.99)),
    stood: stood.length ? { x: span(stood.map((c) => c[0]!)), y: span(stood.map((c) => -c[2]! || 0)) } : null,
  };
}

/** The lines a place's measure is said in. */
export function describePlace(place: PlaceMeasure): string[] {
  const height = Number((place.top - place.floor).toFixed(2));
  return [
    `a place: its floor is at y ${place.floor} and most of it stays under y ${place.top} (${height} m). The box above also holds stray pieces where no camera looked closely (through doors and windows): it is not the room's size, and not a reason to scale`,
    ...(place.stood ? [`its pictures were taken from x ${place.stood.x[0]} to ${place.stood.x[1]}, y ${place.stood.y[0]} to ${place.stood.y[1]} on the stage: open floor, round the middle of the place (0, 0 is often a table). Put players there`] : []),
  ];
}

// ── Tools ───────────────────────────────────────────────────────────────────

export function registerLocationTools(pi: ExtensionAPI, deps: LocationToolDeps = {}): void {
  const LIBRARY_ROOT = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");

  const SET_PARAMS = {
    film: Type.Optional(Type.String({ description: "The film's slug, for a place of a film. For a place of a channel or of a series, leave it out and give channel, series and episode" })),
    channel: Type.Optional(Type.String({ description: "For a place of a channel or of a series: the channel of the episode that asks" })),
    series: Type.Optional(Type.String({ description: "…its series, which sees its own places and its channel's (pva_places)" })),
    episode: Type.Optional(Type.String({ description: "…and the episode itself: it pays, on its own ledger, and the set is the place's, for every episode" })),
    location: Type.String({ description: "The location's slug, as in locations/<location>.md; of a channel or a series, the place's id" }),
    set: Type.String({ description: "The set's name (lower-case letters, digits, _ and -): locations/<location>/sets/<set>/" }),
  };

  type Update = ((update: { content: { type: "text"; text: string }[]; details: Record<string, unknown> }) => void) | undefined;

  async function context(params: AskedSet, signal: AbortSignal | undefined, onUpdate: Update, tool: string, call?: { from: string; model: string }): Promise<StepContext> {
    const { held, step } = holds.get(params) ?? { held: async () => true, step: null };
    const place = atStep(await setAsked(LIBRARY_ROOT, params), step);
    const retried = { is: false };
    const say = (text: string) => onUpdate?.({ content: [{ type: "text" as const, text }], details: { set: place.shown } });
    const notices: string[] = [];
    const going = !place.shared && !step ? null : await begin(place, (text) => void (notices.push(text), say(text)));
    let lastBeat = 0;
    const onEvent = (event: AtlasEvent) => {
      if (event.kind === "retrying") {
        retried.is = true;
        say(`Atlas: ${event.note}`);
      }
      if (event.kind !== "waiting" || Date.now() - lastBeat < HEARTBEAT_MS) return;
      lastBeat = Date.now();
      say(`Atlas operation ${event.operationId}: ${event.state}${event.progress !== null && event.progress !== undefined ? ` ${Math.round(event.progress * 100)}%` : ""}, ${Math.round((event.waitedMs ?? 0) / 1000)}s`);
    };
    let client: AtlasClient | undefined;
    const env = deps.client ? {} : await atlasClientEnv();
    const chosen = placeModel(LIBRARY_ROOT, tool, place.payer, call);
    return {
      libraryRoot: LIBRARY_ROOT, chosen, retried, going, stillHeld: held, left: null, notices, place, settings: readAtlasSettings(LIBRARY_ROOT), by: runBy(), signal, say,
      client: () => (client ??= deps.client ? deps.client({ onEvent }) : createAtlasClient({ onEvent, env })),
    };
  }

  /** A file a result named, read through its asset, added to those the step will keep. A picture's extension is what its bytes say it is. */
  async function fetchFile(ctx: StepContext, files: Output[], asset: TaskAsset, directory: string, stem: string, extension: string): Promise<FileRecord> {
    const bytes = await ctx.client().download({ ...(asset.assetId ? { assetId: asset.assetId } : {}), ...(asset.url ? { url: asset.url } : {}) }, ctx.signal);
    const named = pictureExtension(bytes) ?? extension;
    arrived(bytes, asset.url ?? asset.assetId ?? undefined, `${stem}${named}`);
    files.push({ path: join(directory, `${stem}${named}`), content: bytes });
    return { file: `${stem}${named}`, sha256: sha256(bytes), bytes: bytes.byteLength };
  }

  const settingsLines = (settings: AtlasSettings) => settings.problems.map((problem) => `   ⚠️ ${ATLAS_SETTINGS_RELATIVE}: ${problem}`);
  const tail = (ctx: StepContext, task: string, ...lines: (string | null)[]) => [...lines, ctx.place.shared ? `   it is of ${ownerLabel(ctx.place.shared.owner)}, there for every episode that goes back to the place; ${labelOf(ctx.place.payer)} asked for it and paid` : null, ctx.left ? `   ⚠️ ${ctx.left}` : null, ...ctx.notices.map((notice) => `   ${notice}`), `   ${licenceLine(ctx.settings)}`, unverifiedLine(task), ...settingsLines(ctx.settings)].filter((line): line is string => line !== null);
  const seconds = (run: TaskRun) => Math.round((run.finishedAtMs - run.startedAtMs) / 1000);

  /** Of a call, by its parameters: whether the set, or the film's step, is its still, and which step that is. */
  const holds = new WeakMap<object, { held: () => Promise<boolean>; step: string | null }>();
  /** Register a tool that makes a step of a set: one call at a time at a set that several episodes share, or at a film's step. `stepOf` names that step; null for one that has no such name, which the tool refuses. */
  const registerMaking = <P extends TSchema, D>(tool: ToolDefinition<P, D>, stepOf: (params: Parameters<ToolDefinition<P, D>["execute"]>[1]) => string | null): void =>
    pi.registerTool({ ...tool, execute: (...call) => {
      const asked = call[1] as unknown as AskedSet;
      const step = asked.film === undefined ? null : stepOf(call[1]);
      return onlyOneAtTheSet(LIBRARY_ROOT, asked, step, (held) => {
        holds.set(call[1] as object, { held, step });
        return tool.execute(...call);
      });
    } });
  /** The splat a call asks for: what it says, or what the model chosen for the film makes. */
  const splatOf = ({ quality, ...asked }: AskedSet & { quality?: string | undefined }): SplatQuality | undefined => {
    if (quality !== undefined) return quality as SplatQuality;
    const chosen = placeModelOf(LIBRARY_ROOT, LOCATION_SPLAT_TOOL, asked).binding.model;
    return SPLAT_QUALITIES.find((one) => PLACE_MODELS[one] === chosen);
  };
  const named = (kind: string, name: string): string | null => (NAME.test(name) ? `${kind}-${name}` : null);

  // --- pva_location_set: pictures → posed frames ----------------------------

  registerMaking({
    name: LOCATION_SET_TOOL,
    label: "Start a Location's 3D Set",
    description:
      "Start a 3D set of a film's location, or of a place of a channel or of a series (pva_places), from pictures of it: World Labs Atlas estimates each picture's camera and depth (images2PosedRGBD), which is what every later step is made from. Seconds, not minutes. " +
      "Paid, on the film's spend ledger, or for a place of a channel or of a series on that of the episode that asks (channel, series and episode in place of film: the set is then the place's, for every episode, and has one job at a time) (capability world.reconstruct); Atlas publishes no price for this step, so under a budget the operator gives it in library/.render/worldlabs-atlas.json. Check pva_budget_status first. " +
      "Pictures of ONE real place, given together, so their cameras share one world: sharp, wide or medium, overlapping by about half, taken from positions that differ and not only turned on the spot, " +
      "with steady light and nothing that moves (people, cars, water). One picture is enough to start — Atlas then invents what it does not show; 8–16 make a room; 64 at most. " +
      `Everything is put on one grid, \`size\` (${VIEW_SIZES.join(", ")}): choose the one nearest the film's frame, since views and the splat use it too; a picture of another shape is cropped to it. ` +
      "`refinePoses` adjusts the cameras against each other: for two or more pictures that will go on to a refined splat. " +
      "They are files of the film (locations/<location>/…, references/…, footage stills), or, for a place of a channel or of a series, of the place's own folder, by their path from there; uploaded to World Labs and kept in the project there: do not send a picture of a real person or a private place without the right to. " +
      `Saves locations/<location>/sets/<set>/ (set.json, posed.json, the depth maps, provenance/, licence.json). Next: ${LOCATION_VIEWS_TOOL} to see the place from other sides, then ${LOCATION_SPLAT_TOOL}. ` +
      "A set is made once: other pictures are another set. If the wait runs out, call again with the same arguments: it waits for the same job and pays nothing more.",
    parameters: Type.Object({
      ...SET_PARAMS,
      pictures: Type.Array(Type.String(), { minItems: 1, maxItems: LOCATION_LIMITS.pictures, description: "The pictures (png, jpg or webp), film-relative, or relative to the folder of a channel's or a series' place, in a stable order round the place" }),
      size: Type.Optional(StringEnum(VIEW_SIZES, { default: DEFAULT_SIZE, description: "The grid everything is put on, width x height" })),
      refinePoses: Type.Optional(Type.Boolean({ default: false, description: "Bundle-adjust the estimated cameras (two or more pictures). A refinement that does not hold is discarded, never an error" })),
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      const ctx = await context(params, signal, onUpdate, LOCATION_SET_TOOL);
      const existing = readSetRecord(ctx.place);
      if (madeIn(ctx.place, existing, "pose") && ctx.going?.step !== "pose") throw new Error(`${ctx.place.shown} already has its posed frames: go on with ${LOCATION_VIEWS_TOOL} or ${LOCATION_SPLAT_TOOL}. Other pictures are another set`);
      if (new Set(params.pictures).size !== params.pictures.length) throw new Error("a picture is named twice");
      const size = params.size ?? existing?.size ?? DEFAULT_SIZE;
      if (!VIEW_SIZES.includes(size)) throw new Error(`size is one of ${VIEW_SIZES.join(", ")}`);
      if (params.refinePoses && params.pictures.length < 2) throw new Error("refinePoses adjusts cameras against each other: it needs two or more pictures");
      const [width, height] = gridOf(size);

      // A place of a channel or a series is whole in its folder, and names its pictures from there (ADR-0133).
      const from = ctx.place.shared ? join(ctx.place.dir, "..", "..") : ctx.place.levelDir;
      const pictures: (LocationSetRecord["pictures"][number] & { full: string; type: string; data: Buffer })[] = [];
      for (const relative of params.pictures) {
        const guard = await guardPath(from, relative);
        if (!guard.allowed) throw new Error(guard.reason ?? `Picture path rejected: ${relative}`);
        if (ctx.place.shared) heldBelow(ctx.place.levelDir, join(from, relative));
        const full = guard.resolved!;
        if (!existsSync(full) || !statSync(full).isFile()) throw new Error(`Picture not found in ${ctx.place.shared ? `the place's folder (${LOCATIONS_DIR}/${params.location} of ${ownerLabel(ctx.place.shared.owner)})` : "the film"}: ${relative}`);
        const type = PICTURE_TYPES[extname(full).toLowerCase()];
        if (!type) throw new Error(`Unsupported picture type: ${relative} (png, jpg or webp)`);
        // Sent to the provider, and hashed: read once, as checked (#280).
        const bytes = await readCheckedFile(from, full);
        const measured = pictureSize(bytes);
        pictures.push({ file: ctx.place.shared ? `${LOCATIONS_DIR}/${params.location}/${relative}` : relative, sha256: sha256(bytes), bytes: bytes.length, ...(measured ?? {}), full, type, data: bytes });
      }
      if (existing && (existing.size !== size || JSON.stringify(existing.pictures.map((p) => p.sha256)) !== JSON.stringify(pictures.map((p) => p.sha256)))) {
        throw new Error(`${ctx.place.shown} was started at ${existing.size} with other pictures (${existing.pictures.map((p) => p.file).join(", ")}): give those again to go on, or start another set`);
      }
      // A picture of another shape than the grid loses what is cropped: said, since it is field of view the set will not have.
      const cropped = pictures.filter((p) => p.width && p.height && Math.abs(p.width / p.height / (width / height) - 1) > 0.02).map((p) => p.file);

      const record: LocationSetRecord = existing ?? {
        version: 1, ...whoseOf(ctx.place), location: params.location, set: params.set, provider: ATLAS_PROVIDER, createdAt: new Date().toISOString(), size,
        pictures: pictures.map(({ full: _full, type: _type, data: _data, ...kept }) => kept), views: {}, splats: {}, meshes: {},
      };

      const step: Step = {
        step: "pose", task: "images2PosedRGBD", capability: "world.reconstruct", purpose: `${purposeOf(ctx.place, params)}: pose ${pictures.length} picture${pictures.length === 1 ? "" : "s"}`,
        price: estimate("images2PosedRGBD", {}, ctx.settings.credits),
        asked: { pictures: pictures.map((picture) => picture.sha256), size, refinePoses: params.refinePoses ?? false },
        // The set begins once Atlas has its job, so a job taken up later finds what it was for, and a call that sent nothing leaves nothing.
        accepted: async () => {
          await putInSet(ctx.place, [{ path: join(ctx.place.dir, "licence.json"), content: json(licenceOf(ctx.settings)) }], { by: ctx.by });
          await changeSetRecord(ctx.place, record, () => undefined);
        },
        prepare: async (client) => {
          const assets = [];
          for (const [index, picture] of pictures.entries()) {
            ctx.say(`Uploading ${picture.file} (${index + 1}/${pictures.length})…`);
            assets.push(await client.uploadFile({ bytes: picture.data, fileName: `picture-${String(index + 1).padStart(3, "0")}${extname(picture.full).toLowerCase()}`, contentType: picture.type }, signal));
          }
          // On one grid from the start: one picture, or pictures from one spot, come back on another unless it is asked for, and a splat would refuse them.
          return images2PosedRGBDBody({ images: assets, targetResolution: [width, height], ...(params.refinePoses ? { refinePoses: true } : {}) });
        },
      };
      const done = await paidStep(ctx, step);
      const frames = readPosedFrames(done.run.operation.response);
      framesFor(frames, "what Atlas returned");
      const posedText = json({ operationId: done.run.operation.id, frames });
      const files: Output[] = [{ path: join(ctx.place.dir, "posed.json"), content: posedText }];
      // The depth and confidence maps: kept, so the set does not live only in the project at World Labs.
      const kept: string[] = [];
      for (const [index, frame] of frames.entries()) {
        const number = String(index + 1).padStart(3, "0");
        const depth = frame.depth as { depthAsset?: TaskAsset; confidenceAsset?: TaskAsset | null };
        try {
          if (depth.depthAsset) kept.push(`posed/${(await fetchFile(ctx, files, depth.depthAsset, join(ctx.place.dir, "posed"), `depth-${number}`, ".exr")).file}`);
          if (depth.confidenceAsset) kept.push(`posed/${(await fetchFile(ctx, files, depth.confidenceAsset, join(ctx.place.dir, "posed"), `confidence-${number}`, ".png")).file}`);
        } catch { /* a depth map that cannot be fetched now is still in the project: the frames name it by id */ }
      }
      const accepted = done.run.operation.response?.["poseRefinementAccepted"];
      const made = provenanceFile(ctx, step, done, LOCATION_SET_TOOL);
      const posed = { ...made.record, ...framesHash(posedText), frames: frames.length, kept, ...(typeof accepted === "boolean" ? { poseRefinementAccepted: accepted } : {}) };
      await keepStep(ctx, [...files, made.file], record, (now) => { now.posed = posed; });
      await done.collected();

      return {
        content: [{
          type: "text" as const,
          text: tail(ctx, "images2PosedRGBD",
            `✅ ${ctx.place.shown} — ${frames.length} posed frame${frames.length === 1 ? "" : "s"} at ${width}×${height} from ${pictures.length} picture${pictures.length === 1 ? "" : "s"}, ${costText(posed)}, ${seconds(done.run)}s${done.resumed ? " (a job taken up again)" : ""}`,
            `   posed.json holds the frames as Atlas returned them; ${kept.length} depth and confidence map${kept.length === 1 ? "" : "s"} kept in posed/`,
            cropped.length ? `   ⚠️ not ${width}×${height} in shape, so cropped to it: ${cropped.join(", ")}. What was cut off is not in the set` : null,
            accepted === false ? "   the refined cameras were not kept (they moved further than Atlas allows): the set has the unrefined ones, which is not an error" : null,
            frames.length === 1 ? "   one picture: about half its field of view to either side, or a third of its depth forward, still shows what it showed. Beyond that Atlas invents" : null,
            `   next: ${LOCATION_VIEWS_TOOL} { ${ctx.place.names}, location, set, viewsId, path: "orbit" } for 6–12 views round the place, to look at before paying for a splat; ` +
              `then ${LOCATION_SPLAT_TOOL} { ${ctx.place.names}, location, set, withViews } for a draft`,
          ).join("\n"),
        }],
        details: { setPath: ctx.place.dir, frames: frames.length, size, operationId: done.run.operation.id, estimate: step.price },
      };
    },
  }, () => "pose");

  // --- pva_location_views: a path of cameras → stills and a plate ------------

  registerMaking({
    name: LOCATION_VIEWS_TOOL,
    label: "Render Views of a Location's Set",
    description:
      "See a location's set from cameras it is given: World Labs Atlas renders the place from each one (atlasGenerate), held to the set's posed frames. Two uses, and they differ. " +
      "**Views round the place** — 6 to 12, each from its own position, with depth (the default): open every one, and those that hold up join the splat (`withViews`) and serve as a generator's references. Under a minute. " +
      "**A plate** — a camera path, one camera per frame (seconds × frame rate), `plate: true`: joined into plate.mp4, without depth. A path is sent whole, in one request: frames of separate requests do not match each other. " +
      "Paid per view, on the film's spend ledger (capability world.render); the price per view is the operator's to give (atlasGenerate.perView in library/.render/worldlabs-atlas.json). " +
      `A path is: "orbit" — \`count\` cameras on an arc of \`sweepDegrees\` round what posed frame \`from\` looks at, at that camera's height; "push" — \`count\` cameras going \`distance\` along that frame's line of sight; ` +
      '"cameras" — each given as where it stands and what it looks at, in the set\'s own coordinates (y up, metres as Atlas estimated them). Keep every camera in space the pictures show as empty: one inside an object or behind a wall gets invented shapes in front of its lens. ' +
      "`contextViews` adds earlier views that held up to what Atlas is shown, to cover a gap or go further round. " +
      `720p at most (${VIEW_SIZES.join(", ")}): these are references and plates, never a film's final picture. What no picture showed is invented, in every view the same way: look at every view. ` +
      `Saves locations/<location>/sets/<set>/views/<viewsId>/ (numbered stills, views.json, plate.mp4 with \`plate\`). A viewsId is used once.`,
    parameters: Type.Object({
      ...SET_PARAMS,
      viewsId: Type.String({ description: "A name for these views (lower-case letters, digits, _ and -)" }),
      path: StringEnum(VIEW_PATHS as unknown as [string, ...string[]], { description: "orbit, push, or cameras given in full" }),
      from: Type.Optional(Type.Integer({ minimum: 1, description: "orbit, push: the posed frame the path starts from, counted from 1. Default 1" })),
      sweepDegrees: Type.Optional(Type.Number({ minimum: -360, maximum: 360, description: "orbit: how far round, in degrees; negative goes the other way. Default 360 with depth (views all round), 60 for a plate" })),
      distance: Type.Optional(Type.Number({ description: "push: how far along the line of sight, in the set's units (about metres); negative pulls back. Required for push" })),
      count: Type.Optional(Type.Integer({ minimum: 1, maximum: LOCATION_LIMITS.views, description: "orbit, push: how many views. Default 8. Each is paid; for a plate, seconds × frame rate" })),
      cameras: Type.Optional(Type.Array(Type.Object({
        at: Type.Array(Type.Number(), { minItems: 3, maxItems: 3, description: "Where it stands: x, y, z (y up)" }),
        lookAt: Type.Array(Type.Number(), { minItems: 3, maxItems: 3, description: "What it looks at" }),
        fov: Type.Optional(Type.Number({ minimum: 10, maximum: 120, description: "Vertical field of view, degrees. Default 50" })),
      }), { minItems: 1, maxItems: LOCATION_LIMITS.views, description: "cameras: the path, in order" })),
      size: Type.Optional(StringEnum(VIEW_SIZES, { description: "Width x height. Default: the set's own, which views must have to join its splat" })),
      depth: Type.Optional(Type.Boolean({ description: "Give each view its depth, so it can join the splat or be context. Default true, false for a plate. Cameras must then not all stand in one spot" })),
      contextViews: Type.Optional(Type.Array(Type.String(), { description: "viewsIds, made with depth, to show Atlas beside the posed frames" })),
      prompt: Type.Optional(Type.String({ description: "What the place is and looks like: its materials, its light. Not an edit, and not a camera move. Omitted: the set's own description, once it has one" })),
      plate: Type.Optional(Type.Boolean({ default: false, description: "Join the stills into plate.mp4 (FFmpeg), at fps" })),
      fps: Type.Optional(Type.Integer({ minimum: 1, maximum: 60, description: "For a plate. Default 24: use the film's" })),
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      const ctx = await context(params, signal, onUpdate, LOCATION_VIEWS_TOOL);
      if (!NAME.test(params.viewsId)) throw new Error("viewsId is lower-case letters, digits, underscores and hyphens (max 64)");
      const record = requireRecord(ctx.place);
      if (madeIn(ctx.place, record, `views-${params.viewsId}`) && ctx.going?.step !== `views-${params.viewsId}`) throw new Error(`${ctx.place.shown}/views/${params.viewsId} already exists: views are made once, pick another viewsId`);
      const posed = framesIn<PosedResult>(ctx.place, record.posed, "posed.json");
      const size = params.size ?? record.size;
      const [width, height] = gridOf(size);
      const kind = params.path as (typeof VIEW_PATHS)[number];
      const returnDepth = params.depth ?? !params.plate;

      const context_ = framesFor(posed, "the set's posed frames");
      for (const id of params.contextViews ?? []) {
        const views = record.views[id];
        if (!views) throw new Error(`the set has no views named ${id}: its views are ${Object.keys(record.views).join(", ") || "none"}`);
        if (!views.depth) throw new Error(`views ${id} were made without depth, so they cannot be context: only views with depth can`);
        if (`${views.width}x${views.height}` !== record.size) throw new Error(`views ${id} are ${views.width}×${views.height} and the set is ${record.size.replace("x", "×")}: all context is of one size`);
        context_.push(...framesFor(framesIn<GeneratedFrame>(ctx.place, views, join("views", id, "views.json")), `views ${id}`));
      }

      let targets: AtlasCamera[];
      let described: string;
      const notes: string[] = [];
      if (kind === "cameras") {
        if (!params.cameras?.length) throw new Error('path "cameras" needs `cameras`: where each stands and what it looks at');
        targets = params.cameras.map((camera) => placed(camera.at as [number, number, number], camera.lookAt as [number, number, number], width, height, camera.fov ?? 50));
        described = `${targets.length} camera${targets.length === 1 ? "" : "s"} given in full`;
      } else {
        const index = (params.from ?? 1) - 1;
        if (index >= posed.length) throw new Error(`from is ${params.from}, and the set has ${posed.length} posed frame${posed.length === 1 ? "" : "s"}`);
        const start = frameCamera(posed[index]!);
        if (!start) throw new Error(`the camera of posed frame ${index + 1} could not be read: give the path as "cameras"`);
        const count = params.count ?? 8;
        if (kind === "orbit") {
          // What the frame looks at: Atlas says where its scene sits on the ground; the orbit goes round that, at the camera's own height.
          const pivot = posed[index]!.centroidWorld;
          const eye = start.cameraToWorld[7]!;
          let centre: [number, number, number];
          if (pivot && pivot.every(Number.isFinite) && Math.hypot(pivot[0] - start.cameraToWorld[3]!, pivot[2] - start.cameraToWorld[11]!) > 1e-3) centre = [pivot[0], eye, pivot[2]];
          else {
            const focus = sceneFocus(posed.map((frame) => frameCamera(frame)).filter((camera): camera is AtlasCamera => camera !== null));
            if (focus.guessed) notes.push("Atlas gave no middle for this frame's scene and the posed cameras do not look at one point, so what the orbit goes round is a guess two units ahead of them: check the views, or give cameras in full");
            centre = [focus.centre[0], eye, focus.centre[2]];
          }
          const sweep = params.sweepDegrees ?? (returnDepth ? 360 : 60);
          targets = orbit({ from: start, centre, sweepDegrees: sweep, count, width, height });
          // The first camera of an orbit is the frame's own: a view from where a picture already stands is paid for nothing.
          if (returnDepth && Math.abs(sweep) === 360 && count > 1) {
            targets = orbit({ from: start, centre, sweepDegrees: sweep, count: count + 1, width, height }).slice(1);
          }
          described = `an orbit of ${sweep}° in ${targets.length} views from frame ${index + 1}`;
        } else {
          if (params.distance === undefined) throw new Error('path "push" needs `distance`, in the set\'s units');
          targets = push({ from: start, distance: params.distance, count, width, height });
          described = `a push of ${params.distance} in ${count} views from frame ${index + 1}`;
        }
      }
      if (targets.length > LOCATION_LIMITS.views) throw new Error(`at most about ${LOCATION_LIMITS.views} cameras in one request, and this is ${targets.length}: shorten the path, or plan separate shots`);
      if (params.plate) await needsFfmpeg("a plate is joined", { instead: ", or leave `plate` out" });
      // The scene in Atlas's own words, from an earlier render: with it, the pictures need not be captioned again.
      const prompt = params.prompt ?? record.prompt;

      const step: Step = {
        step: `views-${params.viewsId}`, task: "atlasGenerate", capability: "world.render",
        purpose: `${purposeOf(ctx.place, params)}: views ${params.viewsId} (${targets.length})`,
        price: estimate("atlasGenerate", { views: targets.length }, ctx.settings.credits),
        asked: { cameras: targets, returnDepth, context: params.contextViews ?? [], prompt: params.prompt ?? null },
        prepare: async () => atlasGenerateBody({
          contextFrames: context_, targetCameras: targets, returnDepth,
          ...(prompt ? { prompt } : {}), ...(params.prompt === undefined && record.prompt ? { enhancePrompt: false } : {}),
        }),
      };
      const done = await paidStep(ctx, step);
      const generated = readGeneratedFrames(done.run.operation.response);
      if (generated.length !== targets.length) notes.push(`${targets.length} views were asked and paid for, and ${generated.length} came back: read provenance/${done.run.operation.id}.json`);
      const withDepth = generated.every((frame) => posedFrame(frame) !== null);
      if (returnDepth && !withDepth) notes.push("depth was asked for and not every view came back with it: these views cannot join a splat");
      const viewsDir = join(ctx.place.dir, "views", params.viewsId);
      const stills: FileRecord[] = [];
      const files: Output[] = [];
      for (const [index, frame] of generated.entries()) stills.push(await fetchFile(ctx, files, frame.imageAsset, viewsDir, String(index + 1).padStart(6, "0"), ".jpg"));
      const promptUsed = done.run.operation.response?.["promptUsed"];
      const viewsText = json({
        viewsId: params.viewsId, operationId: done.run.operation.id, path: kind, described, width, height, depth: withDepth,
        ...(typeof promptUsed === "string" ? { promptUsed } : {}),
        cameras: targets.map(wireCamera), stills,
        // As Atlas returned them, cameras and depth with them: what a splat is made from when these views join it.
        frames: generated,
      });
      files.push({ path: join(viewsDir, "views.json"), content: viewsText });

      const made = provenanceFile(ctx, step, done, LOCATION_VIEWS_TOOL);
      const kept = made.record;
      let plate: string | undefined;
      await withStaging(ctx.place.levelDir, async (staging) => {
        const extension = extname(stills[0]!.file);
        if (params.plate) {
          if (stills.some((still) => extname(still.file) !== extension)) notes.push("the stills are not all of one kind of file: no plate was joined");
          else {
            for (const file of files.slice(0, stills.length)) await writeFile(join(staging, basename(file.path)), file.content!);
            await joinPlate(staging, extension, params.fps ?? 24, signal);
            plate = "plate.mp4";
            files.push({ path: join(viewsDir, plate), temporary: join(staging, plate) });
          }
        }
        await keepStep(ctx, [...files, made.file], record, (now) => {
          now.views[params.viewsId] = { ...kept, ...framesHash(viewsText), dir: `views/${params.viewsId}`, frames: stills.length, width, height, path: described, depth: withDepth, ...(plate ? { plate } : {}) };
          if (!now.prompt && typeof promptUsed === "string" && promptUsed) now.prompt = promptUsed;
        });
      });
      await done.collected();

      const joins = withDepth && size === record.size;
      return {
        content: [{
          type: "text" as const,
          text: tail(ctx, "atlasGenerate",
            `✅ ${ctx.place.shown}/views/${params.viewsId}/ — ${stills.length} still${stills.length === 1 ? "" : "s"} at ${width}×${height}${withDepth ? ", with depth" : ""} (${described}), ${costText(kept)}, ${seconds(done.run)}s${done.resumed ? " (a job taken up again)" : ""}`,
            plate ? `   plate: ${ctx.place.shown}/views/${params.viewsId}/plate.mp4, ${stills.length} frames at ${params.fps ?? 24} fps, no sound` : null,
            ...notes.map((note) => `   ⚠️ ${note}`),
            "   720p: a reference to hold a shot to, a background to build on, a previsualisation — not the film's final picture",
            "   open every still: objects should keep their place, shape and look from one view to the next. Atlas invents what no picture showed, and a wall that was never photographed is a guess",
            joins
              ? `   views that agree can join the splat: ${LOCATION_SPLAT_TOOL} { withViews: ["${params.viewsId}"] }. Leave out a set of views in which something disagrees: it becomes a doubled, ghosted object. To cover a gap, render more with contextViews: ["${params.viewsId}"]`
              : withDepth ? `   these are ${width}×${height} and the set is ${record.size.replace("x", "×")}: they cannot join its splat, which takes frames of one size` : "   made without depth: for looking at and for a plate, not for a splat",
          ).join("\n"),
        }],
        details: { viewsPath: viewsDir, stills: stills.map((still) => still.file), depth: withDepth, ...(plate ? { platePath: join(viewsDir, plate) } : {}), operationId: done.run.operation.id, estimate: step.price },
      };
    },
  }, ({ viewsId }) => named("views", viewsId));

  // --- pva_location_splat: frames → a Gaussian splat -------------------------

  registerMaking({
    name: LOCATION_SPLAT_TOOL,
    label: "Make a Location Set's Splat",
    description:
      "Make the Gaussian splat of a location's set from its frames (posedImages2Splats): the place itself, in three dimensions. On the film's spend ledger (capability world.reconstruct). A run that fails is free. " +
      `Two qualities, and an order between them. "draft" (${priceLine("posedImages2Splats.draft")}; about half a minute; ${SPLAT_FRAME_LIMITS.draft[0]}–${SPLAT_FRAME_LIMITS.draft[1]} frames) is always made first: it shows the geometry and what is covered. ` +
      `"refined" (${priceLine("posedImages2Splats.refined")}; 15–21 minutes, up to 30 with many frames; ${SPLAT_FRAME_LIMITS.refined[0]}–${SPLAT_FRAME_LIMITS.refined[1]} frames) is made only after the draft, and only when the operator has said so: ask them, stop, and pass who approved in \`approvedBy\`. Never decide it yourself. ` +
      `The frames are the set's posed frames and the views named in \`withViews\` (${LOCATION_VIEWS_TOOL}, made with depth, at the set's size): at least two, and for a room 8–16 that cover what will be looked at — the floor, the walls, the far side of things. ` +
      "What no frame shows comes out blurred or invented; an object that two frames disagree on comes out doubled. Refining does not repair that: fix the frames, in the views, before paying for it. " +
      `Saves locations/<location>/sets/<set>/<quality>.spz with its provenance. Next: ${LOCATION_MESH_TOOL} for a mesh Blender can film. ` +
      "A splat of each quality is made once. If the wait runs out or the call is interrupted, the job goes on at Atlas: call again with the same arguments, and it waits for the same job and pays nothing more.",
    parameters: Type.Object({
      ...SET_PARAMS,
      quality: Type.Optional(StringEnum(SPLAT_QUALITIES as unknown as [string, ...string[]], { description: "draft first, and what is made when it is left out, unless the film chose otherwise. refined: only with the operator's go-ahead" })),
      approvedBy: Type.Optional(Type.String({ description: "For refined: who approved it and how, in a few words (\"the operator, in chat, after the draft's views\"). Kept in the set" })),
      withViews: Type.Optional(Type.Array(Type.String(), { description: "viewsIds whose frames join the posed ones: views made with depth, at the set's size, that agree with each other" })),
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      if (params.quality !== undefined && !SPLAT_QUALITIES.includes(params.quality as SplatQuality)) throw new Error(`quality is one of ${SPLAT_QUALITIES.join(", ")}`);
      const ctx = await context(params, signal, onUpdate, LOCATION_SPLAT_TOOL, params.quality === undefined ? undefined : { from: "quality", model: PLACE_MODELS[params.quality as SplatQuality] });
      // Each quality is a model of the list; a refined one still waits for the operator, whoever chose it.
      const quality = SPLAT_QUALITIES.find((one) => PLACE_MODELS[one] === ctx.chosen.binding.model)!;
      const record = requireRecord(ctx.place);
      if (madeIn(ctx.place, record, `splat-${quality}`) && ctx.going?.step !== `splat-${quality}`) throw new Error(`${ctx.place.shown}/${record.splats[quality]!.file} already exists: a ${quality} splat is made once. For other pictures, start another set`);
      if (quality === "refined") {
        if (!record.splats.draft) throw new Error(`a refined splat is made after a draft of the same set, and ${ctx.place.shown} has none: make the draft first (${usd(estimate("posedImages2Splats", { refine: false }, ctx.settings.credits).usd)}), look at it, and ask the operator`);
        if (!params.approvedBy || params.approvedBy.trim().length < 3) throw new Error("a refined splat needs the operator's go-ahead: ask them, and pass who approved it in `approvedBy`. Do not approve it yourself");
      }
      const withViews = params.withViews ?? [];
      const frames = framesFor(framesIn<PosedResult>(ctx.place, record.posed, "posed.json"), "the set's posed frames");
      for (const id of withViews) {
        const views = record.views[id];
        if (!views) throw new Error(`the set has no views named ${id}: its views are ${Object.keys(record.views).join(", ") || "none"}`);
        if (!views.depth) throw new Error(`views ${id} were made without depth (a plate): a splat's frames need depth. Render views with depth, and name those`);
        if (`${views.width}x${views.height}` !== record.size) throw new Error(`views ${id} are ${views.width}×${views.height} and the set is ${record.size.replace("x", "×")}: every frame of a splat is on one grid`);
        frames.push(...framesFor(framesIn<GeneratedFrame>(ctx.place, views, join("views", id, "views.json")), `views ${id}`));
      }
      const [least, most] = SPLAT_FRAME_LIMITS[quality];
      if (frames.length < least) throw new Error(`a splat needs at least ${least} frames, and the set has ${frames.length}: render views first (${LOCATION_VIEWS_TOOL}) and name them in withViews`);
      if (frames.length > most) throw new Error(`a ${quality} splat takes at most ${most} frames, and this would be ${frames.length}: name fewer views`);

      const step: Step = {
        step: `splat-${quality}`, task: "posedImages2Splats", capability: "world.reconstruct",
        purpose: `${purposeOf(ctx.place, params)}: ${quality} splat from ${frames.length} frames`,
        price: estimate("posedImages2Splats", { refine: quality === "refined" }, ctx.settings.credits),
        asked: { quality, withViews },
        // With the scene already described, the pictures are not captioned again.
        prepare: async () => posedImages2SplatsBody({ posedFrames: frames, refine: quality === "refined", ...(record.prompt ? { prompt: record.prompt, enhancePrompt: false } : {}) }),
      };
      const done = await paidStep(ctx, step);
      const splat = readSplat(done.run.operation.response);
      if (splat.quality !== quality) throw new Error(`a ${quality} splat was asked for and Atlas operation ${done.run.operation.id} returned a ${splat.quality} one: it is not kept as what it is not. Read ${ctx.place.shown}/provenance/, and call this tool again to collect it once that is understood`);
      const files: Output[] = [];
      const file = await fetchFile(ctx, files, splat.asset, ctx.place.dir, quality, ".spz");
      const { record: kept, file: provenance } = provenanceFile(ctx, step, done, LOCATION_SPLAT_TOOL);
      await keepStep(ctx, [...files, provenance], record, (now) => {
        now.splats[quality] = { ...kept, ...file, assetId: splat.asset.assetId ?? null, frames: frames.length, splats: splat.splats, withViews, ...(quality === "refined" ? { approvedBy: params.approvedBy!.trim() } : {}) };
      });
      await done.collected();

      const took = seconds(done.run);
      return {
        content: [{
          type: "text" as const,
          text: tail(ctx, quality === "refined" ? "posedImages2Splats (refined)" : "posedImages2Splats (draft)",
            `✅ ${ctx.place.shown}/${file.file} — a ${quality} splat from ${frames.length} frames${splat.splats ? `, ${splat.splats.toLocaleString("en-US")} splats` : ""}, ${megabytes(file.bytes)}, ${costText(kept)}, ${took >= 120 ? `${Math.round(took / 60)} min` : `${took}s`}${done.resumed ? " (a job taken up again)" : ""}`,
            quality === "refined" ? `   approved by: ${params.approvedBy!.trim()}` : null,
            frames.length < 8 ? `   ${frames.length} frames is few for a room (8–16 is a good range): what none of them shows is blurred or invented` : null,
            `   next: ${LOCATION_MESH_TOOL} { ${ctx.place.names}, location, set } turns it into a GLB for pva_stage_shot. An .spz itself opens in a splat viewer (Blender 5.3 imports one), not in this studio: judge it from the mesh, or from views`,
            quality === "draft"
              ? `   a draft is for judging geometry and coverage, not for showing. If it holds together and the film needs more, ask the operator before ${LOCATION_SPLAT_TOOL} { quality: "refined", approvedBy } (${priceText(estimate("posedImages2Splats", { refine: true }, ctx.settings.credits))}, 15–21 minutes)`
              : null,
          ).join("\n"),
        }],
        details: { splatPath: join(ctx.place.dir, file.file), quality, frames: frames.length, splats: splat.splats, operationId: done.run.operation.id, estimate: step.price },
      };
    },
  }, (params) => `splat-${splatOf(params)}`);

  // --- pva_location_mesh: a splat → a GLB ------------------------------------

  registerMaking({
    name: LOCATION_MESH_TOOL,
    label: "Make a Location Set's Mesh",
    description:
      "Turn a location set's splat into a polygon mesh (splats2Mesh): a GLB that Blender can film, so characters can stand in the place (pva_stage_shot with `locationSet`). " +
      "Paid, on the film's spend ledger (capability world.mesh); Atlas publishes no price for this step, so under a budget the operator gives it (splats2Mesh in library/.render/worldlabs-atlas.json). " +
      "`from` is the splat it is made of: the refined one when there is one, else the draft. `texture` is image_texture (rendered views on a UV atlas, the default there), vertex_color, or none; `targetFaces` decimates it — a set to stage in wants tens of thousands of faces, not millions. " +
      "`cameras` says where the surface is looked for: auto_anchors (the default: from inside the scene's free space, for a room or a yard) or exterior_sphere (from outside, for one object). What no camera sees is not meshed. " +
      "Saves locations/<location>/sets/<set>/<meshId>.glb and says what it holds and how big it is. It is in the set's own world: y up, and metres as Atlas estimated them, which is approximate — check its size against something in it, and give pva_stage_shot a `setScale` if it is off. " +
      "A meshId is used once.",
    parameters: Type.Object({
      ...SET_PARAMS,
      from: Type.Optional(StringEnum(SPLAT_QUALITIES as unknown as [string, ...string[]], { description: "Which splat. Default: refined when the set has one, else draft" })),
      meshId: Type.Optional(Type.String({ description: "The mesh's file name. Default: the splat's quality (draft.glb, refined.glb)" })),
      texture: Type.Optional(StringEnum(MESH_TEXTURES as unknown as [string, ...string[]], { description: "image_texture, vertex_color, or none. Omitted: image_texture" })),
      textureSize: Type.Optional(Type.Integer({ minimum: 256, maximum: 8192, description: "For image_texture: the atlas's side in pixels. Omitted: 4096" })),
      targetFaces: Type.Optional(Type.Integer({ minimum: 100, maximum: 5_000_000, description: "Decimate to at most this many faces. Omitted: every face is kept" })),
      cameras: Type.Optional(StringEnum(MESH_CAMERAS as unknown as [string, ...string[]], { description: "auto_anchors (a place, from inside) or exterior_sphere (an object, from outside). Omitted: auto_anchors" })),
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      const ctx = await context(params, signal, onUpdate, LOCATION_MESH_TOOL);
      const record = requireRecord(ctx.place);
      const from = (params.from ?? (record.splats.refined ? "refined" : "draft")) as SplatQuality;
      const splat = record.splats[from];
      if (!splat) throw new Error(`${ctx.place.shown} has no ${from} splat: make it with ${LOCATION_SPLAT_TOOL}`);
      // The splat is named by its asset in the project at World Labs, where it stays until it is deleted there.
      if (!splat.assetId) throw new Error(`${ctx.place.shown}/${splat.file} has no asset id on record, so Atlas cannot be told which splat to mesh: read ${ctx.place.shown}/provenance/${splat.operationId}.json`);
      const meshId = params.meshId ?? from;
      if (!NAME.test(meshId)) throw new Error("meshId is lower-case letters, digits, underscores and hyphens (max 64)");
      if (madeIn(ctx.place, record, `mesh-${meshId}`) && ctx.going?.step !== `mesh-${meshId}`) throw new Error(`${ctx.place.shown}/${meshId}.glb already exists: a mesh is made once, pick another meshId`);

      const step: Step = {
        step: `mesh-${meshId}`, task: "splats2Mesh", capability: "world.mesh",
        purpose: `${purposeOf(ctx.place, params)}: mesh ${meshId} from the ${from} splat`,
        price: estimate("splats2Mesh", {}, ctx.settings.credits),
        asked: { from, texture: params.texture ?? null, textureSize: params.textureSize ?? null, targetFaces: params.targetFaces ?? null, cameras: params.cameras ?? null },
        prepare: async () => splats2MeshBody({
          splat: splat.assetId!,
          ...(params.texture ? { texture: params.texture as MeshTexture } : {}), ...(params.textureSize !== undefined ? { textureSize: params.textureSize } : {}),
          ...(params.targetFaces !== undefined ? { targetFaces: params.targetFaces } : {}), ...(params.cameras ? { cameras: params.cameras as MeshCameras } : {}),
        }),
      };
      const done = await paidStep(ctx, step);
      const { mesh } = readMesh(done.run.operation.response);
      const bytes = await ctx.client().download({ ...(mesh.assetId ? { assetId: mesh.assetId } : {}), ...(mesh.url ? { url: mesh.url } : {}) }, signal);
      arrived(bytes, mesh.url ?? mesh.assetId ?? undefined, "mesh.glb");
      const holds = summarizeModel(bytes);
      if (holds.format !== "glb") throw new Error(`what Atlas returned for ${done.run.operation.id} is not a binary glTF: it was paid for and is not kept as a set's mesh; read ${ctx.place.shown}/provenance/`);
      const posedAt = existsSync(join(ctx.place.dir, "posed.json"))
        ? framesIn<PosedResult>(ctx.place, record.posed, "posed.json").map((frame) => frame.camera?.extrinsics?.position ?? [])
        : [];
      const place = measurePlace(bytes, posedAt);
      const { record: kept, file: provenance } = provenanceFile(ctx, step, done, LOCATION_MESH_TOOL);
      await keepStep(ctx, [{ path: join(ctx.place.dir, `${meshId}.glb`), content: bytes }, provenance], record, (now) => {
        now.meshes[meshId] = {
          ...kept, file: `${meshId}.glb`, sha256: sha256(bytes), bytes: bytes.byteLength, from, assetId: mesh.assetId ?? null, holds, place,
          ...(params.texture ? { texture: params.texture } : {}), ...(params.targetFaces !== undefined ? { targetFaces: params.targetFaces } : {}),
        };
      });
      await done.collected();

      return {
        content: [{
          type: "text" as const,
          text: tail(ctx, "splats2Mesh",
            `✅ ${ctx.place.shown}/${meshId}.glb — ${megabytes(bytes.byteLength)}, from the ${from} splat, ${costText(kept)}, ${seconds(done.run)}s${done.resumed ? " (a job taken up again)" : ""}`,
            `   ${describeModel(holds)}`,
            ...(place ? describePlace(place).map((line) => `   ${line}`) : []),
            "   its size is Atlas's estimate of metres: check it in a first shot against something whose size you know (a door is about 2 m high, a table about 75 cm), and give setScale only if that is off",
            `   to stage in it: pva_stage_shot { ${ctx.place.shared ? `channel: "${ctx.place.payer.channel}", series: "${ctx.place.payer.series}", episode: "${ctx.place.payer.episode}"` : `channel: "${ctx.place.payer.channel}", series: <scene>, episode: <shot>`}, locationSet: { location: "${params.location}", set: "${params.set}", mesh: "${meshId}" }, players: [{ …, at: "x, y" }] }`,
            "   it has no marks and no light of its own: places are given in metres, and the stage lights it. Geometry no camera saw is not in it. Look at the first shot before staging more",
          ).join("\n"),
        }],
        details: { meshPath: join(ctx.place.dir, `${meshId}.glb`), from, holds, place, operationId: done.run.operation.id, estimate: step.price },
      };
    },
  }, ({ film, location, set, meshId, from }) => named("mesh", meshId ?? from ?? (readSetRecord(setPlace(LIBRARY_ROOT, film!, location, set))?.splats.refined ? "refined" : "draft")));

  // --- pva_location_sets: what there is, and its jobs ------------------------

  pi.registerTool({
    name: LOCATION_SETS_TOOL,
    label: "Location Sets",
    description:
      "List the 3D sets of a film's locations, or of the places a channel's series sees (channel and series in place of film): what each holds (posed frames, views, splats, meshes), what it is taken to have cost, the licence it was made under, and any Atlas job still running for it, and of a shared place which episode asked for it. Free. " +
      "With `cancel` (a location, a set and the step's name as listed), asks Atlas to stop that job: a request, and best-effort — a job that had already finished keeps its result. The key needs `operations.cancel` for it. One that had finished stays to be collected: call the step's tool again. Of a place of a channel or of a series, only the episode that asked for a job stops it (give `episode`). `giveUp` forgets a job that cannot be collected or was never heard of: its price stays on the ledger. " +
      "`free` lets a set go whose job cannot be read, and is a person's alone: ask them. " +
      "Also says what each step is priced at, and what the operator has still to state in library/.render/worldlabs-atlas.json. What was really charged is on the account's Usage page.",
    parameters: Type.Object({
      film: Type.Optional(Type.String({ description: "The film's slug" })),
      channel: Type.Optional(Type.String({ description: "In place of film: the channel whose places these are" })),
      series: Type.Optional(Type.String({ description: "…and a series of it, which sees its own places and its channel's" })),
      episode: Type.Optional(Type.String({ description: "…and, to stop a job, the episode that asked for it" })),
      location: Type.Optional(Type.String({ description: "Only this location's sets" })),
      cancel: Type.Optional(Type.Object({
        location: Type.String(), set: Type.String(), step: Type.Optional(Type.String({ description: "The job's step, as listed: pose, splat-draft, mesh-draft, views-<id>. Not needed with `free`" })),
        giveUp: Type.Optional(Type.Boolean({ description: "Forget the job, without asking Atlas, and leave its price on the ledger. Only when it can be neither collected nor stopped: asked for again, the step is a new job and is paid again" })),
        free: Type.Optional(Type.Boolean({ description: "Let the set go when the note of its job cannot be read. A person's alone, once they looked at the provider's own list of jobs: what was set aside stays counted, and the step may be paid a second time" })),
      }, { description: "Ask Atlas to stop a job, or close one" })),
    }),
    async execute(_toolCallId, params, signal) {
      const { film } = params;
      if (film === undefined) {
        if (params.channel === undefined) throw new Error("whose sets? Give `film`, or `channel`, with `series` for the places it sees");
        if (![params.channel, params.series ?? "a", params.episode ?? "a"].every(isLevelName)) throw new Error("channel, series and episode are names, each one folder's");
      } else {
        if (params.channel !== undefined || params.series !== undefined || params.episode !== undefined) throw new Error("name the film, or the channel (with series and episode), and not both");
        if (!NAME.test(film) || projectKind(LIBRARY_ROOT, film) !== "film") throw new Error(`${film} is not a film`);
      }
      const settings = readAtlasSettings(LIBRARY_ROOT);
      const env = deps.client ? {} : await atlasClientEnv();
      const keyed = Boolean(env[API_KEY_ENV]) || Boolean(deps.client);
      let client: AtlasClient | undefined;
      const atlas = () => (client ??= deps.client ? deps.client({}) : createAtlasClient({ env }));
      const lines: string[] = [];

      if (params.cancel) {
        const place = await setAsked(LIBRARY_ROOT, film === undefined ? { ...params, ...params.cancel } : { film, ...params.cancel });
        lines.push(params.cancel.free ? await freeUnread(place, params.cancel.step) : await stopJob(atStep(place, params.cancel.step), params.cancel, atlas, signal));
      }

      const listed: Record<string, unknown>[] = [];
      const list = async (): Promise<void> => {
        /** Each set there is: its place, and what it is a set of. */
        const sets: { location: string; set: string; place: SetPlace }[] = [];
        if (film !== undefined) {
          // One whose first job is under way has no folder yet.
          const names = (...at: string[]): string[] => [LOCATIONS_DIR, PLACE_JOBS_DIR].flatMap((dir) => {
            const folder = join(channelPath(LIBRARY_ROOT, film), dir, ...at, ...(at.length > 0 && dir === LOCATIONS_DIR ? ["sets"] : []));
            return existsSync(folder) ? readdirSync(folder, { withFileTypes: true }).filter((entry) => !entry.isFile() && NAME.test(entry.name)).map(({ name }) => name) : [];
          });
          for (const location of [...new Set(names())].sort()) {
            if (params.location && location !== params.location) continue;
            for (const set of [...new Set(names(location))].sort()) sets.push({ location, set, place: setPlace(LIBRARY_ROOT, film, location, set) });
          }
        } else {
          const { places } = await listPlaces(LIBRARY_ROOT, { channel: params.channel!, ...(params.series === undefined ? {} : { series: params.series }) });
          for (const { id, owner, read } of places) {
            if (params.location && id !== params.location) continue;
            if (read.state !== "usable") {
              lines.push(`${ownerLabel(owner)}: the place ${id} cannot be used as it is, and its sets are not listed`);
              continue;
            }
            const levelDir = ownerDir(LIBRARY_ROOT, owner);
            const folders = [heldBelow(levelDir, join(levelDir, LOCATIONS_DIR, id, "sets")), heldBelow(levelDir, join(levelDir, PLACE_JOBS_DIR, id))];
            const names = folders.flatMap((dir) => (existsSync(dir) ? readdirSync(dir) : [])).map((name) => name.replace(/\.json$/, "")).filter((name) => NAME.test(name));
            // Nobody asks here: whose ledger would pay is not used.
            for (const set of [...new Set(names)].sort()) sets.push({ location: id, set, place: sharedPlace(sharedSet(LIBRARY_ROOT, owner, id, set), { channel: params.channel!, series: params.series ?? SELF, episode: params.episode ?? SELF }) });
          }
        }
        for (const { location, set, place } of sets) {
          const named = nameOf(place.at.step === undefined && !place.shared ? { ...place.at, step: "" } : place.at);
          const jobs: JobShown[] = [];
          /** What cannot be read of its jobs, each with why: a person lets it go. */
          const unread: { step: string | null; why: string }[] = [];
          let record: LocationSetRecord | null = null;
          // One set of many: what is wrong with it is said, and the others are listed.
          const wrong = (error: unknown) => error instanceof Error ? error.message : String(error);
          for (const at of place.shared ? [place.at] : stepsNoted(place.at, true).map((step) => atStep(place, step).at)) {
            try {
              const why = await unreadOf(at, place.payer);
              if (why) unread.push({ step: at.step ?? null, why: Object.values(why).join("; ") });
              const job = why?.note || why?.old ? null : await jobSeen(at, place.payer);
              if (job && !job.over) jobs.push(await shownJob(place, at, job, params.episode !== undefined || film !== undefined));
            } catch (error) {
              unread.push({ step: at.step ?? null, why: wrong(error) });
            }
          }
          for (const { why } of unread) lines.push(`${named} cannot be read: ${why}`);
          try {
            record = readSetRecord(place);
          } catch (error) {
            lines.push(`${named} cannot be read: ${wrong(error)}`);
            if (jobs.length === 0 && unread.length === 0) continue;
          }
          if (record) {
            const spent = [record.posed, ...Object.values(record.views), ...Object.values(record.splats), ...Object.values(record.meshes)].reduce((sum, step) => sum + (step?.costUsd ?? 0), 0);
            lines.push(`${named} — ${record.pictures.length} pictures at ${record.size.replace("x", "×")}; ${record.posed ? `${record.posed.frames} posed frames` : "not posed yet"}; about ${usd(spent)} at the prices known${record.askedBy ? `; begun for ${labelOf(record.askedBy)}` : ""}`);
            for (const [id, views] of Object.entries(record.views)) lines.push(`   views/${id}/: ${views.frames} stills at ${views.width}×${views.height}${views.depth ? ", with depth" : ""} (${views.path})${views.plate ? ", plate.mp4" : ""}`);
            for (const quality of SPLAT_QUALITIES) {
              const splat = record.splats[quality];
              if (splat) lines.push(`   ${splat.file}: ${quality} splat from ${splat.frames} frames, ${megabytes(splat.bytes)}${splat.approvedBy ? `, approved by ${splat.approvedBy}` : ""}`);
            }
            for (const [id, mesh] of Object.entries(record.meshes)) {
              lines.push(`   ${mesh.file}: mesh ${id} from the ${mesh.from} splat, ${describeModel(mesh.holds)}`);
              if (mesh.place) lines.push(...describePlace(mesh.place).map((line) => `     ${line}`));
            }
          } else if (jobs.length === 0 && unread.length === 0) continue;
          else if (jobs.length > 0) lines.push(`${named} — nothing in it yet`);
          for (const job of jobs) {
            let state = keyed ? "" : ` (${API_KEY_ENV} is not set: its state cannot be asked)`;
            if (!job.operationId) state = job.neverSent ? " — it was never sent: the step asked for again goes on with it, and stopping it costs nothing" : " — whether Atlas has it was not heard: call the step's tool again, which asks under the same name";
            else if (keyed) {
              try {
                const operation = await atlas().getOperation(job.operationId, signal);
                job.provider = { state: operation.state, done: operation.done, askedAt: new Date().toISOString(), problem: null };
                state = `: ${operation.state} at Atlas${operation.done ? " — call the step's tool again to collect it" : ""}`;
              } catch (e) {
                job.provider = { state: null, done: null, askedAt: new Date().toISOString(), problem: e instanceof Error ? e.message.slice(0, 200) : String(e) };
                state = ` (its state could not be asked: ${e instanceof Error ? e.message.slice(0, 120) : String(e)})`;
              }
            }
            lines.push(`   ⏳ job ${job.step}: ${job.operationId ? `Atlas operation ${job.operationId}, ` : ""}submitted ${job.startedAt}${place.shared ? ` for ${job.askedBy}` : ""}, reserved at ${priceText(job.price)}${state}`);
          }
          if (record) {
            lines.push(`   licence: ${licenceOfSet(place)}`);
          }
          listed.push({ location, set, ...(place.shared ? { of: ownerLabel(place.shared.owner) } : {}), record, jobs, unread });
        }
      };
      // What was done is said, whatever becomes of the list after it.
      await list().catch((error: unknown) => {
        if (!params.cancel) throw error;
        lines.push(`⚠️ that was done, and the sets could not be listed after it: ${error instanceof Error ? error.message : String(error)}`);
      });
      if (listed.length === 0 && !params.cancel) lines.push(`${film ?? [params.channel, params.series].filter(Boolean).join("/")} has no location sets${params.location ? ` for ${params.location}` : ""}: start one with ${LOCATION_SET_TOOL}`);
      lines.push(
        "", "prices, in credits (1,000 to the dollar; the rate card at atlas.worldlabs.ai is what counts):", ...describePrices(settings.credits).map((line) => `   ${line}`),
        `   ${licenceLine(settings)}`, ...settingsLines(settings),
        ...(WIRE.verifiedLive ? [] : [`   ⚠️ these tools follow Atlas's documentation (ADR-0057), ${liveText()}: the first paid step of those is its test, make it a small one`]),
      );
      return { content: [{ type: "text" as const, text: lines.join("\n") }], details: { sets: listed, settings } as unknown as Record<string, unknown> };
    },
  });

  function priceLine(key: PriceKey): string {
    const price = estimate(key.startsWith("posedImages2Splats") ? "posedImages2Splats" : "splats2Mesh", { refine: key.endsWith("refined") });
    return price.priced ? `${usd(price.usd)}, published` : "no published price";
  }
}

/** Join numbered stills into an H.264 file with no sound. */
function joinPlate(directory: string, extension: string, fps: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegOf(), [
      "-hide_banner", "-loglevel", "error", "-y", "-framerate", String(fps), "-i", `%06d${extension}`,
      "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "plate.mp4",
    ], { cwd: directory, stdio: ["ignore", "ignore", "pipe"], ...(signal ? { signal } : {}) });
    let said = "";
    child.stderr.on("data", (chunk: Buffer) => { said += chunk.toString(); });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`FFmpeg could not join the plate: ${said.trim().slice(-300) || `exit ${code}`}`))));
  });
}

/** What pva_capability_status says of location sets. */
export function locationSetsStatus(keySet: boolean, settings: AtlasSettings): { "location-sets": { available: boolean; detail: string } } {
  if (!keySet) return { "location-sets": { available: false, detail: `${API_KEY_ENV} not set` } };
  const unpriced = PLACE_KEYS.filter((key) => !estimate(taskOf(key), { refine: key.endsWith("refined") }, settings.credits).priced);
  return {
    "location-sets": {
      available: true,
      detail: `${API_KEY_ENV} set (World Labs Atlas: ${LOCATION_SET_TOOL} → ${LOCATION_VIEWS_TOOL} → ${LOCATION_SPLAT_TOOL} → ${LOCATION_MESH_TOOL}; ` +
        `a draft splat ${usd(estimate("posedImages2Splats", { refine: false }, settings.credits).usd)}, refined ${usd(estimate("posedImages2Splats", { refine: true }, settings.credits).usd)}; 720p at most; the key needs ${KEY_SCOPES.join(", ")}); ` +
        `plan ${settings.plan ?? `not stated in ${ATLAS_SETTINGS_RELATIVE}: sets are marked for non-commercial use only`}; ` +
        (unpriced.length ? `no price for ${unpriced.join(", ")}: a film with a budget refuses those steps until ${ATLAS_SETTINGS_RELATIVE} gives them; ` : "") +
        (WIRE.verifiedLive ? `verified against the live API ${WIRE.verifiedLive}` : `written from the documentation (ADR-0057), ${liveText()}`),
    },
  };
}

/** The prices of the steps these tools send: another task of Atlas's is none of theirs. */
const PLACE_KEYS = Object.values(PLACE_MODELS).map((id) => id.replace(/^atlas:/, "") as PriceKey);

function taskOf(key: PriceKey): AtlasTask {
  return key.split(".")[0] as AtlasTask;
}
