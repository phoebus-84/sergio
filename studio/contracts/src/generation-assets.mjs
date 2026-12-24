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
// And what a run's lines on the ledger add up to. Reads no file.
// ---------------------------------------------------------------------------

export const PROMPTS_DIR = "prompts";
const PROMPT_EXTENSION = ".txt";

/** Each name of an asset's path: a file's, never hidden, never a way out. */
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_. -]{0,199}$/;

/** Whether a text names an asset of a unit. */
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

/** What the record of a generation is called: beside the file under the asset's name, or under the file's own. */
const BESIDE_ASSET = [".provenance.json", ".synthesis.json", ".sound.json"];
const BESIDE_FILE = [".music.json", ".comfyui.json", ".clean.json"];

/** The asset a record is of, when a path is a generation's record; null when it is none. */
export function assetOfRecord(path) {
  for (const suffix of BESIDE_ASSET) if (path.endsWith(suffix)) return path.slice(0, -suffix.length);
  for (const suffix of BESIDE_FILE) if (path.endsWith(suffix)) return assetOfFile(path.slice(0, -suffix.length));
  return null;
}

/** What an asset is, by where it is and what its files are called. */
export function kindOfAsset(asset, extensions = []) {
  const found = extensions.map((extension) => extension.toLowerCase());
  if (found.some((extension) => ["png", "jpg", "jpeg", "webp", "gif"].includes(extension))) return "image";
  if (found.some((extension) => ["mp4", "mov", "webm", "mkv"].includes(extension))) return "video";
  if (found.some((extension) => ["glb", "gltf", "fbx", "obj", "ply"].includes(extension))) return "model3d";
  if (asset.startsWith("assets/images/")) return "image";
  if (asset.startsWith("assets/video/")) return "video";
  if (asset.startsWith("artifacts/narration/")) return "voice";
  if (asset.startsWith("music/")) return "music";
  if (asset.startsWith("assets/models/")) return "model3d";
  return "sound";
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
