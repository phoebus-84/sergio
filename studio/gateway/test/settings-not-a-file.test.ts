// A settings.yaml that is not a regular file says nothing that can be told: the
// agent's credential changes nothing about it, by any route of files, and is told
// so. A person writes no text there, and may move it or take it away. Whatever is
// asked, the gateway answers, and goes on answering. It runs in a process of its
// own, which is ended if it does not.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type Who = "agent" | "person";
interface Ask { what: string; method: string; url: string; body?: object | string; headers?: Record<string, string>; /** What a person is answered. */ person: number }
/** Past which an answer is not coming. Nothing here takes a part of it. */
const GUARD_MS = 10_000;
const LESSONS = "/api/channels/lessons", TIDE = "/api/channels/tide";
/** Where the settings are: the level's own routes and the path there; the project's, and the folder there. */
const PLACES: Record<string, { at: string; own: string; path?: string; project: string; folder?: string; around?: string }> = {
  "a channel": { at: "lessons", own: LESSONS, project: LESSONS },
  "a series": { at: "lessons/series/physics", own: `${LESSONS}/series/physics`, project: LESSONS, folder: "series/physics" },
  "an episode": { at: "lessons/series/physics/episodes/one", own: `${LESSONS}/series/physics/episodes/one`, project: LESSONS, folder: "series/physics/episodes/one", around: "series/physics" },
  "a film": { at: "tide", own: TIDE, project: TIDE },
  "a scene": { at: "tide/scenes/shore", own: `${TIDE}/series/shore`, project: TIDE, folder: "scenes/shore" },
  "a shot": { at: "tide/scenes/shore/shots/one", own: `${TIDE}/series/shore/episodes/one`, project: TIDE, folder: "scenes/shore/shots/one", around: "scenes/shore" },
  "a folder that is no level": { at: "lessons/notes", own: LESSONS, path: "notes/settings.yaml", project: LESSONS, folder: "notes" },
};
let box: string;
let gateway: { process: ChildProcess; url: string; agent: string; person: string };

