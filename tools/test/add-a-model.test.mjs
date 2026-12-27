// docs/how-to/add-a-model.md, done as it says (ADR-0091, ADR-0102).
//
// The page is read here: each way a model comes in has its steps, the files
// and the lines they touch, and what a check says when one is left out. They
// are followed on a copy of the code, with the page's made-up models; the
// model is then offered, priced, chosen and proven (fixtures/a-model-added.mjs),
// and each step left out is looked for in the words the page quotes. So when
// the page and the code disagree, this fails: mend whichever is wrong.
//
// No provider is asked and nothing of this checkout is written.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { describe, it } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { ownFolder } from "./fixtures/own-folder.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const PAGE = "docs/how-to/add-a-model.md";
const page = readFileSync(join(ROOT, PAGE), "utf-8");

// ── The page ───────────────────────────────────────────────────────────────

const BLOCK = String.raw`\n\n\x60\x60\x60\w*\n([\s\S]*?)\n\x60\x60\x60`;
const all = (text, pattern) => [...text.matchAll(new RegExp(pattern, "g"))].map((m) => m.slice(1));
const only = (text, pattern) => all(text, pattern)[0];

/** What a step does to a file, by the sentence that says it: each a way to change the file's text. */
const CHANGES = [
  ["In `([^`]+)`, above the line `+(.+?)`+, add:", ([file, line, block]) => ({ file, change: (text) => at(text, line, `${block}\n\n${line}`) })],
  ["In `([^`]+)`, below the line `(.+)`, add:", ([file, line, block]) => ({ file, change: (text) => at(text, line, `${line}\n${block}`) })],
  ["Make `([^`]+)`:", ([file, block]) => ({ file, made: true, change: () => `${block}\n` })],
  ["In `([^`]+)`, in the entry whose `size` is `(.+)` and `profile` is `(.+)`, write:", ([file, size, profile, block]) => ({
    file, size, profile, replaces: true, change: (text) => `${JSON.stringify(JSON.parse(text).map((one) => (one.size === size && one.profile === profile ? { ...one, ...JSON.parse(block) } : one)), null, 2)}\n`,
  })],
  ["In `([^`]+)`, in place of the line of the checkpoint it replaces, write:", ([file, block]) => ({
    file, change: (text, { replaced }) => { const line = text.split("\n").find((one) => one.includes(`"local:${replaced}"`)); assert.ok(line, `${file} has the checkpoint replaced`); return at(text, line, block); },
  })],
  ["Run:", ([command]) => ({ command })],
];

/** The text with that whole line, which is there once, put as said. */
function at(text, line, put) {
  const lines = text.split("\n");
  assert.equal(lines.filter((one) => one === line || one.trim() === line).length, 1, `the page's line is there once: ${line}`);
  return lines.map((one) => (one === line || one.trim() === line ? put : one)).join("\n");
}

