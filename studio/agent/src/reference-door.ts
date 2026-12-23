// ---------------------------------------------------------------------------
// A reference-only picture goes in no tool as material (ADR-0095)
// ---------------------------------------------------------------------------
// A frame of somebody's film becomes part of a production by being animated,
// edited, joined, composed or built from as surely as by being cut in, and
// what is made of it has bytes of its own, which nothing recognises after. So
// one door stands around every tool the extension registers, an integration's
// among them, and it is shut unless a line below opens it: every text of a
// call, whatever its parameter is called and however deep, that names a file
// or a folder there is, is looked at. A tool that is added is held with no
// line here, whether or not it asks a model. It is asked before the tool
// starts: a refusal costs nothing.
//
// What a file a tool reads names in its turn (a Blender script, a job's own
// declaration) is not seen here.
// ---------------------------------------------------------------------------

import { existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { MODEL_ROLES } from "@studio/contracts/src/model-roles.mjs";
import { REFERENCES_DIR, referenceLook, researchLevel, type ReferenceLook } from "@studio/contracts/src/research.mjs";
import { GUIDANCE_REFUSED, REFERENCE_AS_GUIDANCE } from "./reference-guidance.js";
import { TOOL_ROLES } from "./tool-roles.js";

/**
 * The parameters that may name a reference-only picture, by tool, each with
 * why: `list[].name` is one of a list's items, `name.*` any value of an open
 * object. A test holds each to a parameter there is, and tries every other
 * text parameter of every tool.
 */
export const LET_THROUGH: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  pva_save_reference_picture: { file: "keeps the picture as a reference: that is what it is for" },
  pva_inspect_media: { path: "looks at a file: what it writes is a contact sheet of a video, to be read" },
  pva_probe_media: { assetPath: "says a file's size and streams, and writes nothing" },
  pva_add_research_source: { file: "names the document a source is, and does not read it" },
  pva_estimate_cost: { "params.*": "another tool's parameters, which it prices and does not run: the call itself is held" },
  pva_comfyui_run: { folder: "where the outputs go", "batch[].folder": "where the outputs go" },
  pva_run_job: { "units[].outputDir": "where the results land" },
};

/** The names a call says its unit by, at its top: slugs, never files. */
const UNIT_NAMES = new Set(["channel", "series", "episode", "film", "scene", "shot", "source", "imageSource", "owner", "project"]);

/** The use a role gives a picture that is guidance; any other is the content: a frame, the picture to edit, the face, what a model or a place is made from. */
const GUIDANCE = "reference";

/** The parameters of a tool that name a picture it gives a model, each with the picture's use. */
export function picturesGiven(tool: string): Map<string, string> {
  const given = new Map<string, string>();
  for (const { role, files } of Object.values(TOOL_ROLES[tool]?.asks ?? {})) {
    const pictures = new Set<string | undefined>(MODEL_ROLES.find((one) => one.id === role)?.gives.filter((part) => part.kind === "image").map((part) => part.role));
    for (const [param, use] of Object.entries(files ?? {})) if (pictures.has(use)) given.set(param, use);
  }
  return given;
}

export interface Schema { type?: string; description?: string; default?: unknown; properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[]; oneOf?: Schema[] }

interface Text { param: string; text: string }

/** Every text of a call by its parameter, and the text a parameter left out stands for when its schema says one. */
function textsOf(value: unknown, schema: Schema | undefined, param: string): Text[] {
  const said = value === undefined ? schema?.default : value;
  if (typeof said === "string") return [{ param, text: said }];
  if (Array.isArray(said)) return said.flatMap((item) => textsOf(item, schema?.items, `${param}[]`));
  const branches = [schema, ...(schema?.anyOf ?? []), ...(schema?.oneOf ?? [])];
  const named = Object.assign({}, ...branches.map((branch) => branch?.properties ?? {})) as Record<string, Schema>;
  // Any name may be in an object its schema leaves open: its values are one parameter.
  const anyName = schema !== undefined && Object.keys(named).length === 0;
  if (said && typeof said === "object") {
    return [...new Set([...Object.keys(said), ...Object.keys(named)])].flatMap((name) => textsOf((said as Record<string, unknown>)[name], named[name], `${param ? `${param}.` : ""}${anyName ? "*" : name}`));
  }
  return [];
}

