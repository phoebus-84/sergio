// What of the sources of studio/ and integrations/ writes files, and by what
//
// A file of the library is written, renamed or taken away by the history
// function (contracts file-history.mjs) or by the helper (guarded-write.mjs),
// which ask for its place (doors.mjs). This reads every source of the studio's
// workspaces and of the integrations, finds each use of node:fs that writes, by
// whatever local name it was imported, and each source that runs a program; and
// fails on one that is in no list below, or does more or less than is said
// there. What moves something of a library, takes it away or links it, tells
// the other processes of the engine (move-at-once.mjs): so does each source
// that does it by its own call, or it says that it moves nothing of a level.
//
// The libraries under packages/ know no library: they write where they are told,
// and who tells them is here. What is handed on as a value, a module of the file
// system given to a function, is not followed; and making a folder is not among
// what is counted. `Bun.write` is.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));

/** Those that write no file a level is read by, or one of the engine's own, or are the way itself: why, and each use with how many there are. */
const APART: Record<string, readonly [string, string]> = {
  "agent/claude/inbox-hook.mjs": ["the harness's own inbox, outside the library", "renameSync rmSync"],
  "agent/cli/engine.mjs": ["the installed engine's own folders, outside the library", "rmdirSync symlinkSync unlinkSync"],
  "agent/cli/init.mjs": ["the studio's folder as it is made, from the command line", "symlinkSync writeFileSync×3"],
  "agent/mcp/state.ts": ["the harness's own state, outside the library", "appendFileSync renameSync writeFileSync"],
  "agent/src/capability-tools.ts": ["in a run's staging", "writeFileSync×2"],
  "agent/src/comfyui-speech.ts": ["in a temporary folder", "rmSync writeFileSync"],
  "agent/src/comfyui-workflows.ts": ["in a run's staging", "writeFileSync"],
  "agent/src/issue-report.ts": ["a draft beside the studio's folder, not in a level", "writeFileSync"],
  "agent/src/job-tools.ts": ["the run's own folder in the library's .render: its staging, its record, and a result that may not have its place", "copyFile renameSync×2 rmSync×3 writeFileSync×2"],
  "agent/src/location-tools.ts": ["in a run's staging", "writeFile"],
  "agent/src/long-extend-tools.ts": ["in a run's staging", "writeFileSync×3"],
  "agent/src/media-meaning.ts": ["the cache of an index", "renameSync rmSync"],
  "agent/src/motion-tools.ts": ["a temporary folder", "rmSync"],
  "agent/src/paid-work.ts": ["a run's staging", "rm"],
  "agent/src/qwen-rented.ts": ["in a run's staging", "createWriteStream"],
  "agent/src/rented-ledger.ts": ["the library's own .render", "rmSync"],
  "agent/src/rented-records.ts": ["the library's own .render: the engine's records of rented machines", "renameSync writeFileSync"],
  "agent/src/release-tools.ts": ["in a release's staging, until it is whole and is asked for (putMade)", "copyFileSync×2 writeFileSync×3"],
  "agent/src/resolve-handoff.mjs": ["a file the person who runs it names", "link rm writeFile"],
  "agent/src/rig-tools.ts": ["a temporary folder", "rmSync"],
  "agent/src/vector-animation.ts": ["in a run's staging", "rm×3 writeFile"],
  "contracts/src/cache-mark.mjs": ["what is kept of an episode's renders, emptied once, and the engine's mark that it was", "rename rm×2 rmdir×2 writeFile"],
  "contracts/src/disk.mjs": ["the wrapper the history function asks the disk by: what is called by it is counted where it is", "fs[…]"],
  "contracts/src/file-history.mjs": ["the history function", "copyFile×4 link×2 linkSync rename×8 renameSync×7 rm×16 rmdir symlink×2 symlinkSync×2 writeFile×2"],
  "contracts/src/file-place.mjs": ["the probe of whether a disk folds case, removed as it is made", "….writeFile"],
  "contracts/src/file-revisions.mjs": ["the history function's store", "copyFile×2 rename×3 rm×5 writeFile×4"],
  "contracts/src/file-revisions-now.mjs": ["the same store, for what is written in one go", "copyRegularFileSync renameSync rmSync writeFileSync"],
  "contracts/src/guarded-write.mjs": ["the helper", "copyRegularFileSync×2 linkSync renameSync×7 rmSync×8 rmdirSync writeFileSync×3"],
  "contracts/src/journal-aside.mjs": ["the journal a unit begins with, made beside the one a person sets aside", "writeFile"],
  "contracts/src/journal.mjs": ["the journal's own appender", "appendFile"],
  "contracts/src/level-journal.mjs": ["the same of a channel's or a series' own journal", "appendFile"],
  "contracts/src/library-moves.mjs": ["the engine's count of the library's moves", "appendFile"],
  "contracts/src/lock-file.mjs": ["locks", "open unlink×5 writeFile×2"],
  "contracts/src/model-pairings.mjs": ["the engine's record of proven pairings", "renameSync rmSync×2 writeFileSync"],
  "contracts/src/move-at-once.mjs": ["the same, for what cannot wait", "appendFileSync×2"],
  "contracts/src/people.mjs": ["the lists this copy's person accepted, beside the operator key, and their copy in the library's own .people", "renameSync rmSync×3 writeFileSync"],
  "contracts/src/regular-file.mjs": ["the copy of a regular file: a write of whoever calls it, and counted there", "copyFileSync"],
  "contracts/src/read-checked.mjs": ["opens to read, by flags it is given", "open"],
  "contracts/src/older-spend.mjs": ["what was spent before the ledger, a line of the unit's own journal", "appendFileSync"],
  "contracts/src/recovered.mjs": ["what could not be put in place, kept in the cache", "appendFile copyFile rename rm rmdir writeFile×2"],
  "contracts/src/step-record.mjs": ["the engine's record of a step", "copyFile rename rm×2 writeFile"],
  "contracts/src/turn-files.mjs": ["the engine's record of a turn", "appendFileSync rename×6 rm×5 rmdir×2 unlink writeFile×9"],
  "contracts/src/unit-outputs.mjs": ["a tool's staging, and the cache; what is put in place goes through the history function", "rename rm×5 rmdir writeFile"],
  "contracts/src/unit-space.mjs": ["the engine's record of the space freed, and the previews, the proxies, the measures and the sections' files a person frees, each made again when asked for", "rename rm×8 rmdir writeFile"],
  "episode/src/archive-media.ts": ["a fetch's own hidden folder, and the empty ones it made again for a unit that was moved meanwhile", "rmSync×2 rmdirSync"],
  "episode/src/episode-render.ts": ["in a run's staging", "rmSync"],
  "episode/src/local-media.ts": ["in a temporary folder", "writeFileSync"],
  "episode/src/mapillary-produce.ts": ["in a making's own hidden folder", "writeFileSync"],
  "episode/src/media-derivatives.ts": ["in a temporary folder", "writeFileSync"],
  "episode/src/media-output.ts": ["a making's own hidden folder", "rmSync"],
  "episode/src/section-draw.ts": ["the cache of what the sections are drawn from", "copyFile link"],
  "episode/src/sections.ts": ["in a run's staging; what is put in place is asked for (putMade, placeOutputs)", "rmSync writeFileSync"],
  "episode/src/speech-align.ts": ["a temporary folder of the system's", "open rm×2 writeFile"],
  "episode/src/take-register.ts": ["in a run's staging", "writeFileSync×2"],
  "episode/src/template-code.ts": ["a fixture's own folder, until it is whole and is asked for (putMade)", "rmSync writeFileSync"],
  "episode/src/testing.ts": ["what tests make their libraries with", "appendFileSync cpSync×2 renameSync×2 writeFileSync×8"],
  "episode/src/version-compare.ts": ["a comparison's own hidden folders, until it is whole and is asked for; and the one before it, put back", "renameSync×2 rmSync×5 writeFileSync×2"],
  "film/src/cut-history.ts": ["a cut kept that no step names any more, where nobody took a look: the door is asked and the others told (movingIn); else by takeAway", "rmSync"],
  "film/src/cut-lock.ts": ["a lock", "copyFileSync linkSync renameSync rmSync rmdirSync unlinkSync×2 writeFileSync"],
  "film/src/cut-render.ts": ["the engine's own folders of a render: the one it is laid out in, emptied, and where its pieces were kept before", "rm×2"],
  "film/src/footage.ts": ["a link the person's own file is brought in by, asked for before (placeAsked), and what a stopped making leaves", "rmSync symlinkSync"],
  "film/src/render-lease.ts": ["a lock", "openSync rmSync unlinkSync writeSync"],
  "gateway/src/agent/session-record.ts": ["the engine's record of a unit's session, by its own appender", "open×5 ….appendFile"],
  "gateway/src/auth/token.ts": ["the credentials, outside the library", "writeFileSync"],
  "gateway/src/previews/previews.ts": ["the archives' previews, in a cache outside the library", "rename rm×3"],
  "gateway/src/requests/keys.ts": ["the engine's own .requests", "open×3 rename rm×4 writeFile ….writeFile"],
  "gateway/src/rpc/claude-manager.ts": ["a session's folder, outside the library", "rmSync×2"],
  "gateway/src/rpc/codex-manager.ts": ["a session's folder, outside the library", "rmSync×3"],
  "gateway/src/rpc/run-choice.ts": ["the gateway's own file, outside the library", "renameSync rmSync writeFileSync"],
  "gateway/src/server.ts": ["the gateway's address, outside the library", "renameSync rmSync unlinkSync writeFileSync"],
  "gateway/src/workspace/media-measures.ts": ["in a measure's own folder until it is whole: that, and every name given or taken away in the store, is asked for by media-store.ts", "writeFile×2"],
  "gateway/src/workspace/held-reading.ts": ["in a copy's staging, until it is whole and is asked for (@studio/cast placeCopy)", "copyFile"],
  "gateway/src/workspace/create-units.ts": ["a unit's own hidden folder, until it is whole and is asked for (putMade), and those a gateway that was killed left", "rm rmSync rmdirSync writeFileSync"],
  "integrations/graphics/src/index.ts": ["in a run's staging", "writeFileSync"],
  "runtime/src/channel-files.ts": ["the command line's: the files the engine keeps in a channel's folder, made there and never through a link", "renameSync rmSync writeFileSync"],
  "runtime/src/cli.ts": ["the command line's: the pairings Sergio ships", "writeFileSync"],
  "runtime/src/execution/takes.ts": ["the engine's store of takes, and a copy beside its place before it is asked for (putMade); the folders it made for one that is not put, empty", "copyFile×2 rename rm×3 rmdir"],
  "runtime/src/library-git.ts": ["the command line's: git's own folder of a channel, where a commit has a folder of its own, and the index and its lock", "copyFileSync linkSync renameSync×3 rmSync×6 writeFileSync×2"],
  "runtime/src/media-remote.ts": ["the command line's: a channel's media", "createWriteStream linkSync rmSync×2 symlinkSync"],
  "runtime/src/person.ts": ["the operator key, and the one before it: beside it, outside the library", "copyFileSync renameSync rmSync×2 writeFileSync"],
  "runtime/src/ports/file-lock.ts": ["a lock", "unlink×2 writeFile×3"],
  "runtime/src/ports/filesystem.ts": ["the port a new workspace is made by, from the command line, in a folder the route that asks for it has asked for", "rmSync×3 rmdirSync writeFileSync"],
  "runtime/src/references.ts": ["the command line's: a signed reference", "writeFileSync×2"],
  "runtime/src/sheet-review.ts": ["the engine's record of a person's review", "renameSync writeFileSync"],
  "runtime/src/theme-release.ts": ["the command line's: a theme's release", "cpSync renameSync×2 rmSync×2 writeFileSync×2"],
};

