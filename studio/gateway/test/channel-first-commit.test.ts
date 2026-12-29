// A channel made here, taken as a repository by the runtime: its first commit
// has every file its making wrote, and of the engine's own none that stays on
// one machine (ADR-0130).

import { afterEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { REQUESTS_DIR } from "@studio/contracts/src/engine-records.mjs";
import { localPlaceOf } from "@studio/contracts/src/travels.mjs";
import { initChannelRepo } from "../../runtime/src/channel-repo.js";
import { createChannel, createSeries } from "../src/workspace/create-units.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("a channel and its series made by the gateway go whole into the first commit, and the keys of their making do not", async () => {
  const root = mkdtempSync(join(tmpdir(), "first-commit-"));
  roots.push(root);
  const channel = join(root, "lessons");
  const made = [
    ...(await createChannel(root, { slug: "lessons", title: "Lessons" })).createdFiles,
    ...(await createSeries(root, "lessons", { slug: "tides", title: "Tides" })).createdFiles,
  ].map((file) => relative("lessons", file).split(sep).join("/")).sort();
  expect(made).toContain("channel.json");
  expect(made.filter((file) => localPlaceOf(file) !== null)).toEqual([]);
  mkdirSync(join(channel, REQUESTS_DIR));
  writeFileSync(join(channel, REQUESTS_DIR, "a.json"), "{}\n");

  const { uncommitted } = initChannelRepo(channel, { commit: true, author: { name: "Test", email: "test@example.invalid" } });
  expect(uncommitted).toEqual([]);
  const held = execFileSync("git", ["-C", channel, "ls-tree", "-r", "--name-only", "HEAD"], { encoding: "utf-8" }).trim().split("\n");
  expect(held.sort()).toEqual([...made, ".gitattributes", ".gitignore", "media.lock.jsonl"].sort());
});
