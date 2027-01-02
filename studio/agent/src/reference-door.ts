// ---------------------------------------------------------------------------
// A reference-only picture goes in no tool as material (ADR-0095)
// ---------------------------------------------------------------------------
// A frame of somebody's film becomes part of a production by being animated,
// edited, joined, composed or built from as surely as by being cut in, and
// what is made of it has bytes of its own, which nothing recognises after. So
// one door stands around every tool the extension registers, an integration's
// among them, and it is shut unless a line below opens it: every text of a
// call, whatever its parameter is called and however deep, that names a file
// or a folder there is, is looked at, from every unit the call names, wherever
// it names it; so is each file that a list of files or a numbered name stands
// for, and one that cannot be told is refused. A tool that is added is held with no
// line here, whether or not it asks a model. It is asked before the tool
// starts: a refusal costs nothing.
//
// It reads how a call spells its material, and a name may be spelled so that
// only what expands it knows what it is: for a job, which hands its texts to
// globs and to a shell, this is a first refusal, that costs nothing, and the
// one that holds is asked of the files (job-references.ts).
//
// What a file a tool reads names in its turn (a Blender script, a job's own
// declaration) is not seen here.
// ---------------------------------------------------------------------------

import { closeSync, existsSync, fstatSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { LOCATIONS_DIR } from "@studio/contracts/src/layout.mjs";
import { MODEL_ROLES } from "@studio/contracts/src/model-roles.mjs";
import { referenceLook, researchLevel, type ReferenceLook } from "@studio/contracts/src/research.mjs";
import { GUIDANCE_REFUSED, REFERENCE_AS_GUIDANCE } from "./reference-guidance.js";
import { TOOL_ROLES } from "./tool-roles.js";
import { openRegularFileSync, readRegularFileSync } from "@studio/contracts/src/regular-file.mjs";

/**
 * The parameters that may name a reference-only picture, by tool, each with
 * why: `list[].name` is one of a list's items, `name.*` any value of an open
 * object. A test holds each to a parameter there is, and tries every other
 * text parameter of every tool.
 */
export const LET_THROUGH: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  pva_save_reference_picture: { file: "keeps the picture as a reference: that is what it is for" },
  pva_inspect_media: { path: "looks at a file: what it writes is a contact sheet of a video, to be read" },
  pva_probe_media: { assetPath: "answers with the size and streams of a file inside the unit, and makes nothing of it" },
  pva_add_research_source: { file: "names the document a source is, and does not read it" },
  pva_estimate_cost: { "params.*": "another tool's parameters, which it prices and does not run: the call itself is held" },
  pva_comfyui_run: { folder: "where the outputs go", "batch[].folder": "where the outputs go" },
  pva_run_job: {
    "units[].dir": "where the unit's inputs are read from: each file its job will read of it is tried once they are found (job-references.ts)",
    "units[].outputDir": "where the results land; what a final step finds there is tried with the job's files",
  },
};

/** The names a call says a unit by; at its top they are slugs, never files. */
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

/**
 * Whether a folder can have a path in it, by what the folder holds, read once:
 * a batch of hundreds of units asks for each of its texts in each of them. A
 * name is taken as near enough whatever its case and its accents' spelling,
 * as some disks do; the disk says the rest.
 */
function holds(): (folder: string, path: string) => boolean {
  const plain = (name: string): string => name.normalize("NFC").toLowerCase();
  const inside = new Map<string, Set<string>>();
  return (folder, path) => {
    const first = path.split(/[\\/]/)[0]!;
    if (first === "" || first === "." || first === ".." || NUMBER.test(first)) return true;
    let names = inside.get(folder);
    if (!names) {
      try {
        names = new Set(readdirSync(folder).map(plain));
      } catch {
        return existsSync(folder);
      }
      inside.set(folder, names);
    }
    return names.has(plain(first));
  };
}

/** Every object of a call, with the names it takes from those around it; and every text. */
function partsOfCall(value: unknown, around: Record<string, string> = {}): { objects: Record<string, string>[]; texts: string[] } {
  if (typeof value === "string") return { objects: [], texts: [value] };
  if (!value || typeof value !== "object") return { objects: [], texts: [] };
  const own = Array.isArray(value) ? around : { ...around, ...Object.fromEntries(Object.entries(value).filter((one): one is [string, string] => typeof one[1] === "string" && (UNIT_NAMES.has(one[0]) || one[0] === "id" || one[0] === "location"))) };
  const inner = Object.values(value).map((one) => partsOfCall(one, own));
  return { objects: [...(Array.isArray(value) ? [] : [own]), ...inner.flatMap((one) => one.objects)], texts: inner.flatMap((one) => one.texts) };
}