/** Those that move, take away or link something of a level by a call of their own, and tell the library's other processes. */
const TELLING = [
  "contracts/src/file-history.mjs", "contracts/src/guarded-write.mjs", "episode/src/version-compare.ts", "film/src/cut-history.ts", "film/src/footage.ts",
  "runtime/src/channel-files.ts", "runtime/src/media-remote.ts", "runtime/src/ports/filesystem.ts", "runtime/src/theme-release.ts",
];
/** Those that do it where no level is read: outside the library, in a staging, a cache, a lock, or a store of the engine's own, as said above. */
const QUIET = [
  "agent/claude/inbox-hook.mjs",
  "agent/cli/engine.mjs",
  "agent/cli/init.mjs",
  "agent/mcp/state.ts",
  "agent/src/comfyui-speech.ts",
  "agent/src/job-tools.ts",
  "agent/src/media-meaning.ts",
  "agent/src/motion-tools.ts",
  "agent/src/paid-work.ts",
  "agent/src/rented-ledger.ts",
  "agent/src/rented-records.ts",
  "agent/src/resolve-handoff.mjs",
  "agent/src/rig-tools.ts",
  "agent/src/vector-animation.ts",
  "contracts/src/cache-mark.mjs",
  "contracts/src/file-revisions-now.mjs",
  "contracts/src/file-revisions.mjs",
  "contracts/src/lock-file.mjs",
  "contracts/src/model-pairings.mjs",
  "contracts/src/people.mjs",
  "contracts/src/recovered.mjs",
  "contracts/src/step-record.mjs",
  "contracts/src/turn-files.mjs",
  "contracts/src/unit-outputs.mjs",
  "contracts/src/unit-space.mjs",
  "episode/src/speech-align.ts",
  "episode/src/archive-media.ts",
  "episode/src/episode-render.ts",
  "episode/src/media-output.ts",
  "episode/src/section-draw.ts",
  "episode/src/sections.ts",
  "episode/src/template-code.ts",
  "episode/src/testing.ts",
  "film/src/cut-lock.ts",
  // What only the engine writes, and no look reads by a link: emptied before a render, or taken away for good.
  "film/src/cut-render.ts",
  "film/src/render-lease.ts",
  "gateway/src/previews/previews.ts",
  "gateway/src/requests/keys.ts",
  "gateway/src/rpc/claude-manager.ts",
  "gateway/src/rpc/codex-manager.ts",
  "gateway/src/rpc/run-choice.ts",
  "gateway/src/server.ts",
  "gateway/src/workspace/create-units.ts",
  "runtime/src/execution/takes.ts",
  "runtime/src/person.ts",
  "runtime/src/ports/file-lock.ts",
  "runtime/src/sheet-review.ts",
  "runtime/src/library-git.ts",
];

