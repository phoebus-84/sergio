// ---------------------------------------------------------------------------
// Studio configuration and service clients
// ---------------------------------------------------------------------------
// Resolves library roots, constructs typed clients for all production
// services, and exposes health/capability diagnostics.
// ---------------------------------------------------------------------------

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { FILE_NAMES, HARNESS_NAMES, holdStart, isHeld, otherCaseIn, otherCaseWords, ownAddress, shownAddress, StartFolderError } from "@av/start-environment";
import { ARCHIVE_KEY_NAMES, ATLAS_KEY_NAME, besideEnvironment, parseEnvFile } from "@studio/contracts/src/provider-keys.mjs";
import { readHeldText } from "@studio/contracts/src/held-files.mjs";

// ── Configuration types ─────────────────────────────────────────────────────

export interface StudioConfig {
  /** Absolute path to the library root (contains channel directories). */
  libraryRoot: string;
  /** Gateway base URL for browser/agent communication. */
  gatewayUrl: string;
  /** Gateway bearer token. */
  gatewayToken: string;
  /** Why the gateway is not asked, when its address is not the person's: `gatewayOf` refuses with it. */
  gatewayRefused?: string;
  /** fal.ai API key (only path/ref stored, never the value). */
  falKeyRef: string;
  /** TTS worker HTTP base URL. */
  ttsWorkerUrl: string;
  /** Graphics renderer module path. */
  graphicsRendererPath: string;
  /** FFmpeg composer module path. */
  ffmpegComposerPath: string;
  /** Whether we resolved successfully. */
  resolved: boolean;
  /** Diagnostics from resolution. */
  diagnostics: ConfigDiagnostic[];
}

export interface ConfigDiagnostic {
  level: "error" | "warning" | "info";
  key: string;
  message: string;
}

/** Partial configuration from environment. */
export interface EnvOverrides {
  AVG_LIBRARY_ROOT?: string;
  AVG_GATEWAY_TOKEN?: string;
  /** fal.ai's key, under either of its names. */
  FAL_KEY?: string;
  ELEVENLABS_API_KEY?: string;
  AVG_TTS_WORKER_URL?: string;
  /** Freesound's API key for archive media (avg-fe8.7). */
  FREESOUND_API_KEY?: string;
  FREESOUND_API_TOKEN?: string;
  PEXELS_API_KEY?: string;
  PIXABAY_API_KEY?: string;
  UNSPLASH_ACCESS_KEY?: string;
  COVERR_KEY?: string;
  SMITHSONIAN_KEY?: string;
  JAMENDO_CLIENT_ID?: string;
  MAPILLARY_TOKEN?: string;
  /** World Labs Atlas, for a film location's 3D set (ADR-0057). */
  WLT_API_KEY?: string;
}

/**
 * Stock keys only; never pass gateway/provider-generation credentials to the
 * archive client. The names are the contracts' list of the keys the engine
 * reads, which the gateway answers at GET /api/keys (#238).
 */
export const ARCHIVE_ENV_KEYS = ARCHIVE_KEY_NAMES;

/**
 * The addresses a key or a token is sent to, which the studio reads: from the
 * environment it is started with alone (ADR-0114). A .env that names one is
 * refused when that address is needed, never followed.
 */
export const ENVIRONMENT_ONLY = ["AVG_GATEWAY_URL", "WLT_API_BASE_URL"] as const;

// ── Client types ────────────────────────────────────────────────────────────

export interface ServiceClients {
  /** Whether all clients are healthy. */
  healthy: boolean;
  /** Per-service health status. */
  health: Record<string, ServiceHealth>;
  /**
   * The providers' keys the gateway reads, by name and whether each is set
   * (GET /api/keys, #238). Not part of `healthy`: a key the work does not
   * need is not a fault. Set says set, never that a provider takes the key.
   */
  keys?: ProviderKeysReport;
}

export interface ProviderKeysReport {
  listed: { name: string; provider: string; set: boolean; source: "environment" | "env-file" | null }[];
  note: string;
}

const KEYS_NOTE = "Whether the agent the gateway starts has each key, in its environment or in the .env it reads keys from (source), not that the provider takes it: POST /api/keys/fal/check asks fal, the one provider with a check that does no work.";

export interface ServiceHealth {
  available: boolean;
  message: string;
  checkedAt: string;
}

// ── Configuration resolution ────────────────────────────────────────────────

