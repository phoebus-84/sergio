// ---------------------------------------------------------------------------
// sergio init — a studio folder, with Sergio turned on there and nowhere else
// ---------------------------------------------------------------------------
// The studio folder is where a person works with Sergio: its library, and
// the harness configuration that makes the agent there the producer. It is
// never inside this checkout, which is where Sergio is developed. Each
// harness found on the machine is turned on at project scope, in that
// folder only, so a session anywhere else (this repository above all) never
// gets the producer's tools.
//
//   sergio init [folder] [--library=<path>] [--only=claude-code,pi,codex]
// ---------------------------------------------------------------------------

import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { engineRoot } from "./engine.mjs";

/** Tools that only read: allowed without asking in a studio folder. */
export const READ_ONLY_TOOLS = [
  "pva_version",
  "pva_diagnostics",
  "pva_config",
  "pva_health",
  "pva_rpc_health",
  "pva_capability_status",
  "pva_channels",
  "pva_series",
  "pva_episodes",
  "pva_episode_detail",
  "pva_journal",
  "pva_snapshot",
  "pva_budget_status",
  "pva_check_staleness",
  "pva_list_skills",
  "pva_load_skill",
  "pva_gather_context",
  "pva_sources",
  "pva_check_provenance",
  "pva_probe_media",
  "pva_voices",
  "pva_comfyui_workflows",
  // Writes a draft in <library>/.reports and posts nothing.
  "pva_report_issue",
];

