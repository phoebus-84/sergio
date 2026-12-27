// The engine package (tools/package-engine.mjs): the rules it packs by. The
// whole build — an install, an archive, the engine started from it — runs on
// each system in .github/workflows/engine-package.yml, not here.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  checksumLine,
  claudeBinary,
  currentTarget,
  engineManifest,
  foreignPackages,
  packageName,
  pathForCheck,
  pathWithoutRuntimes,
  readsACharacter,
  runsOn,
  sha256,
  unlinkWorkspaces,
  verify,
  workspaceLinks,
} from "../package-engine.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const scratch = mkdtempSync(join(tmpdir(), "package-engine-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const LINUX = { platform: "linux", arch: "x64", libc: "glibc" };
const MUSL = { platform: "linux", arch: "x64", libc: "musl" };
const MAC = { platform: "darwin", arch: "arm64", libc: null };
const WINDOWS = { platform: "win32", arch: "x64", libc: null };

test("a package is named for its release and its system", () => {
  assert.equal(packageName("0.4.2", MAC), "sergio-engine-0.4.2-darwin-arm64");
  assert.equal(packageName("0.4.2", LINUX), "sergio-engine-0.4.2-linux-x64");
  assert.equal(packageName("0.4.2", MUSL), "sergio-engine-0.4.2-linux-x64-musl");
  assert.equal(packageName("1.0.0", WINDOWS), "sergio-engine-1.0.0-win32-x64");
});

test("this system is one a package can be named for", () => {
  const target = currentTarget();
  assert.equal(target.platform, process.platform);
  assert.equal(target.arch, process.arch);
  if (process.platform === "linux") assert.match(target.libc, /^(glibc|musl)$/);
  else assert.equal(target.libc, null);
});

test("a dependency runs where its own manifest says", () => {
  assert.equal(runsOn({ name: "plain" }, LINUX), true);
  assert.equal(runsOn({ os: ["linux"], cpu: ["x64"], libc: ["glibc"] }, LINUX), true);
  assert.equal(runsOn({ os: ["linux"], cpu: ["x64"], libc: ["musl"] }, LINUX), false);
  assert.equal(runsOn({ os: ["linux"], cpu: ["x64"], libc: ["musl"] }, MUSL), true);
  assert.equal(runsOn({ os: ["darwin"] }, LINUX), false);
  assert.equal(runsOn({ os: ["linux"], cpu: ["arm64"] }, LINUX), false);
  // npm's refusals: everything but the named.
  assert.equal(runsOn({ os: ["!win32"] }, MAC), true);
  assert.equal(runsOn({ os: ["!win32"] }, WINDOWS), false);
  // libc says nothing off Linux.
  assert.equal(runsOn({ os: ["darwin"], cpu: ["arm64"], libc: ["glibc"] }, MAC), true);
});

test("packages built for another system are found; linked workspaces are left alone", () => {
  const modules = join(scratch, "node_modules");
  const pkg = (dir, manifest) => {
    mkdirSync(join(modules, dir), { recursive: true });
    writeFileSync(join(modules, dir, "package.json"), JSON.stringify(manifest));
  };
  pkg("plain", { name: "plain" });
  pkg("@native/tool-linux-x64-gnu", { name: "@native/tool-linux-x64-gnu", os: ["linux"], cpu: ["x64"], libc: ["glibc"] });
  pkg("@native/tool-linux-x64-musl", { name: "@native/tool-linux-x64-musl", os: ["linux"], cpu: ["x64"], libc: ["musl"] });
  pkg("@native/tool-darwin-arm64", { name: "@native/tool-darwin-arm64", os: ["darwin"], cpu: ["arm64"] });
  pkg("plain/node_modules/deep-win", { name: "deep-win", os: ["win32"] });
  // A workspace, linked the way a package manager links it, declaring nonsense.
  const workspace = join(scratch, "workspace");
  mkdirSync(workspace);
  writeFileSync(join(workspace, "package.json"), JSON.stringify({ name: "@studio/thing", os: ["plan9"] }));
  mkdirSync(join(modules, "@studio"));
  symlinkSync(workspace, join(modules, "@studio", "thing"), "junction");

  const relative = (target) => foreignPackages(modules, target).map((dir) => dir.slice(modules.length + 1).replaceAll("\\", "/"));
  assert.deepEqual(relative(LINUX), ["@native/tool-darwin-arm64", "@native/tool-linux-x64-musl", "plain/node_modules/deep-win"]);
  assert.deepEqual(relative(MAC), ["@native/tool-linux-x64-gnu", "@native/tool-linux-x64-musl", "plain/node_modules/deep-win"]);
  assert.deepEqual(foreignPackages(join(scratch, "nowhere"), LINUX), []);
});