const DEFAULT_LIBRARY_ROOT = path.resolve(process.cwd(), "library");
/** Where the gateway listens when nothing says another address. */
export const DEFAULT_GATEWAY_URL = "http://127.0.0.1:5198";
/**
 * Where the voice worker listens.
 *
 * This said 5199 while the two places that actually synthesize speech said
 * 5197, and mise binds the worker to 5197 precisely so the studio and the
 * worker agree. The health check was therefore probing a port nothing listens
 * on: `pva_health` reported the TTS worker unreachable while synthesis worked
 * perfectly, which reads as a broken worker rather than a wrong number.
 * Exported so the synthesis paths share it instead of repeating it.
 */
export const DEFAULT_TTS_WORKER_URL = "http://127.0.0.1:5197";

/** The file the studio's keys are read from beside the environment: `envFile`, else the .env of the folder the studio runs in. */
export const envFilePath = (envFile = process.env.SERGIO_ENV_FILE): string => (envFile ? path.resolve(envFile) : path.resolve(process.cwd(), ".env"));

/** That file's text; empty without one. Never log it. */
async function envFileText(envFile = process.env.SERGIO_ENV_FILE): Promise<string> {
  // Nothing is asked with what a start folder that is held gives, and what is there may not be a file to read at all.
  if (!envFile && isHeld()) return "";
  try {
    return await fs.readFile(envFilePath(envFile), "utf-8");
  } catch {
    // A project-local .env is optional. Environment variables remain primary.
    return "";
  }
}

/** What that file gives the names in `names`; nothing without one. Never log it. */
export async function readEnvFile(names: Iterable<string>, envFile = process.env.SERGIO_ENV_FILE): Promise<Map<string, string>> {
  return parseEnvFile(await envFileText(envFile), names);
}

/**
 * Read environment overrides (never logs values): the environment first,
 * then the .env of the folder the studio runs in, or the file
 * SERGIO_ENV_FILE names (the gateway names its checkout's for the sessions
 * it starts in the library), or `envFile`.
 */
export async function readEnv(envFile = process.env.SERGIO_ENV_FILE): Promise<EnvOverrides> {
  return overridesOf(await studioEnvironment(envFile));
}

/**
 * What is taken from that file: all that it may hold (@av/start-environment's
 * FILE_NAMES) but the harness's keys. The gateway's GET /api/keys reads the
 * same file for the keys among them, in the same way (#238).
 */
const TAKEN_FROM_FILE: readonly string[] = FILE_NAMES.map(([name]) => name).filter((name) => !HARNESS_NAMES.includes(name));

/**
 * The environment the studio's own code reads its keys and settings from: the
 * process's, and beside it what that .env gives of the names taken there. The
 * process's own is left as it is, so nothing the studio starts is given more.
 * Whatever reads one of those names reads it here, at each use.
 */
export async function studioEnvironment(envFile = process.env.SERGIO_ENV_FILE): Promise<NodeJS.ProcessEnv> {
  return beside(await readEnvFile(TAKEN_FROM_FILE, envFile));
}

function beside(file: Map<string, string>): NodeJS.ProcessEnv {
  // By name too: Windows takes a variable in any case from the environment itself, and not from a copy of it.
  const own = Object.fromEntries(TAKEN_FROM_FILE.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]])));
  return { ...process.env, ...own, ...Object.fromEntries([...besideEnvironment(process.env, file)].filter(([name]) => TAKEN_FROM_FILE.includes(name))) };
}

function overridesOf(env: NodeJS.ProcessEnv): EnvOverrides {
  return {
    AVG_LIBRARY_ROOT: env.AVG_LIBRARY_ROOT,
    AVG_GATEWAY_TOKEN: env.AVG_GATEWAY_TOKEN,
    FAL_KEY: env.FAL_KEY || env.FAL_API_KEY,
    AVG_TTS_WORKER_URL: env.AVG_TTS_WORKER_URL,
    ...Object.fromEntries(ARCHIVE_ENV_KEYS.map((key) => [key, env[key]])),
    [ATLAS_KEY_NAME]: env[ATLAS_KEY_NAME],
    ELEVENLABS_API_KEY: env.ELEVENLABS_API_KEY,
    FREESOUND_API_KEY: env.FREESOUND_API_KEY || env.FREESOUND_API_TOKEN,
  };
}