function waysOf(text) {
  const sections = text.split(/^## /m).slice(1).filter((section) => section.includes("**Step 1."));
  const titleOf = (section) => section.split("\n")[0];
  const stepsOf = (section) => section.split(/^(?=\*\*Step \d)/m).slice(1);
  /** A section's steps as they are written; where it takes the others from another way, those too, with its own names in place of that way's. */
  const written = (section) => {
    const own = stepsOf(section).map((step) => ({ step }));
    const [from, names] = only(section, "The other steps are those of \\[(.+?)\\]\\(#.+?\\), with (.+)\\.\\n") ?? [];
    if (!from) return own;
    const base = sections.find((one) => titleOf(one) === from);
    assert.ok(base, `${titleOf(section)} takes its steps from a way there is: ${from}`);
    const instead = all(names, "`(.+?)` for `(.+?)`");
    const number = ({ step }) => Number(/^\*\*Step (\d+)/.exec(step)[1]);
    return stepsOf(base).map((step) => ({ step: instead.reduce((words, [put, was]) => words.replaceAll(was, put), step), inherited: true }))
      .map((step) => own.find((one) => number(one) === number(step)) ?? step);
  };
  return sections.map((section) => ({
    title: titleOf(section),
    steps: written(section).map(({ step, inherited = false }) => {
      const found = CHANGES.map(([sentence, make]) => { const m = only(step, sentence + BLOCK); return m && make(m); }).filter(Boolean);
      assert.equal(found.length, 1, `a step says one thing to do, in a sentence this test reads:\n${step.slice(0, 200)}`);
      return {
        ...found[0], inherited, title: only(step, "\\*\\*(Step \\d+\\. .+?)\\*\\*")[0],
        lines: found[0].command ? 0 : only(step, ":" + BLOCK)[0].split("\n").length,
        leftOut: only(step, "Left out, `(.+)` says:" + BLOCK),
        without: only(step, "Without its `(\\w+)`, `(.+)` says:" + BLOCK),
      };
    }),
  }));
}

const ways = waysOf(page);
const mistakes = all(page, "\\*\\*(.+?)\\*\\* In `([^`]+)`, write `(.+?)` for `(.+?)`\\. Then `(.+?)` says:" + BLOCK);

// ── A copy of the code ─────────────────────────────────────────────────────

const { path: copies, scratch, start, end } = ownFolder("sergio-add-a-model");
const link = (target, path) => symlinkSync(target, path, process.platform === "win32" ? "junction" : undefined);

/** What no step and no check of the page reads: pictures, and the tests of the other workspaces. */
const UNREAD = /^(?:packages|studio|integrations)\/[^/]+\/(?:docs\/.*(?<!\.md)$|previews\/)|^(?:packages\/(?:voice|remotion-composer|face|blender|machines)|studio\/(?!agent\/)[^/]+|integrations\/[^/]+)\/tests?\/|^tools\/test\//;

/** The checkout as it is, built, with a node_modules whose own packages are the copy's and the rest this one's. */
let made = 0;
function copy() {
  const to = join(copies, String(made++));
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "package.json", "compose.config.json", "docs", "packages", "studio", "integrations", "tools", "bin"], { cwd: ROOT, encoding: "utf-8", maxBuffer: 1 << 28 }).split("\0").filter((path) => path && !UNREAD.test(path));
  const built = ["packages", "studio"].flatMap((top) => readdirSync(join(ROOT, top)).map((one) => join(top, one, "dist"))).filter((dir) => dir !== join("studio", "web", "dist") && existsSync(join(ROOT, dir)));
  for (const path of [...files, ...built]) if (existsSync(join(ROOT, path))) cpSync(join(ROOT, path), join(to, path), { recursive: true, verbatimSymlinks: true });
  const linked = (dir) => {
    const [from, into] = [join(ROOT, dir), join(to, dir)];
    if (!existsSync(from) || !existsSync(dirname(into))) return;
    mkdirSync(into);
    for (const entry of readdirSync(from)) {
      if (entry.startsWith("@")) { linked(join(dir, entry)); continue; }
      if (entry === ".cache" || entry === ".vite") continue;
      const real = relative(ROOT, realpathSync(join(from, entry)));
      link(real.split(sep).includes("node_modules") ? join(from, entry) : join(to, real), join(into, entry));
    }
  };
  linked("node_modules");
  for (const top of ["packages", "studio", "integrations"]) for (const one of readdirSync(join(ROOT, top))) linked(join(top, one, "node_modules"));
  return to;
}

/** What `bun install` does for a new integration, and all that is needed of it here: its link. The install itself would ask the network, and write in this checkout's packages. */
function install(dir) {
  for (const one of readdirSync(join(dir, "integrations"))) {
    const at = join(dir, "node_modules", "@integration", one);
    if (!existsSync(at) && existsSync(join(dir, "integrations", one, "package.json"))) link(join(dir, "integrations", one), at);
  }
}

