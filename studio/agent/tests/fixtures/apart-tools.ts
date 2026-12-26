// Fake tools that say they hold their process (ADR-0093), under names the
// operator's list has: what matters is the process each runs in, and what
// comes back from it. None reaches a provider or a network. `does` says what a
// call does; what a test waits for or looks at is written in `<library>/../said`.

import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { withFileLocks } from "@studio/contracts/src/file-locks.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { runsApart, type Apart } from "../../src/apart.js";
import { readEnv } from "../../src/config.js";
import { modelFor, passedOver, unitOf } from "../../src/model-choice.js";
import { sayingPassedOver } from "../../src/models-asked.js";
import { owe } from "../../src/paid-work.js";
import { runBy, runContext, stepPerCall } from "../../src/run-context.js";
import { paidCall } from "../../src/spend.js";
import { putInUnit } from "../../src/unit-writes.js";

interface Params { channel: string; series: string; episode: string; does: string; text?: string; micros?: number }
type Update = (update: unknown) => void;

const text = (value: string) => [{ type: "text", text: value }];
const parameters = {
  type: "object", required: ["channel", "series", "episode", "does"],
  properties: { channel: { type: "string" }, series: { type: "string" }, episode: { type: "string" }, does: { type: "string" }, text: { type: "string" }, micros: { type: "integer" } },
};
const NODE = process.execPath;
/** A program that stays, and says its number in the file it is given. */
const STAYS = "require('fs').appendFileSync(process.argv[1], process.pid + '\\n'); setTimeout(() => {}, 120000)";

