// ---------------------------------------------------------------------------
// Filesystem pipeline loader
// ---------------------------------------------------------------------------
// Reads YAML pipeline definitions from the filesystem.
// Searches built-in pipelines first, then the library's `pipelines/` folders
// on the unit's path (library, project, series).

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { load as loadYaml } from "js-yaml";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ErrorObject } from "ajv";

const require = createRequire(import.meta.url);
const addFormats = require("ajv-formats") as (ajv: Ajv2020) => Ajv2020;
import type {
  PipelineDefinition,
  PipelineLoader,
  StageDefinition,
  CapabilityRequest,
  ArtifactRef,
  SkillRef,
  PipelineExtends,
} from "./types.js";
import { contractToKind } from "../artifacts/kinds.js";
import { channelPath, projectKind, seriesPath, SELF } from "@studio/contracts/src/layout.mjs";
import { readHeldText } from "@studio/contracts/src/held-files.mjs";
import { whyNotRead } from "@studio/contracts/src/regular-file.mjs";
import { isManifestName, notOne, untoldBy, untoldWords, type FolderRead } from "./untold.js";

// ── YAML schema types ───────────────────────────────────────────────────────

interface YamlPipeline {
  pipeline: {
    id: string;
    version: string;
    description?: string;
    extends?: { pipeline: string; version?: string };
    capabilities?: { id: string; version: string }[];
    stages?: YamlStage[];
  };
}

interface YamlStage {
  id: string;
  name: string;
  description?: string;
  capability?: string;
  asks?: string[];
  inputs?: { contract: string; version: string }[];
  outputs?: { contract: string; version: string }[];
  gates?: {
    autopilot?: boolean;
    review?: string;
    retry_on_failure?: number;
  };
  skills?: { skill: string; version: string }[];
  depends_on?: string[];
  type?: string;
}

// ── Conversion helpers ──────────────────────────────────────────────────────

function toArtifactRefs(
  items: { contract: string; version: string }[] | undefined,
): ArtifactRef[] {
  if (!items) return [];
  return items.map((item) => ({
    kind: contractToKind(item.contract),
    label: item.contract,
  }));
}

function toCapabilityRequest(capability: string | undefined, capabilities: YamlPipeline["pipeline"]["capabilities"] | undefined): CapabilityRequest[] {
  const requests: CapabilityRequest[] = [];
  if (capability) {
    // Find the capability details from pipeline-level capabilities list
    const details = capabilities?.find((c) => c.id === capability);
    requests.push({
      capability,
      params: details ? { version: details.version } : undefined,
    });
  }
  return requests;
}

function toStageDef(yaml: YamlStage, pipelineCaps: YamlPipeline["pipeline"]["capabilities"]): StageDefinition {
  return {
    id: yaml.id,
    name: yaml.name,
    type: (yaml.type === "editorial" || yaml.type === "capability") ? yaml.type as "editorial" | "capability" : "editorial",
    capabilities: toCapabilityRequest(yaml.capability, pipelineCaps),
    ...(yaml.asks ? { asks: [...yaml.asks] } : {}),
    dependsOn: yaml.depends_on ?? [],
    produces: toArtifactRefs(yaml.outputs),
    consumes: toArtifactRefs(yaml.inputs),
    // Parsed since the loader was written, and dropped here until avg-qr4.1:
    // the manifests declared gates that nothing could read.
    gates: {
      autopilot: yaml.gates?.autopilot ?? true,
      review: yaml.gates?.review ?? "none",
      retryOnFailure: yaml.gates?.retry_on_failure ?? 0,
    },
  };
}

function toSkillRefs(stages: YamlStage[] | undefined): SkillRef[] {
  const seen = new Set<string>();
  const refs: SkillRef[] = [];
  for (const stage of stages ?? []) {
    for (const skill of stage.skills ?? []) {
      if (!seen.has(skill.skill)) {
        seen.add(skill.skill);
        refs.push({ name: skill.skill, path: `skills/${skill.skill}.md` });
      }
    }
  }
  return refs;
}

function toPipelineDef(_fullPath: string, yaml: YamlPipeline): PipelineDefinition {
  const p = yaml.pipeline;
  let extendsRef: PipelineExtends | undefined;
  if (p.extends) {
    extendsRef = {
      pipeline: p.extends.pipeline,
      version: p.extends.version,
    };
  }

  return {
    name: p.id,
    version: p.version,
    extends: extendsRef,
    stages: (p.stages ?? []).map((s) => toStageDef(s, p.capabilities)),
    skills: toSkillRefs(p.stages),
  };
}