/** Those that run a program, and what it does with files. */
const PROGRAMS: Record<string, string> = {
  "adapters/src/adapters/render-qa.ts": "ffprobe, which reads",
  "agent/cli/engine.mjs": "git and the package manager, on the engine's own folder",
  "agent/cli/init.mjs": "git, in the studio's folder as it is made",
  "agent/cli/update.mjs": "git and the package manager, on the engine's own checkout",
  "agent/mcp/apart.ts": "a tool in a process of its own, which asks as the tools do",
  "agent/mcp/process-tree.mjs": "ps and taskkill",
  "agent/src/avatar-tools.ts": "ffprobe, which reads",
  "agent/src/blender-tools.ts": "asks FFmpeg its version",
  "agent/src/capability-tools.ts": "ffprobe, and FFmpeg into a run's staging",
  "agent/src/comfyui-speech.ts": "FFmpeg, in a temporary folder",
  "agent/src/comfyui-workflows.ts": "ffprobe, which reads",
  "agent/src/face-shots.ts": "FFmpeg, into the staging its caller gives",
  "agent/src/issue-report.ts": "git and gh: the engine's commit, and an issue",
  "agent/src/job-references.ts": "none: it reads what a declared job names",
  "agent/src/job-tools.ts": "a declared job's commands: each result it names, and the file its final step names, is asked for; what a program writes under other names is not",
  "agent/src/location-tools.ts": "FFmpeg, in the folder a set of views is being made in",
  "agent/src/long-extend-tools.ts": "FFmpeg, into a run's staging",
  "agent/src/media-programs.ts": "FFmpeg and ffprobe, asked for their version",
  "agent/src/multitrack-compose.ts": "FFmpeg, into a run's staging",
  "agent/src/resolve-handoff.mjs": "ffprobe, which reads",
  "agent/src/vector-animation.ts": "ImageMagick and FFmpeg, into a run's staging",
  "contracts/src/windows-key-acl.mjs": "asks Windows who may read a key",
  "episode/src/archive-media.ts": "ffprobe, which reads",
  "episode/src/media-process.ts": "FFmpeg and ffprobe for their callers, into a temporary folder",
  "episode/src/render-concurrency.ts": "asks the machine its memory",
  "episode/src/section-draw.ts": "ffprobe, and FFmpeg into a run's staging",
  "episode/src/speech-align.ts": "FFmpeg and ffprobe, which read, and write into a temporary folder of the system's",
  "episode/src/testing.ts": "FFmpeg, into the episode a test makes",
  "episode/src/version-compare.ts": "FFmpeg, into a folder of the unit's cache",
  "gateway/src/rpc/adapter-bridge.ts": "asks FFmpeg what it can do",
  "gateway/src/rpc/agent-choice.ts": "asks an agent its version",
  "gateway/src/rpc/client.ts": "the agent itself, which has its own hands (ADR-0073)",
  "gateway/src/rpc/codex-client.ts": "the agent itself, which has its own hands (ADR-0073)",
  "gateway/src/runtime/client.ts": "the runtime's command line: a snapshot, and a new episode, each of whose files the route asks for before",
  "runtime/src/library-git.ts": "git, from the command line: a channel's repository",
  "integrations/graphics/src/index.ts": "FFmpeg, into a run's staging",
};