/** A name of a project there is in the library, and not a way out of it. */
const isProject = (root: string, name: string | undefined): name is string => name !== undefined && /^[^./\\][^/\\]*$/.test(name) && isFolder(join(root, name));

/**
 * The folders a call's paths may start from, and the projects it names: the
 * library; and for each unit named anywhere in the call, by its names in one
 * object, by "channel/series/episode" or by its folder, that unit, the levels
 * above it, a channel's source and a character it names. A path is looked for
 * from each of them, wherever in the call its unit is named: which of them a
 * tool starts from is the tool's own, and not known here.
 */
function foldersOf(root: string, params: Record<string, unknown>, has: ReturnType<typeof holds>): { projects: string[]; folders: string[] } {
  const projects = new Set<string>();
  const folders = new Set<string>();
  const levels = (names: { channel: string; series?: string | undefined; episode?: string | undefined }): void => {
    projects.add(names.channel);
    for (const ref of [names, { ...names, episode: undefined }]) {
      try {
        folders.add(researchLevel(root, ref).dir);
      } catch { /* it names no level: the tool says so */ }
    }
    folders.add(join(root, names.channel));
  };
  const { objects, texts } = partsOfCall(params);
  for (const named of objects) {
    const project = named.film ?? named.channel ?? named.owner ?? named.project;
    if (!isProject(root, project)) continue;
    for (const source of [named.source, named.imageSource]) if (source !== undefined) folders.add(join(root, project, "sources", source));
    levels({ channel: project, series: named.series ?? named.scene, episode: named.episode ?? named.shot });
    // A character's files are named from its own folder.
    if (named.id !== undefined) for (const folder of [...folders, root]) if (!folder.includes(`${sep}characters${sep}`)) folders.add(join(folder, "characters", named.id));
    // So are those of a place of a channel or of a series (ADR-0133).
    if (named.location !== undefined) for (const folder of [...folders]) if (!folder.includes(`${sep}${LOCATIONS_DIR}${sep}`)) folders.add(join(folder, LOCATIONS_DIR, named.location));
  }
  const near = [...folders, root];
  for (const text of new Set(texts)) {
    if (!isPath(text)) continue;
    // "channel/series/episode".
    const names = text.split("/");
    if (names.length > 1 && names.length < 4 && isProject(root, names[0])) levels({ channel: names[0], series: names[1], episode: names[2] });
    // A folder, of the library or of a unit.
    for (const folder of isAbsolute(text) ? [text] : near.filter((one) => has(one, text)).map((one) => join(one, text))) {
      if (!isFolder(folder)) continue;
      folders.add(resolve(folder));
      const project = projectAt(root, folder);
      if (project !== undefined) projects.add(project);
    }
  }
  return { projects: [...projects], folders: [...folders, root] };
}

/** The project a path of the library is in; undefined when it is in none. */
export function projectAt(root: string, path: string): string | undefined {
  const [project] = relative(resolve(root), resolve(path)).split(/[\\/]/);
  return isProject(root, project) ? project : undefined;
}

/** Whether a text can be a path at all: a prompt is not looked for on the disk. */
const isPath = (text: string): boolean => text.trim() !== "" && text.length <= 1024 && !/[\0\n]/.test(text);

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Refuse what is there and is neither a file nor a folder, before anything opens it: whoever opens a pipe waits for its other end. */
function refuseNoFile(path: string, called: string): void {
  const there = statSync(path, { throwIfNoEntry: false });
  if (there && !there.isFile() && !there.isDirectory()) throw new Error(`${called} is not a file: a pipe, a device or a socket is not opened`);
}

/** How many files one folder, one list or one numbered name is looked into for: past it, it is not said to be clean. */
const MOST_FILES = 20_000;
/** How far a look goes, and what it does with what it cannot tell: refuse it, or leave it to a door that comes after. */
export interface Reach { most?: number; unsure?: "refuse" | "leave" }
/** The tools whose own door comes after, asked of the files their names stand for: what this one cannot tell is left to it. */
const HELD_AT_THEIR_FILES: ReadonlySet<string> = new Set(["pva_run_job"]);
/** How long a list of files may be. */
const LONGEST_LIST = 4 * 1024 * 1024;

