// ---------------------------------------------------------------------------
// A reference-only picture is no model's content (ADR-0095)
// ---------------------------------------------------------------------------
// A frame of somebody's film becomes part of a production as surely by being
// animated or edited as by being cut in. Which parameters of a tool name a
// picture, and what the model does with it, is what the tool says of itself
// for the roles (ADR-0092, tool-roles.ts); so one door, around every tool the
// extension registers, holds them all, and a tool added with its roles is
// held with no line here. It is asked before the tool starts: a refusal costs
// nothing.
// ---------------------------------------------------------------------------

import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { MODEL_ROLES } from "@studio/contracts/src/model-roles.mjs";
import { projectKind } from "@studio/contracts/src/layout.mjs";
import { referenceLook, researchLevel } from "@studio/contracts/src/research.mjs";
import { TOOL_ROLES } from "./tool-roles.js";

/**
 * THE OWNER'S RULE, "for now": a reference-only picture may be given to a
 * model as guidance alone, for a style or a subject (the use `reference` of a
 * role), and never as the content of what it makes. What is made so says in
 * its record which reference guided it. "refused" here takes the
 * decision back, and is the whole of that change.
 */
export const REFERENCE_AS_GUIDANCE: "refused" | "allowed" = "allowed";

/** The use a role gives a picture that is guidance; any other is the content: a frame, the picture to edit, the face, what a model or a place is made from. */
const GUIDANCE = "reference";

/** Tools whose files are among values of any name, by the parameter that holds them. */
const IN_VALUES: Readonly<Record<string, string>> = { pva_comfyui_run: "inputs" };

/** The parameters of a tool that name a picture it gives a model, each with the picture's use. */
export function picturesGiven(tool: string): Map<string, string> {
  const given = new Map<string, string>();
  for (const { role, files } of Object.values(TOOL_ROLES[tool]?.asks ?? {})) {
    const pictures = new Set<string | undefined>(MODEL_ROLES.find((one) => one.id === role)?.gives.filter((part) => part.kind === "image").map((part) => part.role));
    for (const [param, use] of Object.entries(files ?? {})) if (pictures.has(use)) given.set(param, use);
  }
  return given;
}

/** Every text of a parameter, wherever in the call it is: a list's, and those of each item of a batch. */
function valuesOf(params: unknown, name: string): string[] {
  const texts = (value: unknown): string[] => (typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(texts) : []);
  if (!params || typeof params !== "object") return [];
  if (Array.isArray(params)) return params.flatMap((item) => valuesOf(item, name));
  return Object.entries(params).flatMap(([key, value]) => (key === name ? texts(value) : valuesOf(value, name)));
}

/** The folders a tool reads a picture from: the unit, a channel's source it names, and in a film the film's own. */
function foldersOf(root: string, { channel, film, series, episode, source, imageSource }: Record<string, unknown>): { project: string; folders: string[] } | null {
  const project = typeof film === "string" ? film : channel;
  if (typeof project !== "string" || !existsSync(join(root, project))) return null;
  const folders = [source, imageSource].filter((name): name is string => typeof name === "string").map((name) => join(root, project, "sources", name));
  if (typeof series === "string" && typeof episode === "string") {
    try {
      folders.push(researchLevel(root, { channel: project, series, episode }).dir);
    } catch { /* no unit: the tool says so */ }
  }
  if (projectKind(root, project) === "film") folders.push(join(root, project));
  return { project, folders };
}

/** Throw when a call would give a model a picture kept as a reference only. */
export function refuseReferencesGiven(root: string, tool: string, params: Record<string, unknown>, guidance = REFERENCE_AS_GUIDANCE): void {
  const given = picturesGiven(tool);
  const open = IN_VALUES[tool];
  if (open) given.set(open, "source");
  const asked = [...given].flatMap(([param, use]) => valuesOf(params, param).map((path) => ({ param, use, path })));
  const where = asked.length > 0 ? foldersOf(root, params) : null;
  if (!where) return;
  const look = referenceLook(root, where.project);
  for (const { param, use, path } of asked) {
    if (path.length > 1024 || path.includes("\0")) continue;
    for (const folder of where.folders) {
      const file = isAbsolute(path) ? path : join(folder, path);
      const kept = look.refusal(file, path);
      // One whose record cannot be read guides nothing: what is made could not say which it was.
      if (!kept || (use === GUIDANCE && guidance === "allowed" && look.reference(file))) continue;
      throw new Error(use === GUIDANCE
        ? `${param}: ${kept}. Whether one may guide a model's style or subject is the owner's rule: it is refused, or its record cannot be read. Say in the prompt what you take from it`
        : `${param}: ${kept}. What a model makes from it would be it`);
    }
  }
}

/** The extension's API, with every tool it registers held at the door. */
export function refusingReferences<T extends object>(api: T, libraryRoot = () => process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library")): T {
  type Tool = { name: string; execute: (...args: unknown[]) => unknown };
  const registerTool = (tool: Tool) => (api as unknown as { registerTool(tool: Tool): unknown }).registerTool(picturesGiven(tool.name).size === 0 && !(tool.name in IN_VALUES) ? tool : {
    ...tool,
    async execute(...args: unknown[]) {
      refuseReferencesGiven(libraryRoot(), tool.name, (args[1] ?? {}) as Record<string, unknown>);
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
