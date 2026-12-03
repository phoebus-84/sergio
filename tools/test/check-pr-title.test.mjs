import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkPrTitle } from "../check-pr-title.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

test("accepts conventional titles", () => {
  for (const title of [
    "feat: characters speak",
    "fix(render-worker): pin FFmpeg to a month-end build",
    "feat(agent, web)!: rename the cut tools",
    "perf(render): configurable cached-segment length",
    "chore(release): v0.3.1",
    'revert: "feat: a face"',
    "docs: a README that shows the films",
    "feat: $(rm -rf ~) is just text",
  ]) assert.equal(checkPrTitle(title), null, title);
});

test("rejects other titles", () => {
  for (const title of [
    "Characters speak, with a face drawn on the head",
    "feat:no space",
    "feat : x",
    "Feat: x",
    "feature: x",
    "feat(): x",
    "feat(a(b): x",
    "",
    " feat: x",
    "WIP",
  ]) assert.equal(typeof checkPrTitle(title), "string", JSON.stringify(title));
});

test("the message shows the format and an example", () => {
  const message = checkPrTitle("Characters speak");
  assert.match(message, /type\(scope\): what changed/);
  assert.match(message, /feat, fix, perf, refactor, docs, test, build, ci, chore, revert, style/);
  assert.match(message, /feat\(agent\): characters speak in pva_stage_shot/);
});

test("run as a script, it reads PR_TITLE and exits 1 on a wrong title", () => {
  const script = fileURLToPath(new URL("../check-pr-title.mjs", import.meta.url));
  const bad = spawnSync(process.execPath, [script], { env: { ...process.env, PR_TITLE: "Characters speak" }, encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /type\(scope\): what changed/);
  const good = spawnSync(process.execPath, [script], { env: { ...process.env, PR_TITLE: "feat: characters speak" }, encoding: "utf8" });
  assert.equal(good.status, 0);
  assert.equal(good.stderr, "");
});

test("the workflow runs the base branch's script, never the pull request's", () => {
  const workflow = readFileSync(`${root}.github/workflows/pr-title.yml`, "utf8");
  // pull_request_target checks out the base: a pull request cannot rewrite the check it is held to.
  assert.match(workflow, /^\s*pull_request_target:/m);
  assert.doesNotMatch(workflow, /^\s*pull_request:/m);
  assert.doesNotMatch(workflow, /github\.event\.pull_request\.head|github\.head_ref|refs\/pull\//);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /actions\/checkout@[0-9a-f]{40} # v/);
});

test("the workflow never puts the title in a script", () => {
  const workflow = readFileSync(`${root}.github/workflows/pr-title.yml`, "utf8");
  const lines = workflow.split("\n").filter((l) => l.includes("github.event.pull_request.title"));
  assert.ok(lines.length > 0, "the workflow reads the title");
  for (const line of lines) assert.match(line, /^\s*PR_TITLE: \$\{\{ github\.event\.pull_request\.title \}\}\s*$/);
});
