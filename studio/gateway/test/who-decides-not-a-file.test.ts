// Who decides is told by files: a unit's journal, its pipeline.yaml, the manifests
// it reads. Where one of them is not a regular file it cannot be read: the agent
// has a person asked less by nothing, a person is told, and the gateway answers
// and goes on answering. It runs in a process of its own, ended if it does not.

import { afterAll, beforeAll, expect, it } from "vitest";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type Who = "agent" | "person";
/** Past which an answer is not coming. Nothing here takes a part of it. */
const GUARD_MS = 4_000;
let box: string;
let gateway: { process: ChildProcess; url: string; agent: string; person: string };
const at = (...parts: string[]) => join(box, "library", ...parts);

const start = async () => {
  const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./gateway-alone.worker.ts", import.meta.url)), box], { stdio: ["ignore", "pipe", "inherit"] });
  const said = await new Promise<string>((resolve, reject) => {
    child.stdout!.once("data", (text) => resolve(String(text)));
    child.once("exit", (code) => reject(new Error(`the gateway ended as it began: ${code}`)));
  });
  gateway = { process: child, ...JSON.parse(said) };
};
const ask = async (who: Who, method: string, url: string, body?: object): Promise<{ status: number; body: any }> => {
  try {
    const answer = await fetch(gateway.url + url, {
      method, signal: AbortSignal.timeout(GUARD_MS), headers: { authorization: `Bearer ${gateway[who]}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: answer.status, body: await answer.json().catch(() => null) };
  } catch {
    return { status: 0, body: "no answer" };
  }
};
/** The request answered, and after it that the gateway still answers; one that does not is begun again. */
const answered = async (who: Who, method: string, url: string, body?: object) => {
  const answer = await ask(who, method, url, body);
  const alive = (await ask("person", "GET", "/health")).status === 200;
  if (!alive || answer.status === 0) {
    gateway.process.removeAllListeners("exit").kill("SIGKILL");
    await start();
  }
  return { ...answer, alive };
};

const manifest = (id: string, review: string) => `pipeline:\n  id: ${id}\n  version: "1.0.0"\n  stages:\n    - { id: words, name: Words, type: editorial, outputs: [{ contract: words.md, version: "1.0.0" }], gates: { autopilot: true, review: ${review}, retry_on_failure: 0 }, depends_on: [] }\n`;
const library = () => {
  for (const name of existsSync(at()) ? readdirSync(at()) : []) rmSync(at(name), { recursive: true, force: true });
  for (const [file, text] of Object.entries({
    "pipelines/asks.yaml": manifest("asks", "human"), "pipelines/less.yaml": manifest("less", "none"),
    "lessons/channel.md": "# Lessons\n", "lessons/series/physics/series.md": "# Physics\n", "lessons/series/physics/episodes/one/episode.json": "{}", "lessons/series/physics/episodes/one/pipeline.yaml": "pipeline: asks\n",
    "tide/film.yaml": "title: Tide\n", "tide/scenes/shore/scene.yaml": "title: Shore\n", "tide/scenes/shore/shots/one/shot.yaml": "title: One\n", "tide/scenes/shore/shots/one/pipeline.yaml": "pipeline: asks\n",
  })) {
    mkdirSync(dirname(at(file)), { recursive: true });
    writeFileSync(at(file), text);
  }
};
const KINDS: [string, (file: string) => void][] = [["a pipe", (file) => void execFileSync("mkfifo", [file])], ["a link to a device", (file) => symlinkSync("/dev/zero", file)]];
const UNITS = [
  ["a film's shot", "tide/scenes/shore/shots/one", "/api/channels/tide/series/shore/episodes/one"],
  ["an episode", "lessons/series/physics/episodes/one", "/api/channels/lessons/series/physics/episodes/one"],
] as const;
const CONTROL = "/api/films/tide/units/shore/one/control";
const instead = (make: (file: string) => void, file: string) => {
  rmSync(at(file), { force: true });
  mkdirSync(dirname(at(file)), { recursive: true });
  make(at(file));
};

beforeAll(async () => {
  box = realpathSync(mkdtempSync(join(tmpdir(), "gw-decides-")));
  library();
  await start();
}, 60_000);
afterAll(() => {
  gateway.process.removeAllListeners("exit").kill("SIGKILL");
  rmSync(box, { recursive: true, force: true });
});

const EACH = UNITS.flatMap(([unit, folder, url]) => KINDS.map(([kind, make]) => [unit, kind, folder, url, make] as const));

// What was done in it cannot be told: something may be under way.
it.each(EACH)("%s whose journal is %s is held as one under way, by whichever change the agent asks", async (_unit, _kind, folder, url, make) => {
  for (const [what, method, to, body] of [
    ["a write", "PUT", `${url}/files`, { path: "pipeline.yaml", content: "pipeline: less\n" }],
    ["a file moved there", "POST", `${url}/move`, { from: "ready.yaml", to: "pipeline.yaml" }],
    ["a delete", "DELETE", `${url}/files?path=pipeline.yaml`, undefined],
    ["a manifest written", "PUT", "/api/channels/pipelines/files", { path: "asks.yaml", content: manifest("asks", "none") }],
  ] as const) {
    library();
    if (what === "a file moved there") {
      rmSync(at(folder, "pipeline.yaml"));
      writeFileSync(at(folder, "ready.yaml"), "pipeline: less\n");
    }
    instead(make, `${folder}/journal/events.jsonl`);
    expect([what, await answered("agent", method, to, body)]).toMatchObject([what, { status: 403, alive: true, body: { error: "operator", message: expect.stringMatching(/where work is under way/) } }]);
  }
}, 60_000);

// Beside one whose journal says it was the unit, and that asks a person; the other, which asks nobody, is listed first.
it.each(UNITS.flatMap(([unit, folder, url]) => ([
  ...KINDS, ["a folder", (file) => mkdirSync(file)], ["longer than is read, with no answer", (file) => { writeFileSync(file, '{"type":"file-changed"}\n'); truncateSync(file, 65 * 1024 * 1024); }],
  ["of the same unit", (file) => writeFileSync(file, readFileSync(join(dirname(file), "../../_one/journal/events.jsonl")))],
] as [string, (file: string) => void][]).map(([kind, make]) => [unit, kind, folder, url, make] as const)))("%s is held to each unit set aside beside it, also where the journal of one is %s", async (_unit, kind, folder, url, make) => {
  const beside = dirname(folder);
  const [project, , series, , episode] = folder.split("/");
  library();
  renameSync(at(folder), at(beside, "_one"));
  mkdirSync(at(beside, "_one/journal"));
  writeFileSync(at(beside, "_one/journal/events.jsonl"), `${JSON.stringify({ type: "stage-leased", episodeRef: { channel: project, series, episode }, data: {} })}\n`);
  for (const unit of [`${beside}/_a`, `${project}/drafts/one`]) {
    mkdirSync(at(unit), { recursive: true });
    writeFileSync(at(unit, "pipeline.yaml"), "pipeline: less\n");
  }
  instead(make, `${beside}/_a/journal/events.jsonl`);
  // Brought there, and given its name beside it: in the words that say which unit holds the name.
  const beside2 = `${beside}/two`.slice(project!.length + 1);
  mkdirSync(at(project!, beside2), { recursive: true });
  writeFileSync(at(project!, beside2, "pipeline.yaml"), "pipeline: less\n");
  for (const from of ["drafts/one", beside2]) {
    const refused = await answered("agent", "POST", `${url.split("/series/")[0]}/move`, { from, to: folder.slice(project!.length + 1) });
    expect(refused).toMatchObject({ status: 403, alive: true, body: { error: "operator", message: expect.stringContaining(`would change who decides in ${project}/${series}/one, the name that ${project}/${series}/_one, set aside, had, where work is under way: it runs "asks", and "less" asks nobody to review "words"`) } });
    expect(existsSync(at(folder))).toBe(false);
  }
  // Where only the other is stricter, it is that one that is named.
  writeFileSync(at(beside, "_one/pipeline.yaml"), "pipeline: less\n");
  writeFileSync(at(beside, "_a/pipeline.yaml"), "pipeline: asks\n");
  const { body } = await answered("agent", "POST", `${url.split("/series/")[0]}/move`, { from: "drafts/one", to: folder.slice(project!.length + 1) });
  expect(body.message).toContain(`${project}/${series}/one, the name that ${project}/${series}/_a, set aside, ${kind === "of the same unit" ? "had, where" : "may have had, since its journal cannot be read; "}`);
}, 60_000);

it.each(KINDS)("the control is read by both where the shot's journal is %s, and says that work may be under way", async (_kind, make) => {
  for (const who of ["agent", "person"] as const) {
    library();
    instead(make, "tide/scenes/shore/shots/one/journal/events.jsonl");
    for (const unit of [CONTROL, "/api/films/tide/units/_/_/control"]) {
      const { status, alive, body } = await answered(who, "GET", unit);
      expect([who, status, alive]).toEqual([who, 200, true]);
      if (unit === CONTROL) expect(body.values.pipeline).toMatchObject({ pipeline: "asks", state: "named", underWay: true });
    }
  }
}, 60_000);

it.each(KINDS)("the control is read by both where a pipeline file is %s, and says which", async (_kind, make) => {
  for (const who of ["agent", "person"] as const) {
    library();
    instead(make, "tide/scenes/shore/shots/one/pipeline.yaml");
    expect(await answered(who, "GET", CONTROL)).toMatchObject({ status: 200, alive: true, body: { values: { pipeline: { pipeline: null, state: "unreadable", problem: "tide/scenes/shore/shots/one/pipeline.yaml is there and cannot be read" } } } });
    library();
    instead(make, "tide/pipelines/mine.yaml");
    expect(await answered(who, "GET", CONTROL)).toMatchObject({ status: 200, alive: true, body: { warnings: [expect.stringMatching(/^"tide\/pipelines\/mine\.yaml" is there and cannot be read as a pipeline/)] } });
  }
}, 60_000);

it.each(EACH)("the budget of %s whose settings are %s cannot be told, and the answer says which file and why", async (_unit, _kind, folder, url, make) => {
  for (const who of ["agent", "person"] as const) {
    library();
    instead(make, `${folder}/settings.yaml`);
    // More of them at once than the process has threads to wait with.
    const all = await Promise.all(Array.from({ length: 6 }, () => ask(who, "GET", `${url}/budget`)));
    for (const answer of [...all, await answered(who, "GET", `${url}/budget`)]) {
      expect(answer).toMatchObject({ status: 500, body: { error: "BUDGET_UNREADABLE", message: expect.stringContaining(`${folder}/settings.yaml, the `), details: { file: `${folder}/settings.yaml` } } });
      expect(answer.body.message).toContain("cannot be read: it is no regular file");
    }
    expect((await answered(who, "GET", `${url}/budget`)).alive).toBe(true);
  }
}, 60_000);