/**
 * Why a folder is not to be handed over whole: a file in it that is kept as a
 * reference only, wherever in it that is, or more files than are looked at.
 */
export function refusalInFolder(look: Pick<ReferenceLook, "refusal">, folder: string, named: string, { most = MOST_FILES, unsure = "refuse" }: Reach = {}): string | null {
  let left = most;
  const seen = new Set<string>();
  const within = (dir: string, called: string): string | null => {
    const real = realpathSync(dir);
    if (seen.has(real)) return null;
    seen.add(real);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return `${called} cannot be read, so it cannot be said that nothing in it is kept as a reference only`;
    }
    for (const name of names) {
      const path = join(dir, name);
      if (left <= 0) return unsure === "leave" ? null : `${named} holds more than ${most} files, so it cannot be said that none is kept as a reference only. Name a smaller folder`;
      left -= 1;
      const kept = isFolder(path) ? within(path, `${called}/${name}`) : look.refusal(path, `${called}/${name}`);
      if (kept) return kept;
    }
    return null;
  };
  return within(folder, named.replace(/(.)\/+$/, "$1"));
}

const NUMBER = /%(?:0?\d*)d/;

/** The files a numbered name counts ("x%03d.png"), as FFmpeg reads a sequence; null when they are more than are looked at. */
function counted(pattern: string): string[] | null {
  const whole = resolve(pattern);
  const { root: top } = parse(whole);
  let found = [top];
  let left = MOST_FILES;
  for (const part of whole.slice(top.length).split(/[\\/]/)) {
    if (!NUMBER.test(part)) {
      found = found.map((dir) => join(dir, part)).filter((path) => existsSync(path));
      continue;
    }
    const names = new RegExp(`^${part.split(NUMBER).map((text) => text.replace(/%%/g, "%").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\d+")}$`);
    found = found.flatMap((dir) => (isFolder(dir) ? readdirSync(dir).filter((name) => names.test(name)).map((name) => join(dir, name)) : []));
    if ((left -= found.length) < 0) return null;
  }
  return found;
}

/** The text of a `file` line of a list, its quotes and backslashes read as FFmpeg reads them. */
function unquoted(text: string): string {
  let said = "";
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === "\\") said += text[at += 1] ?? "";
    else if (text[at] === "'") {
      const end = text.indexOf("'", at + 1);
      said += text.slice(at + 1, end < 0 ? undefined : end);
      if (end < 0) break;
      at = end;
    } else if (/\s/.test(text[at]!)) break;
    else said += text[at];
  }
  return said;
}

/**
 * The files a list of files names, as FFmpeg would open them: a concat list or
 * an HLS playlist, by how it begins and whatever it is called. Null when the
 * file is no list; a sentence when it is one and what it names cannot be told.
 */