/** A command as a person runs it from the copy's root: what it said, without colours, and whether it failed. */
const run = (dir, command) => new Promise((done) => {
  const env = { ...process.env, CI: "1", NO_COLOR: "1", TMPDIR: scratch, TMP: scratch, TEMP: scratch };
  for (const name of ["NODE_TEST_CONTEXT", "AVG_LIBRARY_ROOT", "AVG_BUILTIN_PIPELINES", "FORCE_COLOR"]) delete env[name];
  const child = start("bash", ["-c", command], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf-8").on("data", (text) => { said += text; });
  const late = setTimeout(end, 120_000, child);
  child.on("close", (code) => { clearTimeout(late); done({ failed: code !== 0, said: stripVTControlCharacters(said) }); });
});

/** Each quoted line is in what was said. */
function quotes({ failed, said }, quoted, of) {
  assert.ok(failed, `${of} fails; it said:\n${said.slice(-2000)}`);
  const flat = said.replace(/\s+/g, " ");
  for (const line of quoted.split("\n").filter((one) => one.trim())) assert.ok(flat.includes(line.trim().replace(/\s+/g, " ")), `${of} says, as the page quotes it:\n  ${line}\nand it said:\n${said.slice(0, 6000)}`);
}

/** Follow a way's steps in a fresh copy, but for one left out, or for a part of one; the copy is gone when `use` is done with it. */
async function follow(way, { but, without } = {}, use) {
  const dir = copy();
  try {
    await steps(dir, way, { but, without });
    await use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

async function steps(dir, way, { but, without }) {
  const catalogue = way.steps.find((step) => step.replaces);
  const context = { replaced: catalogue && JSON.parse(readFileSync(join(dir, catalogue.file), "utf-8")).find((one) => one.size === "0.6B" && one.profile === "custom_voice").repository };
  for (const [i, step] of way.steps.entries()) {
    if (i === but) continue;
    if (step.command === "bun install") {
      install(dir);
      continue;
    }
    if (step.command) {
      const ran = await run(dir, step.command);
      // What a step before left out is what a build, or the list of tools, may be the one to say.
      if (without === undefined && but === undefined) assert.ok(!ran.failed, `${step.command}:\n${ran.said}`);
      continue;
    }
    const path = join(dir, step.file);
    assert.equal(existsSync(path), !step.made, `${step.file} is ${step.made ? "a new file" : "there"}`);
    let text = step.change(step.made ? "" : readFileSync(path, "utf-8"), context);
    if (without !== undefined && step.without) {
      if (step.made) {
        const { [without]: _gone, ...rest } = JSON.parse(text);
        text = JSON.stringify(rest);
      } else {
        // The part is one line of what the step added, which is the last such line of the file.
        const mine = text.lastIndexOf(`\n  ${without}: `);
        assert.ok(mine > 0, `${step.file} has the ${without} the step wrote`);
        text = text.slice(0, mine) + text.slice(text.indexOf("\n", mine + 1));
      }
    }
    if (step.made) mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}

/** The tests that would hold a list of the models by hand: those of the packages the steps write in, and the agent's of what it lists. */
const own = ({ steps }) => [
  ...new Set(steps.flatMap(({ file }) => /^packages\/(?!voice)[^/]+/.exec(file ?? "")?.[0] ?? []).map((dir) => `npm test --workspace ${dir}`)),
  "cd studio/agent && npx vitest run tests/model-profiles.test.ts tests/comfyui-workflows.test.ts",
];

// ── What is held ───────────────────────────────────────────────────────────

describe(PAGE, { concurrency: Math.max(1, Math.min(4, availableParallelism() - 1)) }, () => {
  it("has each way in, with a model tried by it (fixtures/a-model-added.mjs), each with its steps, and what each says when it is left out", () => {
    assert.deepEqual(ways.map(({ title }) => title), all(readFileSync(join(import.meta.dirname, "fixtures", "a-model-added.mjs"), "utf-8"), "\n  \"(.+?)\": \\{\n").map(([title]) => title));
    for (const { title, steps } of ways) for (const step of steps) assert.ok(step.leftOut, `${title}, ${step.title}: what is said when it is left out`);
    assert.equal(mistakes.length, 3);
  });

  it("names the folder the worker reads the example's checkpoint from", () => {
    const { size, profile } = ways.flatMap(({ steps }) => steps).find((step) => step.replaces);
    const { backends } = JSON.parse(readFileSync(join(ROOT, "packages/voice/src/qwen_tts_worker/models/model-profiles.json"), "utf-8"));
    const folder = backends.torch.folder.replace("{size}", size.toLowerCase()).replace("{kind}", profile.replaceAll("_", ""));
    assert.ok(page.includes(`QTW_MODEL_PATH=models/${folder}`), folder);
  });

  it("counts the files and the lines right", () => {
    const table = Object.fromEntries(all(page, "\\| \\[(.+?)\\]\\(#.+?\\) \\| (\\d+) \\| (\\d+) \\|").map(([title, files, lines]) => [title, [Number(files), Number(lines)]]));
    const counted = Object.fromEntries(ways.map(({ title, steps }) => {
      const written = steps.filter((step) => !step.command);
      return [title, [new Set(written.map((step) => step.file)).size, written.reduce((sum, step) => sum + step.lines, 0)]];
    }));
    assert.deepEqual(table, counted);
  });

  for (const way of ways) {
    it(`${way.title}: done as it says, the model is offered, priced, chosen and proven, and every check of the page passes`, async () => {
      await follow(way, {}, async (dir) => {
        cpSync(join(import.meta.dirname, "fixtures", "a-model-added.mjs"), join(dir, "studio", "agent", "tests", "a-model-added.test.ts"));
        const made = await run(dir, `cd studio/agent && WAY_IN='${way.title}' npx vitest run tests/a-model-added.test.ts`);
        assert.ok(!made.failed, made.said);
        for (const command of new Set([...way.steps.flatMap((step) => [step.leftOut?.[0], step.without?.[1]]), "npm run check:pipelines", "npm run check:integrations", "npm run check:boundaries", "npm run docs:check", ...own(way)].filter(Boolean))) {
          const { failed, said } = await run(dir, command);
          assert.ok(!failed, `${command}:\n${said.slice(-4000)}`);
        }
      });
    });
    for (const [i, step] of way.steps.entries()) {
      // Left out in the way it is written in.
      if (step.inherited) continue;
      it(`${way.title}: without ${step.title} the check says so`, async () => {
        const [command, quoted] = step.leftOut;
        await follow(way, { but: i }, async (dir) => quotes(await run(dir, command), quoted, command));
      });
      if (!step.without) continue;
      const [part, command, quoted] = step.without;
      it(`${way.title}: without its ${part} the check says so`, async () => {
        await follow(way, { without: part }, async (dir) => quotes(await run(dir, command), quoted, command));
      });
    }
  }

  for (const [title, file, write, instead, command, quoted] of mistakes) {
    it(`${title} The check says so`, async () => {
      await follow(ways[0], {}, async (dir) => {
        const path = join(dir, file);
        const text = readFileSync(path, "utf-8");
        const changed = file.endsWith(".json") ? JSON.stringify({ ...JSON.parse(text), [instead]: write }) : text.replace(instead, write);
        assert.notEqual(changed, text);
        writeFileSync(path, changed);
        quotes(await run(dir, command), quoted, command);
      });
    });
  }
});