test("a workspace in node_modules is the workspace, and anything else is said", () => {
  const app = join(scratch, "linked");
  const workspace = (dir, name) => {
    mkdirSync(join(app, dir), { recursive: true });
    writeFileSync(join(app, dir, "package.json"), JSON.stringify({ name }));
  };
  for (const [dir, name] of [["studio/agent", "@studio/agent"], ["studio/copied", "@studio/copied"], ["studio/astray", "@studio/astray"], ["studio/dangling", "@studio/dangling"], ["packages/absent", "@av/absent"]]) workspace(dir, name);
  mkdirSync(join(app, "studio", "unnamed"));
  writeFileSync(join(app, "package.json"), JSON.stringify({ workspaces: ["studio/agent", "studio/copied", "studio/astray", "studio/dangling", "packages/absent", "studio/unnamed"] }));
  const modules = join(app, "node_modules", "@studio");
  mkdirSync(modules, { recursive: true });
  symlinkSync(join(app, "studio", "agent"), join(modules, "agent"), "junction");
  // What an archive unpacked without links leaves: the files, a second time.
  mkdirSync(join(modules, "copied"));
  writeFileSync(join(modules, "copied", "package.json"), JSON.stringify({ name: "@studio/copied" }));
  symlinkSync(join(app, "studio", "copied"), join(modules, "astray"), "junction");
  symlinkSync(join(app, "studio", "gone"), join(modules, "dangling"), "junction");

  const is = Object.fromEntries(workspaceLinks(app).map((link) => [link.name, link.is]));
  assert.deepEqual(Object.keys(is), ["@studio/agent", "@studio/copied", "@studio/astray", "@studio/dangling", "@av/absent"]);
  assert.equal(is["@studio/agent"], "the workspace");
  assert.equal(is["@studio/copied"], "a copy, not a link");
  assert.match(is["@studio/astray"], /^a link to .*copied$/);
  assert.match(is["@studio/dangling"], /^a link to .*gone, which is not there$/);
  assert.equal(is["@av/absent"], "missing");
});

test("a Windows package lists its workspaces' links and carries none", () => {
  const dir = join(scratch, "unlinked");
  const app = join(dir, "app");
  for (const [workspace, name] of [["studio/agent", "@studio/agent"], ["packages/graphics", "@av/graphics"]]) {
    mkdirSync(join(app, workspace), { recursive: true });
    writeFileSync(join(app, workspace, "package.json"), JSON.stringify({ name }));
    mkdirSync(join(app, "node_modules", name.split("/")[0]), { recursive: true });
    symlinkSync(join(app, workspace), join(app, "node_modules", ...name.split("/")), "junction");
  }
  writeFileSync(join(app, "package.json"), JSON.stringify({ workspaces: ["studio/agent", "packages/graphics"] }));

  const links = unlinkWorkspaces(dir);
  assert.deepEqual(links, [
    { path: "app/node_modules/@studio/agent", target: "app/studio/agent" },
    { path: "app/node_modules/@av/graphics", target: "app/packages/graphics" },
  ]);
  assert.deepEqual(workspaceLinks(app).map((link) => link.is), ["missing", "missing"]);
  // The link went, not the workspace it led to.
  assert.equal(JSON.parse(readFileSync(join(app, "studio", "agent", "package.json"), "utf-8")).name, "@studio/agent");

  const manifest = engineManifest({ version: "0.4.2", commit: "8cb232de225a", contracts: "0.9.0", target: WINDOWS, node: "22.11.0", links });
  assert.deepEqual(manifest.links, links);
});

