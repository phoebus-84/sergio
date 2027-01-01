// What the gateway reads of each unit by itself as it begins: a unit whose journal is
// no regular file is gone past, and each after it is read. An episode as a film's shot.

import { afterEach, beforeEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";
import { EventPublisher } from "../src/events/publisher.js";

/** Past which it is not coming. Nothing here takes a part of it. */
const GUARD_MS = 10_000;
let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "gw-primed-"))); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};

it.skipIf(process.platform === "win32").each([
  ["an episode", { channel: "lessons", series: "physics" }, "lessons/series/physics/episodes", "lessons/channel.md", "narrated-illustrated-video"],
  ["a shot", { channel: "tide", series: "shore" }, "tide/scenes/shore/shots", "tide/film.yaml", "film-shot"],
])("the journal of %s that is a pipe is gone past as the gateway begins, and the unit after it is read", async (_what, above, folder, manifest, pipeline) => {
  put(manifest, "title: One\n");
  for (const unit of ["one", "two"]) put(`${folder}/${unit}/journal/notes.md`, "");
  put(`${folder}/two/journal/events.jsonl`, "");
  const pipe = join(root, folder, "one/journal/events.jsonl");
  execFileSync("mkfifo", [pipe]);
  const read: string[] = [];
  const bus = new EventBus();
  bus.subscribe({ send: (_event: GatewayEvent) => undefined, close: () => undefined, isAlive: () => true });
  const publisher = new EventPublisher({ bus, libraryRoot: root, operatorKey: null });
  let late: NodeJS.Timeout | undefined;
  try {
    const all = publisher.prime(["one", "two"].map((episode) => ({ ...above, episode })), async ({ episode }) => { read.push(episode); return pipeline; }).then(() => "read");
    const end = await Promise.race([all, new Promise<string>((resolve) => { late = setTimeout(() => resolve("still waiting"), GUARD_MS); })]);
    expect([end, read]).toEqual(["read", ["one", "two"]]);
  } finally {
    clearTimeout(late);
    // Whoever still waits at its other end is let go.
    closeSync(openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK));
  }
});