const MOVES = /\b(rename|rm|rmdir|unlink|symlink|link|cp)(Sync)?\b/;
const TELLS = /\b(movingIn|movedHere|movedLater)\(/;

// ── What a source does ──────────────────────────────────────────────────────

const WRITES = new Set("writeFile appendFile rename rm rmdir unlink copyFile cp link symlink truncate ftruncate write writev".split(" ").flatMap((name) => [name, `${name}Sync`]).concat("createWriteStream", "copyRegularFileSync"));
const OPENS = new Set(["open", "openSync"]);
/** What an open file, or a module of the file system under a name not known, is asked by. */
const OF_A_VALUE = new Set(["writeFile", "appendFile", "truncate", "createWriteStream"]);
/** The reader of a regular file, which copies one too (contracts regular-file.mjs). */
const READER = /(^|\/)regular-file\.mjs$/;
/** The disk's own, and the wrapper of it that the history function asks by. */
const FILES = /^(node:)?fs(\/promises)?$|^fs-extra$|\/disk\.mjs$/;
const RUNS = /^(node:)?child_process$|^execa$|^cross-spawn$|^@av\/jobs$/;

function usesOf(text: string, name = "a.ts"): { writes: string; runs: boolean } {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  /** Local names of the module itself, and of what is taken from it. */
  const modules = new Set<string>();
  const taken = new Map<string, string>();
  const found = new Map<string, number>();
  let runs = false;
  const count = (what: string) => found.set(what, (found.get(what) ?? 0) + 1);

  /** Which module an expression is: imported, required, awaited, or by a name it was given. */
  const moduleOf = (of: ts.Expression): "files" | "runs" | null => {
    let node = of;
    while (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
    if (ts.isIdentifier(node)) return modules.has(node.text) ? "files" : null;
    if (ts.isPropertyAccessExpression(node)) return node.name.text === "promises" || node.name.text === "default" ? moduleOf(node.expression) : null;
    if (!ts.isCallExpression(node)) return null;
    const [asked] = node.arguments;
    const by = node.expression.kind === ts.SyntaxKind.ImportKeyword || /(^|\.)(\w*require|getBuiltinModule)$/i.test(node.expression.getText());
    if (!by || !asked || !ts.isStringLiteralLike(asked)) return null;
    return FILES.test(asked.text) ? "files" : RUNS.test(asked.text) ? "runs" : null;
  };
  const take = (what: string, as: ts.BindingName) => {
    if (!ts.isIdentifier(as)) return bind(as);
    if (what === "promises" || what === "default") modules.add(as.text);
    else taken.set(as.text, what);
  };
  const bind = (names: ts.BindingName): void => {
    if (ts.isIdentifier(names)) return void modules.add(names.text);
    for (const each of names.elements) {
      if (ts.isOmittedExpression(each)) continue;
      if (each.dotDotDotToken) bind(each.name);
      else take((each.propertyName ?? each.name).getText(), each.name);
    }
  };
  const declared = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.importClause && !node.importClause.isTypeOnly) {
      const { name: whole, namedBindings: names } = node.importClause;
      if (RUNS.test(node.moduleSpecifier.text)) runs = true;
      // What copies a file for the modules that copy one is a write where it is called, as node:fs's own is.
      else if (READER.test(node.moduleSpecifier.text) && names && ts.isNamedImports(names)) for (const each of names.elements) take((each.propertyName ?? each.name).text, each.name);
      else if (FILES.test(node.moduleSpecifier.text)) {
        if (whole) modules.add(whole.text);
        if (names && ts.isNamespaceImport(names)) modules.add(names.name.text);
        else if (names) for (const each of names.elements) if (!each.isTypeOnly) take((each.propertyName ?? each.name).text, each.name);
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer && moduleOf(node.initializer) === "files") bind(node.name);
    if (ts.isCallExpression(node) && moduleOf(node) === "runs") runs = true;
    ts.forEachChild(node, declared);
  };
  // Twice: a name can be given another before the line that says what it is.
  declared(source);
  declared(source);

  const reads = (node: ts.Node): boolean => {
    const call = node.parent;
    if (!ts.isCallExpression(call) || call.expression !== node) return false;
    const flags = call.arguments[1]?.getText();
    return flags === undefined || /^["']r["']$/.test(flags) || (/O_RDONLY/.test(flags) && !/O_(WRONLY|RDWR|CREAT|TRUNC|APPEND)/.test(flags));
  };
  const used = (what: string, node: ts.Node) => {
    if (WRITES.has(what) || (OPENS.has(what) && !reads(node))) count(what);
  };
  /** Whether an identifier is a use of the name, and not a property, a parameter or a declaration of its own. */
  const isUse = (node: ts.Identifier): boolean => {
    const at = node.parent as ts.Node & { name?: ts.Node; propertyName?: ts.Node };
    return at.name !== node && at.propertyName !== node && !ts.isTypeQueryNode(at) || ts.isShorthandPropertyAssignment(at);
  };
  const walk = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && FILES.test((node.moduleSpecifier as ts.StringLiteral).text)) count("export");
    if (ts.isPropertyAccessExpression(node)) {
      if (moduleOf(node.expression) === "files") return used(node.name.text, node);
      if (/^(globalThis\.)?Bun$/.test(node.expression.getText()) && node.name.text === "write") count("Bun.write");
      if (OF_A_VALUE.has(node.name.text) && ts.isCallExpression(node.parent) && node.parent.expression === node) count(`….${node.name.text}`);
    }
    if (ts.isElementAccessExpression(node) && moduleOf(node.expression) === "files") count("fs[…]");
    if (ts.isIdentifier(node) && taken.has(node.text) && isUse(node)) used(taken.get(node.text)!, node);
    ts.forEachChild(node, walk);
  };
  walk(source);
  return { writes: [...found].sort(([a], [b]) => (a < b ? -1 : 1)).map(([what, n]) => (n > 1 ? `${what}×${n}` : what)).join(" "), runs };
}