export default function (api: never): void {
  const library = process.env.AVG_LIBRARY_ROOT!;
  // One of them asks a model, as an integration's tool that runs apart may (ADR-0096).
  const pi = sayingPassedOver(stepPerCall(api) as object, {
    roles: () => ({ pva_synthesize_sound: { asks: { "from the prompt": { role: "still-from-prompt" } }, picks: { how: "choice" } } }), passedOver: (params) => passedOver(library, params), estimate: "none",
  }) as { registerTool(tool: unknown): void };
  // A slow machine: the process that finds `late` there starts so many ms late, before it has said anything.
  const late = join(library, "..", "late");
  if (existsSync(late)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(readFileSync(late, "utf8")));
  const said = join(library, "..", "said");
  mkdirSync(said, { recursive: true });
  const say = (file: string, line: string | number | undefined) => appendFileSync(join(said, file), `${line}\n`);
  say("loaded", process.pid);

  const does: Record<string, (params: Params, unit: string, signal: AbortSignal, onUpdate: Update) => Promise<unknown>> = {
    /** Makes two files, saying how it goes. */
    async makes({ text: body = "the sea" }, unit, _signal, onUpdate) {
      onUpdate({ content: text("half"), details: { done: 0.5 } });
      onUpdate({ message: "nearly" });
      await putInUnit(library, unit, [{ path: join(unit, "assets/a.txt"), content: body }, { path: join(unit, "assets/b.txt"), content: `${body}, again` }]);
      const { signal: _s, placed: _p, recovered: _r, lost: _l, ...context } = runContext()!;
      return { content: text("made two"), details: { context, nothing: undefined } };
    },
    async throws() { throw new Error("the wind did not blow"); },
    async refuses() { return { content: text("❌ refused"), details: { code: "no" }, isError: true }; },
    /** Puts a file, then fails: what it put stays. */
    async breaks(_params, unit) {
      await putInUnit(library, unit, [{ path: join(unit, "assets/first.txt"), content: "first" }]);
      throw new Error("it broke after");
    },
    /** What was made for it goes nowhere it can be fetched from. */
    async loses(_params, unit) {
      owe({ dir: unit, what: "clip c1", requestId: "req-1", files: [{ name: "c1.mp4", address: "https://cdn.example/c1.mp4" }] });
      throw new Error("the address did not answer");
    },
    /** What it made has no place in the unit. */
    async misplaces(_params, unit) { await putInUnit(library, unit, [{ path: join(unit, "linked/a.txt"), content: "kept" }]); },
    async pays({ micros = 4_000, ...ref }) {
      await paidCall({ libraryRoot: library, ...ref }, {
        capability: "image.generate", provider: "fake", model: "fake", purpose: "image s1",
        estimate: { estimate: { currency: "USD", micros }, priced: true, profile: "fake@v1" },
      }, async (spend) => {
        spend.sending();
        return { value: null, cost: { currency: "USD", micros } };
      });
      return { content: text("paid") };
    },
    /** Chooses its model, and answers; or goes on to pay, as `text` says. */
    async asks({ text: then, ...ref }, unit, signal, onUpdate) {
      modelFor(library, { role: "still-from-prompt", unit: unitOf(ref) });
      return then === "pays" ? does.pays!({ ...ref }, unit, signal, onUpdate) : { content: text("asked") };
    },
    /** The same money, by the contracts' own door. */
    async reserves(ref) {
      const { reserveSpend } = await import("@studio/contracts/src/budget.mjs");
      await reserveSpend(episodePath(library, ref.channel, ref.series, ref.episode), { episode: ref, actor: "human", capability: "image.generate", provider: "fake", profile: "fake@v1", purpose: "image s1", estimate: { currency: "USD", micros: 1 }, priced: true, envelope: null } as never);
      return { content: text("reserved") };
    },
    /** What it, and a program it starts, find in their environment and in the studio's file of keys. */
    async tells() {
      const names = JSON.parse(spawnSync(NODE, ["-p", "JSON.stringify(Object.keys(process.env))"], { encoding: "utf8" }).stdout) as string[];
      return { content: text("told"), details: { environment: { ...process.env }, names, read: await readEnv() } };
    },
    /** Puts a file, then holds the process with a program that stays, another having gone to a group of its own. */
    async waits(_params, unit) {
      await putInUnit(library, unit, [{ path: join(unit, "assets/first.txt"), content: "first" }]);
      say("pids", process.pid);
      spawn(NODE, ["-e", STAYS, join(said, "pids")], { detached: true, stdio: "ignore" });
      spawnSync(NODE, ["-e", STAYS, join(said, "pids")]);
      throw new Error("the program ended by itself");
    },
    /** Holds a processor, and never the event loop's turn, until it is told; 60 s at most. */
    async burns() {
      say("burning", process.pid);
      for (const end = Date.now() + 60_000; Date.now() < end && !existsSync(join(said, "enough"));) for (let i = 0; i < 1e6; i++) Math.sqrt(i);
      return { content: text("burnt"), details: { pid: process.pid } };
    },
    /** Is putting a file in place, for longer than a stop waits for what does not hear it. */
    async places(_params, unit) {
      await withFileLocks([join(unit, "assets/slow.txt")], async () => {
        say("placing", process.pid);
        // Held for 700 ms at a time, as a loaded machine holds it: it answers, and late.
        for (const end = Date.now() + 4_000; Date.now() < end;) {
          for (const held = Date.now() + 700; Date.now() < held;) Math.sqrt(2);
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      });
      const { signal: _stopped, ...by } = runBy();
      await putInUnit(library, unit, [{ path: join(unit, "assets/slow.txt"), content: "whole" }], { by });
      return { content: text("placed") };
    },
    /**
     * Is putting a file in place until it was asked so many times (`micros`) whether it is: from the stop on, and by
     * no clock of its own. Each ask is in `asked` once it is answered. Then, as `text` says: it has done; it is at a
     * second step, having been asked once between the two; it holds its process; it stays, and puts nothing.
     */
    async placesUntilAsked({ text: then, micros: times = 1 }, unit) {
      let asked = 0;
      let heard = () => {};
      // Heard after the run's own listener, which has answered.
      process.on("message", (message: object) => { if ("placing" in message) { say("asked", (asked += 1)); heard(); } });
      const until = (count: number) => new Promise<void>((resolve) => { heard = () => { if (asked >= count) resolve(); }; heard(); });
      const slow = [join(unit, "assets/slow.txt")];
      await withFileLocks(slow, async () => {
        say("placing", process.pid);
        await until(times);
        if (then === "holds") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
      });
      if (then === "stays") await new Promise(() => {});
      if (then === "twice") {
        await until(asked + 1);
        await withFileLocks(slow, () => until(asked + 2));
      }
      const { signal: _stopped, ...by } = runBy();
      await putInUnit(library, unit, [{ path: slow[0]!, content: "whole" }], { by });
      return { content: text("placed") };
    },
    /** Hears the stop, as a tool that waits for a provider does. */
    async listens(_params, _unit, signal) {
      say("listening", process.pid);
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      throw signal.reason;
    },
    /** Leaves a program at work behind it. */
    async leaves() {
      const left = spawn(NODE, ["-e", STAYS, join(said, "pids")], { stdio: "ignore" });
      return { content: text("left"), details: { pid: left.pid } };
    },
    /** Says so many lines, each a place in the library as this machine has it. */
    async lists({ micros: lines = 1 }, _unit, _signal, onUpdate) {
      const list = (n: number) => `${join(library, "a")}\n`.repeat(n);
      onUpdate({ content: text(list(Math.ceil(lines / 256))), details: { list: list(Math.ceil(lines / 64)) } });
      return { content: text(list(lines)), details: { list: list(lines) } };
    },
    /** Answers what is no answer: parts that are none, and details JSON does not carry. */
    async garbles({ text: how }) {
      if (how === "no list") return { content: "words", details: { n: 1n } };
      return { content: [null, 7, undefined, { text: "no type" }, ...text("the rest")], details: { n: 1n }, ...(how === "fails" ? { isError: true } : {}) };
    },
    async grows() {
      const kept: number[][] = [];
      for (;;) kept.push(Array.from({ length: 50_000 }, (_, i) => i + Math.random()));
    },
    async dies() {
      process.kill(process.pid, "SIGKILL");
      await new Promise(() => {});
    },
    async exits() {
      console.error("a library gave up");
      process.exit(3);
    },
    /** Breaks where nobody waits for it: a callback that throws, a promise nobody holds. */
    async throwsLate() {
      setTimeout(() => { throw new TypeError("the tide table has no rows"); }, 1);
      await new Promise(() => {});
    },
    async rejectsLate() {
      void Promise.reject(new Error("the mast was not stepped"));
      await new Promise(() => {});
    },
    /** Ends as Node ends one it could not tell of: with its own lines after what went wrong. */
    async endsUntold() {
      console.error("/engine/sail.js:3\n    throw new Error(\"the sheet parted\");\n    ^\n\nError: the sheet parted\n    at sail (/engine/sail.js:3:11) {\n  code: 'E_SHEET'\n}\n\nNode.js v22.24.0");
      process.exit(1);
    },
    /** Ends by itself, a program it had started still at work. */
    async leavesAndExits() {
      spawn(NODE, ["-e", STAYS, join(said, "pids")], { stdio: "ignore" });
      while (!existsSync(join(said, "pids"))) await new Promise((resolve) => setTimeout(resolve, 10));
      process.exit(5);
    },
    /** Says and answers far more than anyone keeps. */
    async floods(_params, _unit, _signal, onUpdate) {
      const many = "x".repeat(120 * 1024 * 1024);
      onUpdate({ content: text(many), details: { many } });
      return { content: text(many), details: { many } };
    },
  };

  const register = (name: string, apart: Apart | null) => {
    const tool = {
      name, label: `Fake ${name}`, description: "Does what it is told.", parameters,
      async execute(_id: string, params: Params, signal: AbortSignal, onUpdate: Update) {
        return does[params.does]!(params, episodePath(library, params.channel, params.series, params.episode), signal, onUpdate);
      },
    };
    pi.registerTool(apart ? runsApart(apart, tool as never) : tool);
  };
  register("pva_synthesize_sound", { why: "it computes", memoryMb: 128 });
  register("pva_stitch_video_clips", { why: "it computes too" });
  register("pva_generate_image", { why: "it computes, and pays", keys: ["FAL_KEY"], env: ["FFMPEG_BIN"] });
  register("pva_render_graphics", { why: "it asks for what it is never given", env: ["AVG_GATEWAY_TOKEN"] });
  register("pva_edit_audio", null);
}
