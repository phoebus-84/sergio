// ---------------------------------------------------------------------------
// The ComfyUI server's settings and the workflows there are, read from files
// ---------------------------------------------------------------------------
// What the list of models needs of ComfyUI (model-list.ts), apart from the
// tools that run a workflow: a process that only asks which model is chosen
// does not load them. comfyui-workflows.ts says what each folder is for.
// ---------------------------------------------------------------------------

import { join } from "node:path";
import { listWorkflows, withDefaults, type WorkflowEntry } from "@av/comfyui";
import { resolveComfyUiConfig, type ComfyUiSpeechConfig } from "@av/comfyui-speech";

export const COMFYUI_URL_ENV = "AVG_COMFYUI_URL";
export const COMFYUI_CONFIG_ENV = "AVG_COMFYUI_CONFIG";
/** Where the library keeps the server's settings, beside the render hosts. */
export const COMFYUI_CONFIG_RELATIVE = join(".render", "comfyui.json");
/** The server's settings: the environment's URL over the library's file. */
export function comfyUiConfig(libraryRoot: string, env: NodeJS.ProcessEnv = process.env): ComfyUiSpeechConfig {
  return resolveComfyUiConfig({ url: env[COMFYUI_URL_ENV], file: env[COMFYUI_CONFIG_ENV] || join(libraryRoot, COMFYUI_CONFIG_RELATIVE) });
}

/** Under the library's .render/: the operator's workflows. */
export const LIBRARY_WORKFLOWS_RELATIVE = join(".render", "comfyui", "workflows");
/** Under a channel or a film: its own workflows. */
export const PROJECT_WORKFLOWS_RELATIVE = join("comfyui", "workflows");

export const posix = (p: string) => p.split("\\").join("/");

/** The folders a library and a channel or film add to the built-in workflows, in order. */
export function workflowFolders(libraryRoot: string, project?: string): { dir: string; origin: string }[] {
  return [
    { dir: join(libraryRoot, LIBRARY_WORKFLOWS_RELATIVE), origin: "library" },
    ...(project ? [{ dir: join(libraryRoot, project, PROJECT_WORKFLOWS_RELATIVE), origin: project }] : []),
  ];
}

/** The library's defaults for its server, by workflow: comfyui.json's workflowDefaults. */
export function workflowDefaults(libraryRoot: string): Record<string, Record<string, unknown>> {
  let config: Record<string, unknown>;
  try {
    config = comfyUiConfig(libraryRoot) as Record<string, unknown>;
  } catch {
    return {}; // the file's own error is reported where the server is needed
  }
  const value = config.workflowDefaults;
  if (value === undefined) return {};
  const where = `${posix(COMFYUI_CONFIG_RELATIVE)}: workflowDefaults`;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${where} is { "<workflow>": { "<input>": value } }`);
  for (const [name, inputs] of Object.entries(value)) {
    if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) throw new Error(`${where}.${name} is { "<input>": value }`);
  }
  return value as Record<string, Record<string, unknown>>;
}

export interface WorkflowReading {
  /** The library's defaults for its server; read from comfyui.json when not given. */
  defaults?: Record<string, Record<string, unknown>>;
  /** Do not read a file a link places outside the library: its entry says so. */
  insideOnly?: boolean;
}

/** Every workflow the library and the channel or film have, with the library's defaults for its server applied. */
export function comfyUiWorkflows(libraryRoot: string, project?: string, reading: WorkflowReading = {}): WorkflowEntry[] {
  if (project !== undefined && (!/^[a-z0-9][a-z0-9._-]*$/i.test(project) || project.includes(".."))) throw new Error(`"${project}" is not a slug`);
  const defaults = reading.defaults ?? workflowDefaults(libraryRoot);
  const folders = workflowFolders(libraryRoot, project).map((folder) => (reading.insideOnly ? { ...folder, within: libraryRoot } : folder));
  return listWorkflows(folders).map((entry) => {
    const own = defaults[entry.name];
    if (!entry.workflow || !own) return entry;
    try {
      return { ...entry, workflow: withDefaults(entry.workflow, own), defaulted: Object.keys(own) };
    } catch (e) {
      const { workflow: _unusable, ...rest } = entry;
      return { ...rest, problems: [...entry.problems, { level: "error" as const, message: `${posix(COMFYUI_CONFIG_RELATIVE)} workflowDefaults: ${e instanceof Error ? e.message : String(e)}` }] };
    }
  });
}