function librariesTold(text: string, name: string): string[] {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const told: string[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText() === "movingIn") told.push(node.arguments[2]?.getText() ?? "none");
    ts.forEachChild(node, walk);
  };
  walk(source);
  return told;
}

const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const at = path.join(dir, entry.name);
  // A developer's own scripts and benches, tests, and what is built, run in no library.
  if (entry.isDirectory()) return entry.name.startsWith(".") || /^(node_modules|dist|tests?|fixtures|scripts|bench)$/.test(entry.name) ? [] : sources(at);
  return /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.d\.[cm]?ts$|\.(test|config)\.[cm]?[jt]s$/.test(entry.name) ? [at] : [];
});

it("every source of studio/ and integrations/ that writes files, or runs a program, is in a list, with each use it makes", { timeout: 60_000 }, () => {
  const writes: Record<string, string> = {};
  const programs: string[] = [];
  const moves = { telling: [] as string[], quiet: [] as string[] };
  /** What each call of movingIn says of the library it moves something in: its third argument. */
  const told: string[] = [];
  let read = 0;
  for (const tree of ["studio", "integrations"]) {
    for (const file of sources(path.join(REPO, tree))) {
      const text = readFileSync(file, "utf-8");
      const { writes: does, runs } = usesOf(text, file);
      const named = path.relative(REPO, file).split(path.sep).join("/").replace(/^studio\//, "");
      read += 1;
      if (does) writes[named] = does;
      if (runs) programs.push(named);
      if (TELLS.test(text)) told.push(...librariesTold(text, file).map((root) => `${named}: ${root}`));
      if (MOVES.test(does)) moves[TELLS.test(text) ? "telling" : "quiet"].push(named);
    }
  }
  expect(read).toBeGreaterThan(400);
  expect(writes, "write it by putFile, putCopy, takeAway or the others of guarded-write.mjs, inside atTheDoors")
    .toEqual(Object.fromEntries(Object.entries(APART).map(([file, [, does]]) => [file, does])));
  expect(moves.telling.sort(), "what moves something of a level tells of it: movingIn, or the helper").toEqual([...TELLING].sort());
  expect(moves.quiet.filter((file) => !(file in APART))).toEqual([]);
  expect(moves.quiet.sort(), "it moves nothing of a level, or it tells of it (movingIn)").toEqual([...QUIET].sort());
  expect(told.sort(), "each says which library it is in, and none is looked for: given none, movingIn refuses").toEqual([
    // With no look taken nothing says it, and the helper moves nothing.
    "contracts/src/doors.mjs: undefined",
    "episode/src/version-compare.ts: whereUnitIs(episodeDir).root",
    "film/src/cut-history.ts: root",
    "runtime/src/channel-files.ts: dirname(resolve(channelDir))",
    "runtime/src/media-remote.ts: dirname(resolve(channelDir))",
    "runtime/src/ports/filesystem.ts: this.library!", "runtime/src/ports/filesystem.ts: this.library!", "runtime/src/ports/filesystem.ts: this.library!",
    "runtime/src/theme-release.ts: library", "runtime/src/theme-release.ts: whereUnitIs(seriesDir).root",
  ]);
  expect(programs.sort(), "say what the program does with files").toEqual(Object.keys(PROGRAMS).sort());
});

/** What the engine writes for itself, in nobody's name (contracts doors.mjs `enginesOwn`), and why: another needs its reason here. */
const ENGINES_OWN: Record<string, string> = {
  "gateway/src/workspace/media-store.ts": "a project's measures and proxies, made for a page that reads, by either credential: they are the engine's, whoever asked",
};

it("only the sources in a list write in the engine's own name, each with its reason", { timeout: 60_000 }, () => {
  const naming = ["studio", "integrations"].flatMap((tree) => sources(path.join(REPO, tree)))
    .filter((file) => /\benginesOwn\b/.test(readFileSync(file, "utf-8")))
    .map((file) => path.relative(REPO, file).split(path.sep).join("/").replace(/^studio\//, ""));
  expect(naming.filter((file) => file !== "contracts/src/doors.mjs").sort(), "write by atTheDoors, in the name of who asked").toEqual(Object.keys(ENGINES_OWN).sort());
});

it.each([
  ['import { writeFile } from "node:fs/promises"; await writeFile(a, b);', "writeFile"],
  ['import { writeFile as put } from "node:fs/promises"; await put(a, b); run(put);', "writeFile×2"],
  ['import { writeFileSync as writeFile } from "fs"; writeFile(a, b);', "writeFileSync"],
  ['import * as disk from "node:fs"; disk.renameSync(a, b); disk.promises.rm(a);', "renameSync rm"],
  ['import disk, { promises as later } from "node:fs"; disk.rmSync(a); later.unlink(a);', "rmSync unlink"],
  ['import { promises } from "node:fs"; const { writeFile: put } = promises; put(a, b);', "writeFile"],
  ['const disk = await import("node:fs"); disk.writeFileSync(a, b);', "writeFileSync"],
  ['(await import("node:fs/promises")).writeFile(a, b);', "writeFile"],
  ['const { rename: go } = await import("node:fs/promises"); go(a, b);', "rename"],
  ['const disk = require("fs"); const { promises: later } = disk; later.cp(a, b);', "cp"],
  ['const disk = process.getBuiltinModule("node:fs"); disk.linkSync(a, b);', "linkSync"],
  ['import { openSync, writeSync } from "node:fs"; const fd = openSync(a, "w"); writeSync(fd, b);', "openSync writeSync"],
  ['import { open } from "node:fs/promises"; const file = await open(a, flags); await file.writeFile(b);', "open ….writeFile"],
  ['import fs from "node:fs"; fs[name](a, b);', "fs[…]"],
  ['import fse from "fs-extra"; fse.copyFile(a, b);', "copyFile"],
  ['export { writeFile } from "node:fs/promises";', "export"],
  ['await Bun.write(a, b); const put = globalThis.Bun.write;', "Bun.write×2"],
  ['import fs from "node:fs"; const put = fs.writeFileSync; put(a, b);', "writeFileSync"],
  ['import { readFileSync, openSync, constants } from "node:fs"; readFileSync(a); openSync(a); openSync(a, "r"); openSync(a, constants.O_RDONLY | constants.O_NOFOLLOW);', ""],
  ['import type { writeFile } from "node:fs"; const x = { writeFile: 1 }; x.rename(a, b);', ""],
])("reads what a source does with files: %s", (text, does) => {
  expect(usesOf(text).writes).toBe(does);
});

it.each(['import { spawn as go } from "node:child_process"; go(a);', 'const { exec } = await import("child_process"); exec(a);', 'import { execa } from "execa";'])("knows a source that runs a program: %s", (text) => {
  expect(usesOf(text).runs).toBe(true);
});