function listed(file: string): string[] | string | null {
  let head: string;
  let size: number;
  try {
    const fd = openRegularFileSync(file);
    try {
      const bytes = Buffer.alloc(4096);
      head = bytes.toString("utf-8", 0, readSync(fd, bytes, 0, bytes.length, 0));
      size = fstatSync(fd).size;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null; // not to be read: the tool says so
  }
  const first = head.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "" && (!line.startsWith("#") || line.startsWith("#EXTM3U"))) ?? "";
  const playlist = first.startsWith("#EXTM3U");
  if (!playlist && !/^(ffconcat\s+version\b|file\s+\S)/.test(first)) return null;
  if (size > LONGEST_LIST) return "it is too long, so what it names";
  const lines = readRegularFileSync(file, { maxBytes: LONGEST_LIST }).toString("utf-8").replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  const names = playlist
    ? lines.flatMap((line) => (line.startsWith("#") ? [...line.matchAll(/URI="([^"]*)"/g)].map((one) => one[1]!) : [line]))
    : lines.flatMap((line) => (/^file\s/.test(line) ? [unquoted(line.slice(4).trim())] : []));
  if (names.length > MOST_FILES) return `it names more than ${MOST_FILES} files, so they`;
  const paths = names.map((name) => name.replace(/^file:(\/\/)?/, ""));
  const away = paths.find((path) => /^[a-z][a-z0-9+.-]*:/i.test(path) || !isPath(path));
  if (away !== undefined) return `"${away.slice(0, 80)}" in it`;
  return paths.map((path) => (isAbsolute(path) ? path : join(dirname(file), path)));
}

/**
 * Why a file is not to be handed over: itself, one a list names, one a numbered
 * name counts, however they lead to each other. Throws for one of them that is
 * a pipe, a device or a socket, before it is opened.
 */
export function refusalOfFile(refusal: (file: string, named: string) => string | null, file: string, named: string, { unsure = "refuse" }: Reach = {}): string | null {
  let left = MOST_FILES;
  const open: string[] = [];
  const done = new Set<string>();
  const unseen = (list: string, what: string) => unsure === "leave" ? null : `${list} is a list of files, and ${what} cannot be looked at: nothing says that none is kept as a reference only`;
  const look = (path: string, called: string, from: string): string | null => {
    if (NUMBER.test(path)) {
      const files = counted(path);
      if (files === null) return unsure === "leave" ? null : `${called} counts more than ${MOST_FILES} files, so it cannot be said that none is kept as a reference only`;
      for (const one of files) {
        const kept = one === path ? null : look(one, `${basename(one)} of ${called}`, from);
        if (kept) return kept;
      }
    }
    if (!existsSync(path) || isFolder(path)) return null;
    refuseNoFile(path, called);
    const real = realpathSync(path);
    if (open.includes(real)) return unseen(from, "a list that names itself");
    if (done.has(real)) return null;
    if ((left -= 1) < 0) return unseen(from, "so many files");
    const kept = refusal(path, called);
    if (kept) return kept;
    const names = listed(path);
    if (typeof names === "string") return unseen(called, names);
    open.push(real);
    for (const one of names ?? []) {
      const inside = look(one, `${basename(one)}, which ${called} names,`, called);
      if (inside) return inside;
    }
    open.pop();
    done.add(real);
    return null;
  };
  return look(file, named, named);
}

/** Throw when a call would hand a tool a picture kept as a reference only. */
export function refuseReferencesGiven(root: string, tool: string, params: Record<string, unknown>, { schema, guidance = REFERENCE_AS_GUIDANCE }: { schema?: Schema | undefined; guidance?: "refused" | "allowed" } = {}): void {
  const open = LET_THROUGH[tool] ?? {};
  const uses = picturesGiven(tool);
  let where: ReturnType<typeof foldersOf> | undefined;
  const has = holds();
  const reach: Reach = { unsure: HELD_AT_THEIR_FILES.has(tool) ? "leave" : "refuse" };
  const asked = new Set<string>();
  // One look at each project's records for the whole call.
  const looks = new Map<string | undefined, ReferenceLook>();
  const lookOf = (project: string | undefined): ReferenceLook => {
    if (!looks.has(project)) looks.set(project, referenceLook(root, project));
    return looks.get(project)!;
  };
  for (const { param, text } of textsOf(params, schema, "")) {
    if (UNIT_NAMES.has(param) || param in open || Object.keys(open).some((one) => one.endsWith(".*") && param.startsWith(one.slice(0, -1)))) continue;
    // A film's tools name a file of the film so.
    const path = text.startsWith("project:") ? text.slice("project:".length) : text;
    if (!isPath(path)) continue;
    if (asked.has(`${param}\0${text}`)) continue;
    asked.add(`${param}\0${text}`);
    where ??= foldersOf(root, params, has);
    const guides = uses.get(param.replace(/\[\]/g, "").split(".").at(-1)!) === GUIDANCE;
    for (const file of new Set(isAbsolute(path) ? [path] : where.folders.filter((folder) => has(folder, path)).map((folder) => join(folder, path)))) {
      if (!existsSync(file) && !NUMBER.test(path)) continue;
      const own = projectAt(root, file);
      // Held to every project the call names, and to the one it is in.
      const named = where.projects.length > 0 ? where.projects : [own];
      const held = [...new Set([...named, own])].map(lookOf);
      const refusal = (one: string, called: string): string | null => {
        for (const look of held) {
          const kept = look.refusal(one, called);
          if (kept) return kept;
        }
        return null;
      };
      let kept: string | null = null;
      if (isFolder(file)) {
        // One word that is a folder's name too is a word (a search for "assets"), unless the parameter is a folder's.
        if (!/[\\/]/.test(path) && !/(dir|folder|path)(\[\])?$/i.test(param)) continue;
        kept = refusalInFolder({ refusal: (one, called = text) => refusal(one, called) }, file, text, reach);
      } else {
        try {
          kept = refusalOfFile(refusal, file, text, reach);
        } catch (error) {
          throw new Error(`${param}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }
      }
      // One whose record cannot be read guides nothing: what is made could not say which it was.
      if (!kept || (guides && guidance === "allowed" && named.some((project) => lookOf(project).reference(file)))) continue;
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