const at = (...parts: string[]) => join(box, "library", ...parts);
const put = (file: string, text: string) => { mkdirSync(dirname(at(file)), { recursive: true }); writeFileSync(at(file), text); };
const start = async () => {
  const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./gateway-alone.worker.ts", import.meta.url)), box], { stdio: ["ignore", "pipe", "inherit"] });
  const said = await new Promise<string>((resolve, reject) => {
    child.stdout!.once("data", (text) => resolve(String(text)));
    child.once("exit", (code) => reject(new Error(`the gateway ended as it began: ${code}`)));
  });
  gateway = { process: child, ...JSON.parse(said) };
};
const ask = async (who: Who, { method, url, body, headers }: Pick<Ask, "method" | "url" | "body" | "headers">): Promise<{ status: number; body: any } | "no answer"> => {
  try {
    const answer = await fetch(gateway.url + url, {
      method, signal: AbortSignal.timeout(GUARD_MS), headers: { authorization: `Bearer ${gateway[who]}`, ...(typeof body === "object" ? { "content-type": "application/json" } : {}), ...headers },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    return { status: answer.status, body: await answer.json().catch(() => null) };
  } catch {
    return "no answer";
  }
};

const library = () => {
  for (const name of existsSync(at()) ? readdirSync(at()) : []) rmSync(at(name), { recursive: true, force: true });
  for (const [file, text] of Object.entries({
    "lessons/channel.md": "# Lessons\n", "lessons/notes/a.md": "a note", "lessons/series/physics/series.md": "# Physics\n", "lessons/series/physics/episodes/one/episode.json": "{}",
    "tide/film.yaml": "title: Tide\n", "tide/scenes/shore/scene.yaml": "title: Shore\n", "tide/scenes/shore/shots/one/shot.yaml": "title: One\n", "other/channel.md": "# Other\n",
  })) put(file, text);
};
const KINDS: Record<string, (file: string) => void> = {
  "a pipe": (file) => void execFileSync("mkfifo", [file]),
  "a link to a device": (file) => symlinkSync("/dev/zero", file),
  "larger than any settings": (file) => writeFileSync(file, `# ${"x".repeat(2 ** 21)}\n`),
};

beforeAll(async () => {
  box = realpathSync(mkdtempSync(join(tmpdir(), "gw-settings-")));
  library();
  await start();
}, 60_000);
beforeEach(library);
afterAll(() => {
  gateway.process.removeAllListeners("exit").kill("SIGKILL");
  rmSync(box, { recursive: true, force: true });
});

it.each(Object.entries(KINDS).slice(0, 2))("%s that a person moved or took away is said in the history as that, with nothing kept of it, and is not undone", async (kind, make) => {
  for (const [method, url, body] of [["POST", "/move", { from: "notes/settings.yaml", to: "notes/other" }], ["POST", "/move", { from: "notes", to: "others" }], ["DELETE", "/files?path=notes/settings.yaml", undefined], ["DELETE", "/files?path=notes&recursive=true", undefined]] as const) {
    if (kind.includes("link") && url.endsWith("settings.yaml")) continue; // refused: it leads outside
    library();
    make(at("lessons/notes/settings.yaml"));
    const step = "run_01KCAW2Q0000000000000000G1";
    expect(await ask("person", { method, url: `${LESSONS}${url}`, ...(body ? { body } : {}), headers: { "x-correlation-id": step } }), url).toMatchObject({ status: 200 });
    const said = readFileSync(at("lessons/journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)).filter(({ type }) => type === "file-changed");
    expect(said.map(({ correlationId, data }) => [correlationId, data.previous]), url).toEqual([[step, null]]);
    const undone = await ask("person", { method: "POST", url: `${LESSONS}/generations/undo`, body: { step } });
    expect(undone, url).toMatchObject({ status: 409, body: { error: "NOT_UNDOABLE" } });
    expect(await ask("person", { method: "GET", url: "/health" })).toMatchObject({ status: 200 });
  }
}, 60_000);

describe.each(Object.entries(PLACES))("the settings.yaml of %s", (_where, { at: folder, own, path = "settings.yaml", project, folder: named, around }) => {
  const dir = dirname(path) === "." ? "" : dirname(path);
  const part = (name: string, more = "") => ["--b", `Content-Disposition: form-data; name="${name}"${more}`, ""].join("\r\n");
  const asks = (isFile: boolean, isLink: boolean): Ask[] => {
    /** What a person is answered for a text there: that no file is, that something is, or that it leads outside. */
    const text = isFile ? 200 : isLink ? 403 : 400;
    const all: Ask[] = [
      { what: "a write", method: "PUT", url: `${own}/files`, body: { path, content: "a: 1\n" }, person: text },
      { what: "a write by its address", method: "PUT", url: `${own}/file/${path}`, body: { content: "a: 1\n" }, person: text },
      { what: "a file made", method: "POST", url: `${own}/files`, body: { path, content: "a: 1\n" }, person: isLink ? 403 : 409 },
      { what: "an upload", method: "POST", url: `${own}/upload`, headers: { "content-type": "multipart/form-data; boundary=b" }, person: isFile ? 201 : text,
        body: [part("dir"), dir, `${part("file", '; filename="settings.yaml"\r\nContent-Type: text/plain')}`, "a: 1", "--b--", ""].join("\r\n") },
      { what: "a move of it", method: "POST", url: `${own}/move`, body: { from: path, to: path.replace("settings", "aside") }, person: 200 },
      { what: "a delete of it", method: "DELETE", url: `${own}/files?path=${path}`, person: isLink ? 403 : 200 },
    ];
    for (const each of named ? [named, ...(around ? [around] : [])] : []) {
      all.push({ what: `a move of ${each}`, method: "POST", url: `${project}/move`, body: { from: each, to: `${each}-other` }, person: 200 });
      all.push({ what: `a delete of ${each}`, method: "DELETE", url: `${project}/files?path=${each}&recursive=true`, person: 200 });
    }
    return all;
  };

  it.each(Object.entries(KINDS))("%s: refused to the agent in words, whatever it asks, and answered to a person", async (kind, make) => {
    const file = at(folder, "settings.yaml");
    const isFile = kind.startsWith("larger"), isLink = kind.includes("link");
    for (const { what, person, ...request } of asks(isFile, isLink)) {
      for (const who of ["agent", "person"] as const) {
        library();
        make(file);
        const was = lstatSync(file).ino;
        const answer = await ask(who, request);
        const alive = await Promise.all([ask("person", { method: "GET", url: "/health" }), ask("person", { method: "GET", url: "/api/channels/other/files" })]);
        if (answer === "no answer" || alive.includes("no answer")) {
          gateway.process.removeAllListeners("exit").kill("SIGKILL");
          await start();
          expect.fail(`${what}, by the ${who}: ${answer === "no answer" ? "it" : "what came after"} was not answered`);
        }
        expect(alive.map((each) => (each as { status: number }).status), `${what}, by the ${who}`).toEqual([200, 200]);
        const said = `${what}, by the ${who}: ${JSON.stringify(answer.body)}`;
        if (who === "person") {
          expect(answer.status, said).toBe(person);
          if (person === 200 && /^a (move|delete)/.test(what)) expect(lstatSync(file, { throwIfNoEntry: false })?.ino, said).toBeUndefined();
        } else {
          // A link that leads outside is refused as that where it is what is asked for.
          expect([answer.status, ["operator", ...(isLink ? ["FORBIDDEN"] : [])].includes(answer.body.error)], said).toEqual([403, true]);
          if (answer.body.error === "operator") expect(answer.body.message, said).toMatch(/settings\.yaml .*is no regular file, or is larger than any settings.*Nothing was changed$/);
          expect(lstatSync(file).ino, said).toBe(was);
        }
      }
    }
  }, 120_000);
});