test("the manifest says what the package is and how to start it", () => {
  const manifest = engineManifest({ version: "0.4.2", commit: "8cb232de225a", contracts: "0.9.0", target: LINUX, node: "22.11.0" });
  assert.deepEqual(manifest, {
    manifest: 1,
    name: "sergio-engine",
    version: "0.4.2",
    commit: "8cb232de225a",
    contracts: "0.9.0",
    platform: "linux",
    arch: "x64",
    libc: "glibc",
    node: "22.11.0",
    commands: { sergio: ["runtime/node", "app/bin/sergio"] },
  });
  const windows = engineManifest({ version: "0.4.2", commit: "8cb232de225a", contracts: "0.9.0", target: WINDOWS, node: "22.11.0" });
  assert.deepEqual(windows.commands.sergio, ["runtime/node.exe", "app/bin/sergio"]);
  assert.equal("libc" in windows, false);
});

test("the Claude binary is looked for where the Agent SDK keeps it", () => {
  assert.equal(claudeBinary(LINUX), "@anthropic-ai/claude-agent-sdk-linux-x64/claude");
  assert.equal(claudeBinary(MUSL), "@anthropic-ai/claude-agent-sdk-linux-x64-musl/claude");
  assert.equal(claudeBinary(MAC), "@anthropic-ai/claude-agent-sdk-darwin-arm64/claude");
  assert.equal(claudeBinary(WINDOWS), "@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe");
  // The names the SDK itself declares: a rename there has to fail here, not in a release.
  const sdk = JSON.parse(readFileSync(new URL("../../node_modules/@anthropic-ai/claude-agent-sdk/package.json", import.meta.url), "utf-8"));
  for (const target of [LINUX, MUSL, MAC, WINDOWS]) {
    assert.ok(claudeBinary(target).split("/").slice(0, 2).join("/") in sdk.optionalDependencies, claudeBinary(target));
  }
});

test("a PATH for a machine without Node leaves out the folders that hold one", () => {
  const holds = (files) => (file) => files.includes(file.replaceAll("\\", "/"));
  assert.equal(
    pathWithoutRuntimes("/opt/node/bin:/usr/bin:/home/me/.bun/bin:/bin", "linux", holds(["/opt/node/bin/node", "/home/me/.bun/bin/bun"])),
    "/usr/bin:/bin",
  );
  assert.equal(
    pathWithoutRuntimes("C:\\nodejs;C:\\Git\\cmd;C:\\npm", "win32", holds(["C:/nodejs/node.exe", "C:/npm/npx.cmd"])),
    "C:\\Git\\cmd",
  );
  assert.equal(pathWithoutRuntimes(undefined, "linux", () => false), "");
});

test("off Windows, the runtimes are stand-ins that fail and are written down", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(join(scratch, "check-"));
  const bare = pathForCheck(dir, process.platform, process.env.PATH);
  assert.deepEqual(bare.called(), []);
  for (const name of ["node", "npx"]) {
    assert.throws(() => execFileSync(name, ["--version"], { env: { ...process.env, PATH: bare.path }, stdio: "ignore" }));
  }
  assert.deepEqual(bare.called(), ["node --version", "npx --version"]);
  // What is not a runtime is still found.
  execFileSync("git", ["--version"], { env: { ...process.env, PATH: bare.path }, stdio: "ignore" });
});

