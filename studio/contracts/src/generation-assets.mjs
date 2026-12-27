// ---------------------------------------------------------------------------
// How an asset of a unit is named, and where its prompt is (ADR-0105)
// ---------------------------------------------------------------------------
// An asset is a place in its unit: the path of its file from the unit's
// folder, without the extension (`assets/images/s1`), since who draws it
// decides that. So a scene's picture, a panel's, a shot's clip and a line of
// narration are named by one rule, whatever their pipeline calls them.
//
// Its prompt is a text of the unit, `prompts/<asset>.txt`: the text last sent,
// or prepared, for it. Its versions are the history's, as any file's.
//
// What a run's lines on the ledger add up to; and what a line keeps of
// parameters too long for it. Reads no file.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";

export const PROMPTS_DIR = "prompts";
const PROMPT_EXTENSION = ".txt";

/** Each name of an asset's path: a file's, never hidden, never a way out. */
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_. -]{0,199}$/;

/** How a tool takes the name of an asset it makes, a scene's, a shot's, a sound's: one rule, every generating tool's. */
const GIVEN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
export const isGivenName = (name, most = 64) => typeof name === "string" && name.length <= most && GIVEN.test(name);

/** Whether a text names an asset of a unit: a place, which a file may have that no tool named. */
export const isAsset = (asset) => typeof asset === "string" && asset.length <= 1024 && asset.split("/").length > 1 && asset.split("/").every((name) => NAME.test(name));

/** The asset a file is of: its path without its extension. */
export const assetOfFile = (path) => path.replace(/\.[^./]+$/, "");

/** Where an asset's prompt is, in its unit. */
export const promptPathOf = (asset) => `${PROMPTS_DIR}/${asset}${PROMPT_EXTENSION}`;

/** The asset a path under `prompts/` is the prompt of; null when it is none. */
export function assetOfPrompt(path) {
  if (!path.startsWith(`${PROMPTS_DIR}/`) || !path.endsWith(PROMPT_EXTENSION)) return null;
  const asset = path.slice(PROMPTS_DIR.length + 1, -PROMPT_EXTENSION.length);
  return isAsset(asset) ? asset : null;
}

/** The name held while a run works (`withNameHeld`): who reads that it is held knows it is at work. */
export const runName = (id) => `the run ${id}`;

/** What the record of a generation is called: beside the file under the asset's name, or under the file's own. */
const BESIDE_ASSET = [".provenance.json", ".synthesis.json", ".sound.json"];
const BESIDE_FILE = [".music.json", ".comfyui.json", ".clean.json"];

/** The asset a record is of, when a path is a generation's record; null when it is none. */
export function assetOfRecord(path) {
  for (const suffix of BESIDE_ASSET) if (path.endsWith(suffix)) return path.slice(0, -suffix.length);
  for (const suffix of BESIDE_FILE) if (path.endsWith(suffix)) return assetOfFile(path.slice(0, -suffix.length));
  return null;
}

/**
 * What an asset is, by where it is and what its files are called: for one no
 * run says (a run's line says what its tool makes). `unknown` when neither
 * tells.
 */