/**
 * The address `name` (of ENVIRONMENT_ONLY) as the environment gives it, or
 * undefined when nothing names it. Refused when only a .env the studio reads
 * names it, or a file of the folder the process started in does. `file` is what
 * that .env names, when it was read already.
 */
export async function environmentAddress(name: (typeof ENVIRONMENT_ONLY)[number], file?: Map<string, string>): Promise<string | undefined> {
  const own = ownAddress(name);
  if (own === undefined && (file ?? (await readEnvFile([name]))).get(name)) {
    throw new Error(`${envFilePath()} names ${name}, which says where a key or a token is sent: it is taken only from the environment the process is started with, so nothing was asked. ` +
      `Take ${name} out of that file, and if it is yours set it in the environment before you start`);
  }
  return own;
}

/** Where the gateway is and the token it takes, for whatever asks it; refused when its address is not the person's, or a file of the start folder decides anything (ADR-0114). */
export function gatewayOf(config: StudioConfig): { url: string; token: string } {
  holdStart();
  if (config.gatewayRefused) throw new Error(config.gatewayRefused);
  return { url: config.gatewayUrl, token: config.gatewayToken };
}

/**
 * Resolve the studio configuration.
 *
 * Precedence: environment > defaults > project-local discovery.
 */
export async function resolveConfig(): Promise<StudioConfig> {
  // one read of the file, for the keys and for what it names that is not taken
  const NOT_TAKEN = ["AVG_LIBRARY_ROOT", "AVG_TTS_WORKER_URL"];
  const text = await envFileText();
  const inFile = parseEnvFile(text, [...TAKEN_FROM_FILE, ...NOT_TAKEN, "AVG_GATEWAY_URL"]);
  const env = overridesOf(beside(inFile));
  const diagnostics: ConfigDiagnostic[] = [];

  // Library root
  let libraryRoot = env.AVG_LIBRARY_ROOT ?? DEFAULT_LIBRARY_ROOT;
  try {
    await fs.access(libraryRoot);
    diagnostics.push({
      level: "info",
      key: "libraryRoot",
      message: `Library root found at ${libraryRoot}`,
    });
  } catch {
    diagnostics.push({
      level: "warning",
      key: "libraryRoot",
      message: `Library root ${libraryRoot} does not exist`,
    });
  }

  // Named in the file of the keys, and not taken from it: said, never passed over in silence.
  for (const name of NOT_TAKEN) {
    if (process.env[name] === undefined && inFile.get(name)) {
      diagnostics.push({ level: "warning", key: name, message: `${envFilePath()} names ${name}, which is taken only from the environment: it is not followed. Read the line, take it out of that file, and if it is yours set it in the environment you start from` });
    }
  }

  for (const one of otherCaseIn(text)) diagnostics.push({ level: "warning", key: one.written, message: `${envFilePath()} ${otherCaseWords(one)}` });

  // Gateway token
  let gatewayUrl = DEFAULT_GATEWAY_URL;
  let gatewayRefused: string | undefined;
  try {
    gatewayUrl = (await environmentAddress("AVG_GATEWAY_URL", inFile)) ?? DEFAULT_GATEWAY_URL;
  } catch (e) {
    gatewayRefused = e instanceof Error ? e.message : String(e);
    diagnostics.push({ level: "error", key: "gatewayUrl", message: gatewayRefused });
  }
  let gatewayToken = env.AVG_GATEWAY_TOKEN ?? "";
  if (!gatewayToken) {
    // Try reading from .gateway-token file
    try {
      const tokenFile = path.resolve(process.cwd(), ".gateway-token");
      gatewayToken = (await readHeldText("settings", tokenFile)).trim();
      diagnostics.push({
        level: "info",
        key: "gatewayToken",
        message: "Gateway token read from .gateway-token",
      });
    } catch {
      diagnostics.push({
        level: "warning",
        key: "gatewayToken",
        message: "No gateway token found (set AVG_GATEWAY_TOKEN or create .gateway-token)",
      });
    }
  }

  // fal key
  const falKeyRef = env.FAL_KEY ?? "";
  if (falKeyRef) {
    diagnostics.push({
      level: "info",
      key: "falKey",
      message: "fal.ai key configured via FAL_KEY",
    });
  } else {
    diagnostics.push({
      level: "warning",
      key: "falKey",
      message: "fal.ai key not configured (set FAL_KEY)",
    });
  }

  // TTS worker
  const ttsWorkerUrl = env.AVG_TTS_WORKER_URL ?? DEFAULT_TTS_WORKER_URL;
  diagnostics.push({
    level: "info",
    key: "ttsWorkerUrl",
    message: `TTS worker URL: ${shownAddress(ttsWorkerUrl)}`,
  });

  const config: StudioConfig = {
    libraryRoot,
    gatewayUrl,
    gatewayToken,
    ...(gatewayRefused ? { gatewayRefused } : {}),
    falKeyRef,
    ttsWorkerUrl,
    graphicsRendererPath: "studio-graphics-renderer",
    ffmpegComposerPath: "ffmpeg-video-composer",
    resolved: true,
    diagnostics,
  };

  return config;
}