// ── Schema validation ───────────────────────────────────────────────────────

const schemaPath = require.resolve(
  "@studio/contracts/schemas/v1alpha1/pipeline-manifest.schema.json",
);
const pipelineManifestSchema = JSON.parse(readFileSync(schemaPath, "utf-8"));

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
ajv.addSchema(pipelineManifestSchema);
const validateManifest = ajv.getSchema(`${pipelineManifestSchema.$id}#/$defs/PipelineManifest`)!;

function validateYamlPipeline(raw: unknown): string[] | null {
  if (!validateManifest(raw)) {
    return (validateManifest.errors ?? []).map(
      (err: ErrorObject) => `${err.instancePath || "/"} ${err.message}`,
    );
  }
  return null;
}

/** A manifest as parsed, as the pipeline it declares; null when it is none, as the loader skips it. */
export function pipelineIn(raw: unknown): PipelineDefinition | null {
  const id = (raw as YamlPipeline | null | undefined)?.pipeline?.id;
  return !id || validateYamlPipeline(raw) ? null : toPipelineDef("", raw as YamlPipeline);
}

/** Whether nothing at all has the name; a link to nothing has it. */
const isAbsent = (place: string): Promise<boolean> =>
  fs.lstat(place).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT");

/**
 * What a file of a `pipelines/` folder is, by its text: a pipeline; `unread`,
 * with what is wrong with it, one that cannot be taken as one; or null, a YAML
 * file that is something else (format.yaml, a config).
 */
export function manifestIn(content: string): { definition: PipelineDefinition } | { unread: string[]; schema?: true } | null {
  let raw: unknown;
  try {
    raw = loadYaml(content);
  } catch (error) {
    return { unread: [error instanceof Error ? error.message : String(error)] };
  }
  if (!(raw as YamlPipeline | null)?.pipeline?.id) {
    // One that lost its id, or everything, was one.
    return raw === null || typeof raw !== "object" || "pipeline" in raw ? { unread: ["it says no pipeline's id"] } : null;
  }
  const problems = validateYamlPipeline(raw);
  return problems ? { unread: problems, schema: true } : { definition: toPipelineDef("", raw as YamlPipeline) };
}

// ── Loader implementation ───────────────────────────────────────────────────

export class FileSystemPipelineLoader implements PipelineLoader {
  private definitions = new Map<string, PipelineDefinition>();
  /** The one reading of the folders, which every question waits for the end of: answered before it, a pipeline is missed or is another's. */
  private scanned: Promise<void> | undefined;
  /**
   * What the folders hold as a manifest and could not be taken as one: a file
   * that cannot be read, does not parse or does not hold to the schema, and a
   * folder that cannot be listed. A pipeline found without it may be another's
   * of the same id (ADR-0135).
   */
  readonly unread: string[] = [];
  /** Each of the folders as it was read, in their order: what each defines, and what in it could not be opened (untold.ts). */
  private readonly folders: FolderRead[] = [];

  constructor(
    private readonly searchPaths: string[],
    private readonly log?: (msg: string) => void,
    private readonly libraryRoot?: string,
  ) {}

  async load(
    name: string,
    _version?: string,
  ): Promise<PipelineDefinition | null> {
    await (this.scanned ??= this.scan());
    return this.definitions.get(name) ?? null;
  }

  async untold(name: string): Promise<string | null> {
    await (this.scanned ??= this.scan());
    const found = untoldBy(name, this.folders);
    return found && untoldWords(this.libraryRoot ?? path.dirname(found.file), name, found);
  }

  async list(): Promise<string[]> {
    await (this.scanned ??= this.scan());
    return [...this.definitions.keys()];
  }

  private async scan(): Promise<void> {
    const seen = new Set<string>();

    for (const searchPath of this.searchPaths) {
      this.folders.push({ extended: new Map(), notOpened: [] });
      await this.scanDirectory(searchPath, seen);
    }

    this.log?.(`FileSystemPipelineLoader: loaded ${this.definitions.size} pipeline(s)`);
  }