export function kindOfAsset(asset, extensions = []) {
  const found = extensions.map((extension) => extension.toLowerCase());
  if (found.some((extension) => ["png", "jpg", "jpeg", "webp", "gif"].includes(extension))) return "image";
  if (found.some((extension) => ["mp4", "mov", "webm", "mkv"].includes(extension))) return "video";
  if (found.some((extension) => ["glb", "gltf", "fbx", "obj", "ply", "spz", "blend"].includes(extension))) return "model3d";
  if (asset.startsWith("assets/images/")) return "image";
  if (asset.startsWith("assets/video/")) return "video";
  if (asset.startsWith("artifacts/narration/")) return "voice";
  if (asset.startsWith("music/")) return "music";
  if (/^assets\/(?:models|motion)\//.test(asset)) return "model3d";
  if (/^assets\/(?:sounds|audio)\//.test(asset) || found.some((extension) => ["wav", "mp3", "m4a", "flac", "ogg"].includes(extension))) return "sound";
  return "unknown";
}

/** The longest text a line of the journal keeps of a run's parameters, and the most they take in it together, as JSON. */
export const MAX_LINE_TEXT = 16 * 1024;
export const MAX_LINE_PARAMS = 64 * 1024;

const sizeOf = (value) => Buffer.byteLength(JSON.stringify(value) ?? "");

/**
 * A run's parameters as a line keeps them: whole, but for the texts that are
 * too long, or that together are, the longest first. Each of those is taken
 * out, and said in `left` by its place, its bytes and their SHA-256. When
 * what is left is still too much, it is left out whole (`$`). `texts` is what
 * was taken out, by its place, for the caller to keep (run-texts.mjs); all of
 * the parameters, as JSON, at `$`.
 */
export function boundedParams(params) {
  let size = sizeOf(params);
  const texts = [];
  const walk = (value, at) => {
    if (typeof value === "string") texts.push({ at, bytes: Buffer.byteLength(value), value });
    else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) walk(item, Array.isArray(value) ? `${at}[${key}]` : `${at}.${key}`);
  };
  walk(params, "$");
  texts.sort((a, b) => b.bytes - a.bytes);
  const out = new Map();
  for (const one of texts) {
    if (one.bytes <= MAX_LINE_TEXT && size <= MAX_LINE_PARAMS) break;
    out.set(one.at, one);
    size -= sizeOf(one.value);
  }
  if (out.size === 0 && size <= MAX_LINE_PARAMS) return { params, left: [], texts: new Map() };
  const said = (at, text) => ({ at, bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex") });
  const without = (value, at) => {
    if (Array.isArray(value)) return value.map((item, i) => (out.has(`${at}[${i}]`) ? null : without(item, `${at}[${i}]`)));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => (out.has(`${at}.${key}`) ? [] : [[key, without(item, `${at}.${key}`)]])));
  };
  const kept = without(params, "$");
  const left = [...out.values()].map(({ at, value }) => said(at, value)).sort((a, b) => (a.at < b.at ? -1 : 1));
  if (left.length <= 100 && sizeOf(kept) + sizeOf(left) <= 2 * MAX_LINE_PARAMS) {
    return { params: kept, left, texts: new Map(left.map(({ at }) => [at, out.get(at).value])) };
  }
  const whole = JSON.stringify(params);
  return { params: {}, left: [said("$", whole)], texts: new Map([["$", whole]]) };
}

/**
 * What a run's lines on the ledger add up to (ADR-0105): what was put aside,
 * and what was settled. `reserved` is null when nothing was, or when a price
 * was not known; `settled` is null when there is nothing on the ledger, and
 * while something put aside is open. What was released cost nothing. Several
 * currencies are not added: null.
 */
export function moneyOfSpends(events) {
  const spends = new Map();
  for (const { type, data } of events) {
    if (typeof data?.reserveId !== "string") continue;
    if (type === "spend-reserved" && !spends.has(data.reserveId)) spends.set(data.reserveId, { estimate: data.priced === false ? null : data.estimate, cost: null });
    else if (type === "spend-settled" || type === "spend-released") {
      const spend = spends.get(data.reserveId);
      if (spend && !spend.cost) spend.cost = type === "spend-settled" ? data.cost : { currency: spend.estimate?.currency ?? "USD", micros: 0 };
    }
  }
  const all = [...spends.values()];
  return { reserved: total(all.map(({ estimate }) => estimate)), settled: total(all.map(({ cost }) => cost)), open: all.some(({ cost }) => !cost) };
}

function total(amounts) {
  if (amounts.length === 0 || amounts.some((amount) => !amount || !Number.isSafeInteger(amount.micros) || amount.currency !== amounts[0].currency)) return null;
  return { currency: amounts[0].currency, micros: amounts.reduce((sum, { micros }) => sum + micros, 0) };
}