/**
 * Is the agent's library root one the gateway actually serves?
 *
 * The two resolve their libraries independently — the agent from
 * `AVG_LIBRARY_ROOT` or `./library` relative to wherever Pi was started, the
 * gateway from `libraryRoots` in its config — and nothing has ever compared
 * them. Starting Pi from the wrong directory therefore produced into a library
 * the studio does not serve: a complete episode, images and narration and a
 * finished render, invisible in a workspace that reported itself empty. Neither
 * side errored, because from each side alone nothing was wrong.
 *
 * Paths are compared as already-resolved strings; callers pass real paths.
 */
export function describeLibraryVisibility(
  libraryRoot: string,
  gatewayRoots: string[],
): { visible: boolean; message: string } {
  if (gatewayRoots.length === 0) {
    return { visible: false, message: "Gateway reports no library roots: name the library in `libraryRoots` of the gateway's configuration, or in the AVG_LIBRARY_ROOT it is started with, and start it again" };
  }
  const contained = gatewayRoots.some(
    (root) => libraryRoot === root || libraryRoot.startsWith(`${root}${path.sep}`),
  );
  if (contained) {
    return { visible: true, message: `Served by the gateway (${libraryRoot})` };
  }
  return {
    visible: false,
    message:
      `Library root ${libraryRoot} is NOT served by the gateway ` +
      `(serving: ${gatewayRoots.join(", ")}). Work produced here will not appear ` +
      `in the studio. Set AVG_LIBRARY_ROOT, or start Pi from the directory whose ` +
      `library the gateway serves.`,
  };
}

/** Where the token the gateway was asked with was read from, in resolveConfig's order. Never the token. */
async function gatewayTokenPlace(token: string): Promise<string> {
  if (beside(new Map()).AVG_GATEWAY_TOKEN === token) return "AVG_GATEWAY_TOKEN from the environment";
  if ((await readEnvFile(["AVG_GATEWAY_TOKEN"])).get("AVG_GATEWAY_TOKEN") === token) {
    return `AVG_GATEWAY_TOKEN from ${process.env.SERGIO_ENV_FILE ? "the file SERGIO_ENV_FILE names" : "the .env of the folder the agent runs in"}`;
  }
  return "the token from .gateway-token of the folder the agent runs in";
}

/** Whether the gateway refused the name it was called by, before it looked at any token (ADR-0071). */
const nameRefused = (status: number, body: unknown) =>
  status === 403 && (body as { details?: { reason?: unknown } } | null)?.details?.reason === "UNKNOWN_HOST";

const NAME_REFUSED = "The gateway does not answer under the name it was called by (403): in AVG_GATEWAY_URL call it by 127.0.0.1 or localhost and its port, or list that name in `allowedHosts` of its configuration and start it again";

/** Why the gateway did not say its library roots, and what to do: its refusal of the token is not a gateway with none (#118). */
async function rootsNotSaid(status: number, token: string, body: unknown): Promise<string> {
  if (nameRefused(status, body)) return NAME_REFUSED;
  if (status !== 401 && status !== 403) return `The gateway did not say which library it serves: HTTP ${status}. Its log says why`;
  const kept = "(the gateway keeps it in the file its `token.file` names, by default `.gateway-token` where it was started), then start the agent again";
  if (!token) return `The gateway asks for a token and the agent has none (${status}): set AVG_GATEWAY_TOKEN to the gateway's token ${kept}`;
  return `The gateway refused the agent's token (${status}): ${await gatewayTokenPlace(token)} is not the gateway's. Put the gateway's token there ${kept}`;
}