  private async scanDirectory(
    dirPath: string,
    seen: Set<string>,
  ): Promise<void> {
    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        // A name that begins with a dot is no pipeline's, a file's or a folder's:
        // a system or an editor leaves such beside what a person wrote.
        if (entry.name.startsWith(".")) continue;
        const named = isManifestName(entry.name);
        // A folder or a link by a manifest's name is none that is read.
        if (named && !entry.isFile()) this.notOpened(path.join(dirPath, entry.name), notOne(entry));
        if (entry.isFile() && named) {
          const fullPath = path.join(dirPath, entry.name);
          if (seen.has(fullPath)) continue;
          seen.add(fullPath);
          await this.loadFile(fullPath);
        } else if (entry.isDirectory() && entry.name !== "node_modules") {
          await this.scanDirectory(path.join(dirPath, entry.name), seen);
        }
      }
    } catch (error) {
      // Directory doesn't exist — skip. One that is there and cannot be listed is said.
      if (!await isAbsent(dirPath)) this.notOpened(dirPath, (error as NodeJS.ErrnoException).code === "ENOTDIR" ? "it is no folder" : whyNotRead(error));
    }
  }

  private notOpened(file: string, why: string): void {
    this.unread.push(file);
    this.folders.at(-1)!.notOpened.push({ file, why });
  }

  private async loadFile(fullPath: string): Promise<void> {
    let read: ReturnType<typeof manifestIn>;
    try {
      read = manifestIn(await readHeldText("pipeline", fullPath));
    } catch (err) {
      this.notOpened(fullPath, whyNotRead(err));
      this.log?.(`  WARNING: Failed to load ${fullPath}: ${whyNotRead(err)}`);
      return;
    }
    if (read === null) return;
    if ("unread" in read) {
      this.unread.push(fullPath);
      this.log?.(read.schema
        ? `  WARNING: ${path.basename(fullPath)} failed schema validation:\n    ${read.unread.join("\n    ")}`
        : `  WARNING: Failed to load ${fullPath}: ${read.unread.join("; ")}`);
      return;
    }
    const def = read.definition;
    this.definitions.set(def.name, def);
    this.folders.at(-1)!.extended.set(def.name, def.extends?.pipeline);
    this.log?.(`  ${def.name} @ ${def.version} from ${path.basename(fullPath)}`);
  }
}

/** The production unit whose pipeline is asked: a channel's episode, or a film, scene or shot. */
export interface PipelineScope {
  channel: string;
  series: string;
  episode?: string;
}

/** The name of the folder a library keeps its own pipelines in, at any level. */
export const LIBRARY_PIPELINES_FOLDER = "pipelines";

/**
 * Where a library keeps pipelines for one unit, from the farthest to the
 * nearest: the library's `pipelines/`, its project's (a channel or a film),
 * and its series' (a scene's, in a film). Read in this order, so the nearest
 * declaration of an id wins, as a `settings.yaml` does.
 *
 * Only these are read (#253). The loader used to be given the library's root
 * and scanned all of it — every folder of every unit, every YAML file in them
 * parsed — at each status reading, so one reading cost as much as the
 * library was large. The folders here do not grow with the units a library
 * holds. A pipeline file anywhere else in the library is not a pipeline.
 */
export function libraryPipelineFolders(libraryRoot: string, scope?: PipelineScope): string[] {
  const root = path.resolve(libraryRoot);
  const folders = [path.join(root, LIBRARY_PIPELINES_FOLDER)];
  if (!scope?.channel) return folders;
  folders.push(path.join(channelPath(root, scope.channel), LIBRARY_PIPELINES_FOLDER));
  if (scope.series && scope.series !== SELF) {
    folders.push(path.join(seriesPath(root, scope.channel, scope.series), LIBRARY_PIPELINES_FOLDER));
  }
  return folders;
}

/**
 * Loader searching the built-in pipelines and then the library.
 *
 * The built-in path was hardcoded to `../video-built-in-pipelines/pipelines`,
 * a sibling directory from the pre-monorepo layout that no longer exists — so
 * no built-in pipeline could ever be found and every episode reported
 * "Pipeline not found".
 *
 * It is a parameter rather than a package import because pipelines depend on
 * the runtime's contracts, not the other way round; inverting that to satisfy
 * a lookup would be the wrong trade. Callers that know where the built-ins
 * live pass the path, and AVG_BUILTIN_PIPELINES covers the operator case.
 *
 * In the library, the `pipelines/` folders of `libraryPipelineFolders` are
 * searched: the library's own, and those of the unit's project and series
 * when the caller names the unit (`scope`). Nothing is kept between loaders,
 * so a pipeline edited in the library is read by the next loader made.
 */
