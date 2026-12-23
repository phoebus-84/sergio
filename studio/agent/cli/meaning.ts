// ---------------------------------------------------------------------------
// sergio meaning — the model media are found by meaning with (ADR-0087)
// ---------------------------------------------------------------------------
// A person's to install, with the runtime it runs on: the tools never fetch
// them, they say they are missing. The revision and the hashes it got are
// printed as `packages/media-index/model-pins.json` holds them, to be
// committed there once they have been tried.
//
//   sergio meaning [status]                      whether it is installed, which
//   sergio meaning install [--small] [--revision=<commit>] [--again]
//   sergio meaning measure <folder> --queries=<file> [--query=<text>] [--top=5]
//
// `measure` answers whether it finds what a person means and how long it
// takes, on their own pictures: nothing of them is written or sent.
// --json prints the object instead of text. Exit 0 ok, 1 error, 2 usage.
// ---------------------------------------------------------------------------

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  MODEL_NAME, MODEL_REPOSITORY, installModel, installRuntime, installedModel, loadRuntime, measureFinder, modelDir, modelPins, runtimeDir, runtimeInstalled, runtimeWhole, siglipEmbedder,
  type Embedder, type InstallOptions, type InstalledModel, type ModelPins, type RuntimePins,
} from "@av/media-index";

export const USAGE = `Usage:
  sergio meaning [status]                      whether the model is installed, and which it is
  sergio meaning install [--small] [--revision=<commit>] [--again]
                                               download it (about 700 MB; about 400 with --small, less exact)
                                               and what runs it (about 100 MB), check them and put them in
                                               place; what is there and whole is kept, what is
                                               damaged is fetched again, and with --again both are
  sergio meaning measure <folder> --queries=<file> [--query=<text>]... [--top=<n>]
                                               the best pictures of a folder for each description (a line of
                                               the file each; # starts a comment), with the times taken
  --json on any of them prints the JSON object instead of text
`;

export interface MeaningIo {
  out: (text: string) => void;
  err: (text: string) => void;
  dir: string;
  /** Tests: another host, another embedder. */
  fetch?: InstallOptions["fetch"];
  embedder?: () => Embedder;
  pins?: { model: ModelPins; runtime: RuntimePins };
}

/** What to commit in model-pins.json for this model to be the only one installed. */
const pinsOf = (model: InstalledModel): string => JSON.stringify({
  revision: model.revision, files: Object.fromEntries(Object.values(model.files).map(({ path, sha256 }) => [path, { sha256 }])),
}, null, 2);