/** Resolve a path for comparison, tolerating one that does not exist yet. */
async function realpathOrSelf(target: string): Promise<string> {
  try {
    return await fs.realpath(target);
  } catch {
    return path.resolve(target);
  }
}

/**
 * Check health of all configured services.
 * No background processes are started — each check is a single probe.
 */
export async function checkServiceHealth(
  config: StudioConfig,
): Promise<ServiceClients> {
  const health: Record<string, ServiceHealth> = {};
  const now = new Date().toISOString();

  // Library root
  try {
    await fs.access(config.libraryRoot);
    health["library"] = { available: true, message: "Accessible", checkedAt: now };
  } catch {
    health["library"] = { available: false, message: "Not accessible", checkedAt: now };
  }

  // Gateway
  try {
    const res = await fetch(`${gatewayOf(config).url}/health`, {
      signal: AbortSignal.timeout(2000),
    });
    health["gateway"] = {
      available: res.ok,
      message: res.ok ? "Healthy" : nameRefused(res.status, await res.json().catch(() => null)) ? NAME_REFUSED : `Status ${res.status}`,
      checkedAt: now,
    };
  } catch {
    health["gateway"] = { available: false, message: config.gatewayRefused ?? `Unreachable at ${shownAddress(config.gatewayUrl)}: start the gateway, or set AVG_GATEWAY_URL in the environment to where it listens`, checkedAt: now };
  }

  // Does the gateway serve the library this agent writes to? Only answerable
  // when the gateway is up; an unreachable gateway is already reported above.
  if (health["gateway"]?.available) {
    try {
      const { url: gatewayUrl, token } = gatewayOf(config);
      const res = await fetch(`${gatewayUrl}/`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(2000),
      });
      const info = (res.ok ? await res.json() : {}) as { libraryRoots?: unknown };
      const roots = Array.isArray(info.libraryRoots)
        ? info.libraryRoots.filter((r): r is string => typeof r === "string")
        : [];
      const verdict = res.ok
        ? describeLibraryVisibility(await realpathOrSelf(config.libraryRoot), roots)
        : { visible: false, message: await rootsNotSaid(res.status, token, await res.json().catch(() => null)) };
      health["library-visibility"] = {
        available: verdict.visible,
        message: verdict.message,
        checkedAt: now,
      };
    } catch {
      health["library-visibility"] = {
        available: false,
        message: "Could not read the gateway's library roots: it stopped answering, or its answer was not one. Ask again, and look at its log if it lasts",
        checkedAt: now,
      };
    }
  }

  // TTS worker: no secret is sent to it, and it is not asked either while the gateway may not be
  try {
    holdStart();
    const res = await fetch(`${config.ttsWorkerUrl}/health`, {
      signal: AbortSignal.timeout(2000),
    });
    health["tts-worker"] = {
      available: res.ok,
      message: res.ok ? "Healthy" : `Status ${res.status}`,
      checkedAt: now,
    };
  } catch (e) {
    health["tts-worker"] = { available: false, message: e instanceof StartFolderError ? e.message : "Unreachable", checkedAt: now };
  }

  const keys = health["gateway"]?.available ? await listGatewayKeys(config) : undefined;
  const allHealthy = Object.values(health).every((h) => h.available);

  return {
    healthy: allHealthy,
    health,
    ...(keys ? { keys } : {}),
  };
}

/** The gateway's GET /api/keys: names and whether each is set; no value is ever in it. */
async function listGatewayKeys(config: StudioConfig): Promise<ProviderKeysReport> {
  try {
    const { url: gatewayUrl, token } = gatewayOf(config);
    const res = await fetch(`${gatewayUrl}/api/keys`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return { listed: [], note: `The gateway did not list the keys: HTTP ${res.status}` };
    const body = (await res.json()) as { keys?: unknown };
    const listed = (Array.isArray(body.keys) ? body.keys : [])
      .filter((k): k is { name: string; provider: string; set: boolean; source?: unknown } =>
        typeof k === "object" && k !== null && typeof k.name === "string" && typeof k.provider === "string" && typeof k.set === "boolean")
      .map(({ name, provider, set, source }) => ({ name, provider, set, source: source === "environment" || source === "env-file" ? (source as "environment" | "env-file") : null }));
    return { listed, note: KEYS_NOTE };
  } catch {
    return { listed: [], note: "The gateway did not list the keys: unreachable" };
  }
}