/** The folders a call's paths may start from: its unit, a channel's source it names, its project, a character's, and the library. */
function foldersOf(root: string, params: Record<string, unknown>): { project: string | undefined; folders: string[] } {
  const word = (name: string): string | undefined => (typeof params[name] === "string" ? params[name] as string : undefined);
  const project = word("film") ?? word("channel") ?? word("owner") ?? word("project");
  if (project === undefined || project === "" || project.includes("..") || isAbsolute(project) || !existsSync(join(root, project))) return { project: undefined, folders: [root] };
  const folders = [word("source"), word("imageSource")].filter((name): name is string => name !== undefined).map((name) => join(root, project, "sources", name));
  for (const ref of [{ series: word("series") ?? word("scene"), episode: word("episode") ?? word("shot") }, { series: word("series") ?? word("scene"), episode: undefined }]) {
    try {
      folders.push(researchLevel(root, { channel: project, ...ref }).dir);
    } catch { /* it names no level: the tool says so */ }
  }
  folders.push(join(root, project), root);
  // A character's files are named from its own folder.
  const id = word("id");
  if (id !== undefined) folders.push(...folders.slice(0).map((folder) => join(folder, "characters", id)));
  return { project, folders: [...new Set(folders)] };
}

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Why a folder is not to be handed over whole: a file in it that is kept as a reference only. The references a level keeps in it, in their own folder, are not what is handed. */
export function refusalInFolder(look: ReferenceLook, folder: string, named: string): string | null {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === REFERENCES_DIR) continue;
    const kept = isFolder(path) ? (entry.isDirectory() ? refusalInFolder(look, path, `${named}/${entry.name}`) : null) : look.refusal(path, `${named}/${entry.name}`);
    if (kept) return kept;
  }
  return null;
}

/** Throw when a call would hand a tool a picture kept as a reference only. */
export function refuseReferencesGiven(root: string, tool: string, params: Record<string, unknown>, { schema, guidance = REFERENCE_AS_GUIDANCE }: { schema?: Schema | undefined; guidance?: "refused" | "allowed" } = {}): void {
  const open = LET_THROUGH[tool] ?? {};
  const uses = picturesGiven(tool);
  let where: ReturnType<typeof foldersOf> | undefined;
  let look: ReferenceLook | undefined;
  for (const { param, text } of textsOf(params, schema, "")) {
    if (UNIT_NAMES.has(param) || param in open || Object.keys(open).some((one) => one.endsWith(".*") && param.startsWith(one.slice(0, -1)))) continue;
    // A film's tools name a file of the film so.
    const path = text.startsWith("project:") ? text.slice("project:".length) : text;
    if (path.trim() === "" || path.length > 1024 || /[\0\n]/.test(path)) continue;
    where ??= foldersOf(root, params);
    const guides = uses.get(param.replace(/\[\]/g, "").split(".").at(-1)!) === GUIDANCE;
    for (const file of new Set(isAbsolute(path) ? [path] : where.folders.map((folder) => join(folder, path)))) {
      if (!existsSync(file)) continue;
      const project = where.project ?? relative(resolve(root), resolve(file)).split(/[\\/]/)[0];
      look ??= referenceLook(root, project && project !== ".." && existsSync(join(root, project)) ? project : undefined);
      let kept: string | null;
      if (isFolder(file)) {
        // One word that is a folder's name too is a word (a search for "assets"), unless the parameter is a folder's.
        if (!/[\\/]/.test(path) && !/(dir|folder|path)(\[\])?$/i.test(param)) continue;
        kept = refusalInFolder(look, file, text);
      } else kept = look.refusal(file, text);
      // One whose record cannot be read guides nothing: what is made could not say which it was.
      if (!kept || (guides && guidance === "allowed" && look.reference(file))) continue;
      throw new Error(guides ? `${param}: ${kept}. ${GUIDANCE_REFUSED}` : `${param}: ${kept}. What is made from it would be it`);
    }
  }
}

/** The extension's API, with every tool it registers held at the door. */
export function refusingReferences<T extends object>(api: T, libraryRoot = () => process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library")): T {
  type Tool = { name: string; parameters?: unknown; execute: (...args: unknown[]) => unknown };
  const registerTool = (tool: Tool) => (api as unknown as { registerTool(tool: Tool): unknown }).registerTool({
    ...tool,
    async execute(...args: unknown[]) {
      refuseReferencesGiven(libraryRoot(), tool.name, (args[1] ?? {}) as Record<string, unknown>, { schema: tool.parameters as Schema | undefined });
      return tool.execute(...args);
    },
  });
  return new Proxy(api, {
    get: (target, name) => {
      if (name === "registerTool") return registerTool;
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