const megabytes = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`;

export async function meaningCommand(args: string[], given: Partial<MeaningIo> = {}): Promise<number> {
  const io: MeaningIo = { out: (text) => void process.stdout.write(text), err: (text) => void process.stderr.write(text), dir: modelDir(), ...given };
  const runtime = runtimeDir(dirname(io.dir), io.pins?.runtime);
  const usage = (message: string): number => {
    io.err(`sergio meaning: ${message}\n\n${USAGE}`);
    return 2;
  };
  let parsed;
  try {
    parsed = parseArgs({
      args, allowPositionals: true,
      options: {
        json: { type: "boolean" }, small: { type: "boolean" }, again: { type: "boolean" }, revision: { type: "string" },
        queries: { type: "string" }, query: { type: "string", multiple: true }, top: { type: "string" }, help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    return usage((error as Error).message);
  }
  const { values, positionals: [command = "status", ...rest] } = parsed;
  if (command === "help" || values.help) {
    io.out(USAGE);
    return 0;
  }
  try {
    if (command === "status" && rest.length === 0) {
      const model = installedModel(io.dir);
      const runs = runtimeInstalled(runtime);
      if (values.json) io.out(`${JSON.stringify({ installed: model !== null && runs, dir: io.dir, runtime: runs ? runtime : null, model }, null, 2)}\n`);
      else if (model) {
        io.out(`${model.id}, installed ${model.installedAt} in ${io.dir}\n` +
          `${model.repository} at ${model.revision}, licence ${model.licence}, ${megabytes(Object.values(model.files).reduce((sum, file) => sum + file.bytes, 0))}\n` +
          (runs ? "" : `ONNX Runtime, which runs it, is not installed in ${runtime}: sergio meaning install\n`));
      } else io.out(`${MODEL_NAME} is not installed in ${io.dir}: sergio meaning install\n`);
      return 0;
    }
    if (command === "install" && rest.length === 0) {
      const known = installedModel(io.dir);
      const whole = runtimeWhole(runtime);
      if (known && !values.again && whole) {
        if (values.json) io.out(`${JSON.stringify(known, null, 2)}\n`);
        else io.out(`${known.id} is installed already in ${io.dir} (--again replaces it)\n`);
        return 0;
      }
      const stop = new AbortController();
      const onStop = (): void => stop.abort();
      process.once("SIGINT", onStop);
      let told = "";
      const say = (done: number, total: number | null, file: string): void => {
        const line = total ? `  ${Math.floor((done / total) * 10) * 10}% of ${megabytes(total)} (${file})\n` : "";
        if (line && line !== told) io.err(line);
        told = line || told;
      };
      const from = { signal: stop.signal, ...(io.fetch ? { fetch: io.fetch } : {}) };
      try {
        if (!whole || values.again) {
          io.err("Downloading ONNX Runtime from the npm registry…\n");
          await installRuntime(runtime, { ...from, again: true, onProgress: say, ...(io.pins ? { pins: io.pins.runtime } : {}) });
        }
        // Before the hundreds of megabytes: a system it does not run on is said now.
        loadRuntime(runtime);
        if (!known || values.again) io.err(`Downloading ${MODEL_NAME} from ${MODEL_REPOSITORY}…\n`);
        const model = await installModel({
          ...from, dir: io.dir, onProgress: say, ...(io.pins ? { pins: io.pins.model } : {}), ...(values.small ? { size: "small" as const } : {}), ...(values.again ? { again: true } : {}),
          ...(values.revision ? { revision: values.revision } : {}),
        });
        if (values.json) io.out(`${JSON.stringify(model, null, 2)}\n`);
        else io.out(`Installed ${model.id} in ${io.dir}\n${model.repository} at ${model.revision}, licence ${model.licence}\nTry it: sergio meaning measure <folder of pictures> --query="a boat at dusk"\n` +
          ((io.pins?.model ?? modelPins()).revision ? "" : `\nNo revision is pinned yet. For packages/media-index/model-pins.json, once it has been tried:\n${pinsOf(model)}\n`));
        return 0;
      } finally {
        process.off("SIGINT", onStop);
      }
    }
    if (command === "measure") {
      if (rest.length !== 1) return usage("name one folder of pictures");
      const folder = resolve(rest[0]!);
      if (!existsSync(folder) || !statSync(folder).isDirectory()) return usage(`${folder} is not a folder`);
      const top = Number(values.top ?? 5);
      if (!Number.isInteger(top) || top < 1) return usage("--top is a whole number from 1");
      const queries = [
        ...(values.queries ? readFileSync(resolve(values.queries), "utf-8").split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#")) : []),
        ...(values.query ?? []),
      ];
      if (queries.length === 0) return usage("give descriptions to look for: --queries=<file>, or --query=<text>");
      const measured = await measureFinder((io.embedder ?? (() => siglipEmbedder({ dir: io.dir })))(), folder, queries, { top });
      if (values.json) {
        io.out(`${JSON.stringify(measured, null, 2)}\n`);
        return 0;
      }
      io.out([
        `${measured.model}: ${measured.pictures} pictures, ${measured.perPictureMs === null ? "" : `${Math.round(measured.perPictureMs)} ms each, `}the first ${Math.round(measured.firstPictureMs)} ms with the model loaded`,
        ...measured.unreadable.map((file) => `  could not be read: ${file}`),
        ...measured.queries.flatMap(({ text, ms, best }) => ["", `${text}  (${Math.round(ms)} ms)`, ...best.map(({ file, score }, k) => `  ${k + 1}. ${score.toFixed(3)}  ${file}`)]),
        "", "The first description's time holds the loading of the text half.", "",
      ].join("\n"));
      return 0;
    }
    return usage(`no subcommand ${[command, ...rest].join(" ")}`);
  } catch (error) {
    const missing = (error as { code?: string }).code === "model-missing";
    io.err(`sergio meaning: ${(error as Error).message}${missing ? ": sergio meaning install" : ""}\n`);
    return 1;
  }
}