export function createDefaultLoader(
  libraryRoot: string, builtinPath?: string, scope?: PipelineScope,
): FileSystemPipelineLoader {
  const builtin = builtinPath ?? process.env.AVG_BUILTIN_PIPELINES;
  const paths = [
    ...(builtin ? [path.resolve(builtin)] : []),
    ...libraryPipelineFolders(libraryRoot, scope),
  ];
  return new FileSystemPipelineLoader(paths, undefined, libraryRoot);
}

/** A pipeline manifest of the library that no unit reads, and where it would be read (#253, ADR-0066). */
export interface MisplacedPipeline {
  /** The manifest, relative to the library. */
  file: string;
  /** Its `pipeline.id`. */
  id: string;
  /** The `pipelines/` folder, relative to the library, nearest to where it lies: where to move it. */
  moveTo: string;
  /** Its name begins with a dot: it is read nowhere until it is renamed. */
  hidden?: true;
}

/**
 * The `pipelines/` folder nearest to a file of the library: its series' (or
 * scene's) when it lies in one, else its project's (a channel's or a film's),
 * else the library's. Where a manifest there would be read, by the units
 * nearest to it. A series set aside (`_old`) is no level, and its files are
 * passed over like any other's: the path is said, and no unit asked for.
 */
function nearestPipelinesFolder(root: string, relative: string): string {
  const parts = relative.split(path.sep);
  if (parts.length < 2 || parts[0] === LIBRARY_PIPELINES_FOLDER) return LIBRARY_PIPELINES_FOLDER;
  const project = parts[0]!;
  if (!existsDir(path.join(root, project))) return LIBRARY_PIPELINES_FOLDER;
  const container = projectKind(root, project) === "film" ? "scenes" : "series";
  if (parts[1] === container && parts.length >= 4) {
    return path.join(project, container, parts[2]!, LIBRARY_PIPELINES_FOLDER);
  }
  return path.join(path.relative(root, channelPath(root, project)), LIBRARY_PIPELINES_FOLDER);
}

function existsDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Every pipeline manifest of the library that lies outside the folders a
 * unit's pipeline is read from (#253, ADR-0066): before, the loader read
 * the whole library, so a manifest anywhere was a pipeline every unit saw;
 * now only `pipelines/` folders are read, and one left elsewhere would make
 * its unit read "pipeline not found", or a built-in of the same id, with
 * nothing saying why. Counted as a pipeline as the loader counted one: a
 * YAML file with a `pipeline.id` that meets the pipeline schema.
 *
 * Walks the whole library once, as the loader used to at every reading: for
 * the gateway's start and `vpr validate`, never for a status reading.
 * Skips `node_modules`, and folders whose name starts with a dot, as the
 * loader does. A manifest whose own name starts with one is said, wherever it is.
 */
export async function misplacedPipelines(libraryRoot: string): Promise<MisplacedPipeline[]> {
  const root = path.resolve(libraryRoot);
  const found: MisplacedPipeline[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const hidden = entry.name.startsWith(".");
      if (hidden && !entry.isFile()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") await walk(full);
        continue;
      }
      if (!entry.isFile() || !/\.ya?ml$/.test(entry.name)) continue;
      const relative = path.relative(root, full);
      const moveTo = nearestPipelinesFolder(root, relative);
      if (!hidden && relative.startsWith(moveTo + path.sep)) continue;
      let raw: YamlPipeline | undefined;
      try {
        raw = loadYaml(await readHeldText("pipeline", full)) as YamlPipeline;
      } catch {
        continue;
      }
      if (!raw?.pipeline?.id || validateYamlPipeline(raw)) continue;
      found.push({ file: relative, id: raw.pipeline.id, moveTo, ...(hidden ? { hidden } : {}) });
    }
  };
  await walk(root);
  return found.sort((a, b) => a.file.localeCompare(b.file));
}

/** A warning for each misplaced manifest: what it is and where to move it. */
export function misplacedPipelineWarnings(misplaced: readonly MisplacedPipeline[]): string[] {
  return misplaced.map(({ file, id, moveTo, hidden }) => hidden
    ? `pipeline "${id}" in ${file} is not read: its name begins with a dot, and such a file is passed over; rename it${file.startsWith(moveTo + path.sep) ? "" : `, in ${moveTo}/`}`
    : `pipeline "${id}" in ${file} is not read: a library's pipelines are read from pipelines/ folders only (ADR-0066); move it to ${moveTo}/`);
}