// What a release publishes is built by .github/workflows/engine-package.yml.
// With whatever Bun is newest that day, two builds of one tag could install
// differently; the workflow names the Bun the repository does.
test("the packages are built with the Bun package.json names", () => {
  const root = join(import.meta.dirname, "..", "..");
  const { packageManager } = JSON.parse(readFileSync(join(root, "package.json"), "utf-8"));
  const named = /^bun@(\d+\.\d+\.\d+)$/.exec(packageManager)?.[1];
  assert.ok(named, `package.json's packageManager names one Bun release: ${packageManager}`);
  const workflow = readFileSync(join(root, ".github", "workflows", "engine-package.yml"), "utf-8");
  const setups = workflow.match(/^\s*-?\s*uses: oven-sh\/setup-bun@/gm) ?? [];
  const versions = [...workflow.matchAll(/^\s*bun-version:\s*"?([^"\s#]+)"?/gm)].map((match) => match[1]);
  assert.ok(setups.length > 0, "the workflow sets up Bun");
  assert.doesNotMatch(workflow, /bun-version-file:/);
  assert.deepEqual(versions, setups.map(() => named), "each setup-bun in engine-package.yml names package.json's Bun");
});

test("a checksum is the line sha256sum checks", async () => {
  const file = join(scratch, "archive.tar.gz");
  writeFileSync(file, "abc");
  const hex = await sha256(file);
  assert.equal(hex, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(checksumLine(hex, "archive.tar.gz"), `${hex}  archive.tar.gz\n`);
});

// The package's own check reads a character: here with this checkout's engine, there with the package's.
test("the check of a package makes a character and reads it with the engine's own tools", async () => {
  const cwd = mkdtempSync(join(scratch, "studio-"));
  await readsACharacter([process.execPath, join(ROOT, "bin", "sergio")], { cwd, env: { PATH: process.env.PATH, HOME: cwd } }, join(cwd, "characters"));
});

test("and fails for an engine that does not read it, or does not say what is wrong with it", async () => {
  /** An engine whose tools answer so. */
  const engine = (name, answers) => {
    const file = join(scratch, `${name}.mjs`);
    writeFileSync(file, `
      import { createInterface } from "node:readline";
      import { mkdirSync, writeFileSync } from "node:fs";
      const answers = ${JSON.stringify(answers)};
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) continue;
        if (params.name === "pva_create_character") {
          const dir = process.env.AVG_LIBRARY_ROOT + "/package-check/characters/somebody";
          mkdirSync(dir, { recursive: true });
          writeFileSync(dir + "/backstory.md", "");
        }
        const result = method !== "tools/call" ? {} : params.name === "pva_characters" ? answers.shift() : { content: [] };
        console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
      }`);
    return [process.execPath, file];
  };
  const says = (text, isError = false) => ({ content: [{ type: "text", text }], isError });
  const whole = says("Somebody (package-check/somebody) · draft");
  const check = (name, answers) => {
    const cwd = mkdtempSync(join(scratch, "studio-"));
    return readsACharacter(engine(name, answers), { cwd, env: { PATH: process.env.PATH, HOME: cwd } }, join(cwd, "characters"));
  };
  await assert.rejects(check("throws", [says("Cannot find package 'yaml'", true)]), /pva_characters failed: Cannot find package 'yaml'/);
  await assert.rejects(check("reads-nothing", [says("package-check has no character yet")]), /did not read the character just made/);
  const told = says(`${whole.content[0].text}\n  ❌ release-changed: its files changed`);
  await assert.rejects(check("finds-fault", [told, says("❌ missing-document: backstory.md is not there")]), /did not read the character just made/);
  await assert.rejects(check("sees-nothing", [whole, whole]), /did not say that a document of the character is gone/);
});

test("the whole check of a package asks for the character: an engine that starts and does not read one is refused for that", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(scratch, "package-"));
  mkdirSync(join(dir, "app"));
  writeFileSync(join(dir, "app", "package.json"), "{}");
  symlinkSync(process.execPath, join(dir, "node"));
  writeFileSync(join(dir, "engine.json"), JSON.stringify({ version: "1.0.0", commit: "abc", contracts: "1.0.0", platform: "linux", arch: "x64", commands: { sergio: ["node", "sergio.mjs"] } }));
  writeFileSync(join(dir, "sergio.mjs"), `
    import { createInterface } from "node:readline";
    import { mkdirSync } from "node:fs";
    const [asked, studio] = process.argv.slice(2);
    if (asked === "version") console.log("sergio 1.0.0 (abc)");
    else if (asked === "init") mkdirSync(studio + "/library", { recursive: true });
    else if (asked !== "mcp") process.exit(3);
    else for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      const result = method === "tools/list" ? { tools: [{ name: "pva_characters" }] }
        : params?.name === "pva_characters" ? { isError: true, content: [{ type: "text", text: "no reader of characters" }] } : { content: [] };
      if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    }`);
  await assert.rejects(verify(dir), /pva_characters failed: no reader of characters/);
});