function inside(child, parent) {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function quote(text) {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** Run a harness's CLI; `missing` when it is not installed. */
function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf-8", env: process.env });
  if (result.error && result.error.code === "ENOENT") return { missing: true, ok: false, out: "" };
  return { missing: false, ok: result.status === 0, out: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}

/**
 * Change a JSON settings file in place, keeping everything else it says.
 * Returns false when the file is there but is not JSON this can safely edit.
 */
function editSettings(path, change) {
  let settings = {};
  if (existsSync(path)) {
    try {
      settings = JSON.parse(readFileSync(path, "utf-8"));
    } catch {
      return false;
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) return false;
  }
  change(settings);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(settings, null, 2) + "\n");
  return true;
}

function union(have, add) {
  const list = Array.isArray(have) ? have : [];
  return [...list, ...add.filter((item) => !list.includes(item))];
}

/** Add rules and directories to a Claude Code settings file's permissions. */
export function mergePermissions(path, { allow = [], deny = [], directories = [] }) {
  return editSettings(path, (settings) => {
    const permissions = (settings.permissions ??= {});
    permissions.allow = union(permissions.allow, allow);
    permissions.deny = union(permissions.deny, deny);
    if (directories.length) permissions.additionalDirectories = union(permissions.additionalDirectories, directories);
  });
}

/** Where Pi is: on PATH, or where Bun and the usual installers put it (as the gateway looks). */
function findPi(env = process.env) {
  const home = env.HOME ?? "";
  const candidates = [
    ...(env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, "pi")),
    join(home, ".bun", "bin", "pi"),
    join(home, ".local", "bin", "pi"),
  ];
  return candidates.find((path) => {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

const claudeCode = {
  name: "claude-code",
  label: "Claude Code",
  start: "claude",
  enable(studio, root) {
    const listed = run("claude", ["plugin", "marketplace", "list", "--json"], studio);
    if (listed.missing) return { skipped: "claude was not found on PATH" };

    let marketplaces = [];
    try {
      marketplaces = JSON.parse(listed.out.split("\n").filter((line) => line.trim().startsWith("[")).pop() ?? "[]");
    } catch {
      // An older claude without --json: add, and let it say if it already knows one.
    }
    const known = marketplaces.find((m) => m.name === "sergio");
    if (known?.path && realpathOr(known.path) !== root) {
      return {
        skipped:
          `the marketplace "sergio" is already another checkout (${known.path}). ` +
          `To use this one: claude plugin marketplace remove sergio, then run init again.`,
      };
    }

    const added = run("claude", ["plugin", "marketplace", "add", root], studio);
    if (!added.ok) return { failed: `claude plugin marketplace add: ${added.out}` };
    const installed = run("claude", ["plugin", "install", "sergio@sergio", "--scope", "project"], studio);
    if (!installed.ok) return { failed: `claude plugin install: ${installed.out}` };

    const settings = join(studio, ".claude", "settings.json");
    const merged = mergePermissions(settings, {
      allow: READ_ONLY_TOOLS.map((tool) => `mcp__plugin_sergio_pva__${tool}`),
      deny: codeDenials(root, realpathOr(join(studio, "library"))),
      // Skills read the checkout and run some commands there; its files stay denied to edits.
      directories: [root],
    });
    return {
      done:
        "plugin sergio@sergio on in this folder" +
        (merged
          ? "; read-only tools allowed, Sergio's code readable and its edits denied"
          : `; ${settings} is not JSON, left as it is`),
    };
  },
};

/**
 * Permission rules that keep the producer from editing Sergio: the whole
 * checkout, or, when the studio's library lives inside it, everything in it
 * but the library — each entry beside the library and beside every folder
 * that holds it, tracked or not (node_modules, .env, .git), as it is on disk
 * when init runs. `//` makes a rule's path absolute.
 */
export function codeDenials(root, library) {
  // An Edit rule covers every tool that writes a file; a path-scoped Write rule matches nothing.
  const rules = (path) => [`Edit(/${path})`];
  if (!inside(library, root) || library === root) return rules(`${root}/**`);
  const around = (dir) =>
    readdirSync(dir).sort().flatMap((name) => {
      const path = join(dir, name);
      if (path === library) return [];
      if (inside(library, path)) return around(path);
      return rules(isDirectory(path) ? `${path}/**` : path);
    });
  return around(root);
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

const pi = {
  name: "pi",
  label: "Pi",
  start: "pi",
  enable(studio, root) {
    if (!findPi()) return { skipped: "pi was not found on PATH or in ~/.bun/bin" };
    // A local package loads in place: the extension, and the skills compose bundled.
    const settings = join(studio, ".pi", "settings.json");
    const elsewhere = otherSergioPackage(settings, join(root, "studio", "agent"));
    if (elsewhere) {
      return {
        skipped:
          `this folder's Pi already loads Sergio from another checkout (${elsewhere}). ` +
          `To use this one: remove it from ${settings}, then run init again.`,
      };
    }
    const merged = editSettings(settings, (s) => {
      s.packages = union(s.packages, [join(root, "studio", "agent")]);
    });
    if (!merged) return { failed: `${settings} is not JSON, left as it is` };
    return { done: "package studio/agent on in this folder (Pi asks once to trust it)" };
  },
};

/** Codex's home: $CODEX_HOME, else ~/.codex. */
function codexHome(env = process.env) {
  return env.CODEX_HOME ? resolve(env.CODEX_HOME) : join(env.HOME ?? "", ".codex");
}

const BEGIN = "# sergio init: begin (rewritten by `sergio init`; edit outside these lines)";
const END = "# sergio init: end";

function tomlString(text) {
  return JSON.stringify(text);
}

/** The file without the block `sergio init` owns (from any version of init), wherever it is. */
function withoutBlock(text) {
  const start = text.search(/^# sergio init: begin/m);
  const end = text.indexOf(END, start);
  if (start === -1 || end === -1) return text;
  return text.slice(0, start) + text.slice(end + END.length).replace(/^\n/, "");
}

/**
 * A TOML file with the block `sergio init` owns at its top. The block is
 * dotted keys, no table: TOML gives every key after a [table] to that table,
 * so a block of tables at the end took whatever the user wrote below it.
 */
export function withBlock(text, block) {
  const rest = withoutBlock(text).replace(/^\n+/, "");
  return `${BEGIN}\n${block.trim()}\n${END}\n${rest ? `\n${rest}` : ""}`;
}

/**
 * What a project config already says of its own that the block would say
 * again: two definitions of one table are not TOML, and Codex would not start.
 */
export function declaresSergio(text) {
  const own = withoutBlock(text);
  const table = /^\s*\[\s*(?:mcp_servers|plugins)\s*\]\s*$|^\s*\[\s*mcp_servers\s*\.\s*"?pva"?\s*\]|^\s*\[\s*plugins\s*\.\s*"sergio@sergio"\s*\]/m.exec(own);
  const dotted = /^\s*(?:mcp_servers\s*\.\s*"?pva"?|plugins\s*\.\s*"sergio@sergio")\s*[.=]/m.exec(own);
  return (table ?? dotted)?.[0].trim() ?? null;
}

/**
 * The folder `codex plugin marketplace list` names for the marketplace
 * "sergio", or null. Its exact output is not documented: the line that
 * starts with the name, and the first absolute path in it that exists.
 */
export function sergioMarketplace(out) {
  for (const line of out.split("\n")) {
    if (!/^[\s*-]*sergio\b(?![-@])/.test(line)) continue;
    for (const [candidate] of line.matchAll(/\/[^\s(),'"]+/g)) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** The user's config with Sergio's plugin turned off, so only a studio folder turns it on. */
export function pluginOffEverywhere(text) {
  const header = '[plugins."sergio@sergio"]';
  const at = text.indexOf(header);
  if (at === -1) return `${text}${text && !text.endsWith("\n") ? "\n" : ""}\n${header}\nenabled = false\n`;
  const next = text.indexOf("\n[", at + header.length);
  const table = text.slice(at, next === -1 ? undefined : next);
  const off = /^enabled\s*=.*$/m.test(table) ? table.replace(/^enabled\s*=.*$/m, "enabled = false") : `${table.trimEnd()}\nenabled = false\n`;
  return text.slice(0, at) + off + (next === -1 ? "" : text.slice(next));
}

const codex = {
  name: "codex",
  label: "Codex",
  start: "codex",
  enable(studio, root) {
    const listed = run("codex", ["plugin", "marketplace", "list"], studio);
    if (listed.missing) return { skipped: "codex was not found on PATH" };
    // Checked before anything changes, so a refusal leaves Codex as it was.
    const projectConfig = join(studio, ".codex", "config.toml");
    const existing = existsSync(projectConfig) ? readFileSync(projectConfig, "utf-8") : "";
    const declared = declaresSergio(existing);
    if (declared) {
      return { skipped: `${projectConfig} already declares ${declared} of its own: remove it, then run init again` };
    }
    const other = sergioMarketplace(listed.out);
    if (other && realpathOr(other) !== root) {
      return {
        skipped:
          `the marketplace "sergio" is already another checkout (${other}). ` +
          "To use this one: codex plugin marketplace remove sergio, then run init again.",
      };
    }
    const added = run("codex", ["plugin", "marketplace", "add", root], studio);
    if (!added.ok) return { failed: `codex plugin marketplace add: ${added.out}` };
    // Codex copies the plugin (its skills) into its cache: run init again after updating.
    const installed = run("codex", ["plugin", "add", "sergio@sergio"], studio);
    if (!installed.ok) return { failed: `codex plugin add: ${installed.out}` };

    // `plugin add` turns it on for every folder; off there, on here.
    const userConfig = join(codexHome(), "config.toml");
    writeFileSync(userConfig, pluginOffEverywhere(existsSync(userConfig) ? readFileSync(userConfig, "utf-8") : ""));
    mkdirSync(dirname(projectConfig), { recursive: true });
    const block = [
      'plugins."sergio@sergio".enabled = true',
      // Declared here rather than in the plugin: Codex names no project folder to a plugin's server.
      `mcp_servers.pva.command = ${tomlString(process.execPath)}`,
      `mcp_servers.pva.args = [${tomlString(join(root, "bin", "sergio"))}, "mcp"]`,
      `mcp_servers.pva.cwd = ${tomlString(realpathOr(studio))}`,
    ].join("\n");
    writeFileSync(projectConfig, withBlock(existing, block));
    return { done: "plugin sergio@sergio and the pva server on in this folder (Codex asks once to trust it)" };
  },
};

/**
 * A Sergio package other than `mine` that a Pi settings file loads: a local
 * package whose package.json is Sergio's agent. Pi would load both.
 */
function otherSergioPackage(settings, mine) {
  let packages;
  try {
    packages = JSON.parse(readFileSync(settings, "utf-8")).packages;
  } catch {
    return null;
  }
  if (!Array.isArray(packages)) return null;
  const me = realpathOr(mine);
  for (const entry of packages) {
    const source = typeof entry === "string" ? entry : entry?.source;
    if (typeof source !== "string" || /^(npm|git|github|https?|ssh|builtin):/.test(source)) continue;
    const local = source.replace(/^file:\/\//, "").replace(/^~(?=\/|$)/, homedir());
    for (const path of isAbsolute(local) ? [local] : [resolve(dirname(settings), local), resolve(dirname(dirname(settings)), local)]) {
      try {
        if (JSON.parse(readFileSync(join(path, "package.json"), "utf-8")).name !== "@studio/agent") continue;
      } catch {
        continue;
      }
      if (realpathOr(path) !== me) return path;
    }
  }
  return null;
}

/** The harnesses init knows, in the order it turns them on. */
export const HARNESSES = [claudeCode, pi, codex];

function realpathOr(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function parse(args) {
  const options = { folder: undefined, library: undefined, only: undefined };
  for (const arg of args) {
    if (arg.startsWith("--library=")) options.library = arg.slice("--library=".length);
    else if (arg.startsWith("--only=")) options.only = arg.slice("--only=".length).split(",").filter(Boolean);
    else if (!arg.startsWith("--") && options.folder === undefined) options.folder = arg;
    else throw new Error(`unexpected argument ${arg}`);
  }
  return options;
}

export async function init(args, out = process.stdout) {
  const options = parse(args);
  const root = engineRoot();
  const studio = resolve(options.folder ?? process.cwd());
  const real = realpathOr(studio);
  const home = realpathOr(homedir());

  if (inside(real, root)) {
    throw new Error(
      `${studio} is inside Sergio's code (${root}). That is where Sergio is developed; ` +
        `a studio folder goes anywhere else, e.g. sergio init ~/sergio-studio`,
    );
  }
  if (inside(root, real)) {
    throw new Error(`${studio} holds Sergio's code (${root}): a studio folder goes beside it, e.g. sergio init ~/sergio-studio`);
  }
  // There, .claude/settings.json and .codex/config.toml are the user's own: the plugin would be on everywhere.
  if (inside(home, real)) {
    throw new Error(`${studio} is your home folder, or holds it: a studio folder is one of its own, e.g. sergio init ~/sergio-studio`);
  }

  mkdirSync(studio, { recursive: true });
  const library = join(studio, "library");
  let libraryNote;
  if (existsSync(library) || isLink(library)) {
    if (options.library && realpathOr(library) !== realpathOr(resolve(options.library))) {
      throw new Error(
        `${studio} already has a library (${realpathOr(library)}), not ${resolve(options.library)}: ` +
          `remove or rename ${library} to link another`,
      );
    }
    libraryNote = `library: ${library} (already there)`;
  } else if (options.library) {
    const target = resolve(options.library);
    if (!existsSync(target)) throw new Error(`--library: ${target} does not exist`);
    symlinkSync(target, library);
    libraryNote = `library: ${library} → ${target}`;
  } else {
    mkdirSync(library);
    libraryNote = `library: ${library} (new, empty)`;
  }

  const lines = [
    `Studio: ${studio}`,
    `  ${libraryNote}`,
    // The studio's tools run in this folder: a .env in Sergio's checkout is not read from here.
    `  Keys: ${join(studio, ".env")}${existsSync(join(studio, ".env")) ? "" : " (none yet)"}, or the environment Claude Code starts with`,
  ];
  if (inside(realpathOr(library), root)) {
    lines.push(
      "  Note: this library lives inside Sergio's code. An agent started there (the gateway starts",
      "  Pi in an episode's folder) reads the developer's AGENTS.md and the repository's settings.",
      "  It works, but the library is meant to live outside the checkout: move it when you can.",
    );
  }
  const started = [];
  for (const harness of HARNESSES) {
    if (options.only && !options.only.includes(harness.name)) continue;
    const result = harness.enable(studio, root);
    if (result.done) {
      lines.push(`  ${harness.label}: ${result.done}`);
      started.push(harness.start);
    } else if (result.skipped) {
      lines.push(`  ${harness.label}: skipped, ${result.skipped}`);
    } else {
      lines.push(`  ${harness.label}: failed, ${result.failed}`);
    }
  }

  lines.push("");
  if (started.length > 0) {
    lines.push(`Start Sergio there:  cd ${quote(studio)} && ${started.join("   (or)  ")}`);
  } else {
    lines.push("No harness was turned on: install Claude Code, Pi or Codex, then run sergio init again.");
  }
  out.write(lines.join("\n") + "\n");
}

function isLink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
