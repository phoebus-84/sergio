// A gateway in a process of its own, for a test of what a file of a level does to
// the whole of it. It is ended, and another started, when it does not answer, when
// it holds more memory than it is let, and when the test is done: so a test of
// what would wait for ever, or read without end, ends by itself.

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Who = "agent" | "person";
export interface Request { method: string; url: string; body?: object }
export type Answer = { status: number; body: any } | "no answer";
/** Past which an answer is not coming. Nothing here takes a part of it. */
const GUARD_MS = 10_000;
/** What the process may hold beyond what it held once started, and is ended at. */
const MOST_HELD = 384 * 2 ** 20;

/** What may stand where a file of a level is looked for. */
export const NO_FILE: Record<string, (file: string) => void> = {
  "a pipe": (file) => void execFileSync("mkfifo", [file]),
  "a link to a device": (file) => symlinkSync("/dev/zero", file),
};
/** A plain Windows has no `mkfifo`, and none of its devices is a file's name: these tests are not run there. */
export const hasPipes = process.platform !== "win32";

export class GatewayApart {
  private child!: ChildProcess;
  private said!: { url: string; agent: string; person: string };
  private watch: NodeJS.Timeout | undefined;
  private first = 0;
  private mostHeld = MOST_HELD;
  /** Why the process was ended, when what it held was too much. */
  overHeld = false;
  /** The most it held beyond what it held once started, in bytes; 0 where the system does not say. */
  most = 0;
  /** With a file of this folder loaded before it: a disk that fails as `fails` says, or what says what it read. */
  constructor(private readonly loaded: "disk-that-fails.cjs" | "what-is-read.cjs" | null = null) {}
  readonly box = realpathSync(mkdtempSync(join(tmpdir(), "gw-apart-")));

  at(...parts: string[]): string {
    return join(this.box, "library", ...parts);
  }

  put(file: string, text: string | Buffer | object): void {
    mkdirSync(dirname(this.at(file)), { recursive: true });
    writeFileSync(this.at(file), typeof text === "string" || Buffer.isBuffer(text) ? text : JSON.stringify(text));
  }

  /** Have the disk fail on the file whose path ends with `name`, as disk-that-fails.cjs has it; null: on none. */
  fails(how: { name: string; at: "open" | "first" | "midway"; code: string } | null): void {
    writeFileSync(join(this.box, "fails.json"), JSON.stringify(how));
  }

  /** The bytes a route sends, as they come: `cut`, when they end before all that was said came. */
  async bytes(who: Who | null, url: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Headers; text: string; cut: boolean } | "no answer"> {
    try {
      const answer = await fetch(this.said.url + url, { signal: AbortSignal.timeout(GUARD_MS), headers: { ...(who ? { authorization: `Bearer ${this.said[who]}` } : {}), ...headers } });
      let text = "";
      try {
        for await (const chunk of answer.body ?? []) text += Buffer.from(chunk).toString("latin1");
      } catch (error) {
        if ((error as Error).name === "TimeoutError") return "no answer";
        return { status: answer.status, headers: answer.headers, text, cut: true };
      }
      return { status: answer.status, headers: answer.headers, text, cut: false };
    } catch {
      return "no answer";
    }
  }

  /** What was at `file` gone, `make` what stands there. */
  stand(file: string, make: (file: string) => void): void {
    rmSync(this.at(file), { recursive: true, force: true });
    mkdirSync(dirname(this.at(file)), { recursive: true });
    make(this.at(file));
  }

  /** A file of `bytes` bytes, of which the disk keeps none. */
  long(file: string, bytes: number): void {
    this.stand(file, (at) => {
      writeFileSync(at, "");
      truncateSync(at, bytes);
    });
  }

  /**
   * For a file whose tests all need a journal near the longest one may be: let
   * the process hold `times` what one whole reading of it, at `file`, holds in a quiet
   * process of this same run. The gateway reads a unit's journal by itself
   * after each change of it, several times one after another, and what a reading
   * leaves is given back when the machine has time for it: on a loaded one five
   * have been seen held together. A reading without an end still passes it; one
   * that holds three or four times what it should no longer does where `times`
   * is 8, and no test here would say so.
   */
  holdReadings(file: string, times: number): void {
    const { held } = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./one-reading.mjs", import.meta.url)), this.at(file)], { encoding: "utf-8" })) as { held: number };
    this.mostHeld = times * held * 2 ** 20;
  }

  private held(): number {
    try {
      return Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${this.child.pid}/status`, "utf-8"))?.[1] ?? 0) * 1024;
    } catch {
      return 0;
    }
  }

  async start(): Promise<void> {
    this.child = spawn(process.execPath, [...(this.loaded ? ["--require", fileURLToPath(new URL(`./${this.loaded}`, import.meta.url))] : []), "--import", "tsx", fileURLToPath(new URL("../gateway-alone.worker.ts", import.meta.url)), this.box], { stdio: ["ignore", "pipe", "inherit"] });
    const { child } = this;
    this.said = JSON.parse(await new Promise<string>((resolve, reject) => {
      const late = setTimeout(() => {
        child.removeAllListeners("exit").kill("SIGKILL");
        reject(new Error("the gateway did not begin"));
      }, GUARD_MS);
      child.stdout!.once("data", (text) => { clearTimeout(late); resolve(String(text)); });
      child.once("exit", (code) => { clearTimeout(late); reject(new Error(`the gateway ended as it began: ${code}`)); });
    }));
    this.first = this.held();
    this.most = 0;
    this.overHeld = false;
    this.watch = setInterval(() => {
      this.most = Math.max(this.most, this.held() - this.first);
      if (this.most <= this.mostHeld) return;
      this.overHeld = true;
      this.end();
    }, 20);
  }

  /** Have the gateway load what it runs a tool and lists a model by, which its first request of each waits for: for a file whose tests ask for them, before they do. */
  async loadTools(): Promise<void> {
    for (const url of ["/api/tools", "/api/models?channel=lessons&series=physics&episode=one&role=still-from-prompt"]) {
      const answer = await this.ask("person", { method: "GET", url }, 25_000);
      if (answer === "no answer" || answer.status !== 200) throw new Error(`${url} was not answered as the gateway loaded: ${JSON.stringify(answer).slice(0, 300)}`);
    }
  }

  end(): void {
    clearInterval(this.watch);
    this.child?.removeAllListeners("exit").kill("SIGKILL");
  }

  close(): void {
    this.end();
    rmSync(this.box, { recursive: true, force: true });
  }

  /** `waitMs`: for what is much work by itself, as long as its test lets it take. */
  async ask(who: Who, { method, url, body }: Request, waitMs = GUARD_MS): Promise<Answer> {
    try {
      const answer = await fetch(this.said.url + url, {
        method, signal: AbortSignal.timeout(waitMs), headers: { authorization: `Bearer ${this.said[who]}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const text = await answer.text();
      try {
        return { status: answer.status, body: JSON.parse(text) };
      } catch {
        return { status: answer.status, body: text };
      }
    } catch {
      return "no answer";
    }
  }

  /** The same of bytes. */
  sendBytes(who: Who, url: string, body: Buffer, headers: Record<string, string>): Promise<Answer> {
    return this.send(who, url, body, headers);
  }

  /** Post a body as it is. */
  async send(who: Who, url: string, body: string | Buffer, headers: Record<string, string>): Promise<Answer> {
    const answer = await fetch(this.said.url + url, { method: "POST", signal: AbortSignal.timeout(GUARD_MS), headers: { authorization: `Bearer ${this.said[who]}`, ...headers }, body }).catch(() => null);
    return answer === null ? "no answer" : { status: answer.status, body: await answer.json().catch(() => null) };
  }

  /** Post the beginning of a body, and go. */
  async leave(who: Who, url: string, body: string, headers: Record<string, string>): Promise<void> {
    const { hostname, port } = new URL(this.said.url);
    const socket = connect(Number(port), hostname);
    socket.on("error", () => { /* it is left all the same */ });
    await new Promise<void>((resolve) => socket.write(`POST ${url} HTTP/1.1\r\nhost: ${hostname}:${port}\r\nauthorization: Bearer ${this.said[who]}\r\n${Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join("")}\r\n${body}`, () => resolve()));
    await new Promise((resolve) => setTimeout(resolve, 50));
    socket.destroy();
  }

  /** Upload one file named `name` into `dir`. */
  async upload(who: Who, url: string, dir: string, name: string, text = "x"): Promise<Answer> {
    const form = new FormData();
    form.append("dir", dir);
    form.append("file", new Blob([text]), name);
    const answer = await fetch(this.said.url + url, { method: "POST", signal: AbortSignal.timeout(GUARD_MS), headers: { authorization: `Bearer ${this.said[who]}` }, body: form }).catch(() => null);
    return answer === null ? "no answer" : { status: answer.status, body: await answer.json().catch(() => null) };
  }

  /**
   * What is answered, when it is, and when the gateway answers others after it:
   * its health, and the files of a channel that has nothing of it. Else the test
   * fails with which was not, and a new gateway is there for the next.
   */
  async answered(what: string, asked: Promise<Answer>): Promise<{ status: number; body: any }> {
    const answer = await asked;
    const after = answer === "no answer" ? [] : await Promise.all(["/health", "/api/channels/other/files"].map((url) => this.ask("person", { method: "GET", url })));
    if (answer !== "no answer" && after.every((one) => one !== "no answer" && one.status === 200) && !this.overHeld) return answer;
    const why = this.overHeld ? `was read into memory with no bound: more than ${Math.round(this.mostHeld / 2 ** 20)} MiB were held`
      : answer === "no answer" ? ((await this.stopped()) ? "stopped the gateway: nothing is answered any more" : "was not answered, though others are")
        : "was answered, and nothing after it is";
    this.end();
    await this.start();
    throw new Error(`${what} ${why}`);
  }

  /** Whether the process answers nobody: asked for a part of what an answer is waited for, and only to say why a test failed. */
  private async stopped(): Promise<boolean> {
    return fetch(`${this.said.url}/health`, { signal: AbortSignal.timeout(1_500) }).then(() => false, () => true);
  }

  /** The library emptied, and a small one made in it: a channel with a series of two episodes, and a film with a scene of two shots, each with a journal. */
  library(): void {
    for (const name of existsSync(this.at()) ? readdirSync(this.at()) : []) rmSync(this.at(name), { recursive: true, force: true });
    for (const [file, text] of Object.entries({
      "lessons/channel.md": "# Lessons\n", "lessons/series/physics/series.md": "# Physics\n", "lessons/series/physics/episodes/one/episode.json": "{}", "lessons/series/physics/episodes/two/episode.json": "{}",
      "tide/film.yaml": "title: Tide\n", "tide/scenes/shore/scene.yaml": "title: Shore\n", "tide/scenes/shore/shots/one/shot.yaml": "title: One\n", "tide/scenes/shore/shots/two/shot.yaml": "title: Two\n",
      "other/channel.md": "# Other\n",
    })) this.put(file, text);
    for (const { at } of Object.values(LEVELS)) {
      this.put(`${at}/journal/events.jsonl`, "");
      this.put(`${at}/notes.md`, "a note");
    }
    for (const { at } of Object.values(BESIDE)) this.put(`${at}/journal/events.jsonl`, "");
  }
}

const LESSONS = "/api/channels/lessons", TIDE = "/api/channels/tide";
/** Every level: its folder, the address of its files, and, of a unit, the address of the unit. */
export const LEVELS: Record<string, { at: string; files: string; unit?: string; style?: string; parent?: { url: string; path: string } }> = {
  "a channel": { at: "lessons", files: LESSONS, style: "/api/style/lessons/_" },
  "a series": { at: "lessons/series/physics", files: `${LESSONS}/series/physics`, style: "/api/style/lessons/physics", parent: { url: LESSONS, path: "series/physics" } },
  "an episode": { at: "lessons/series/physics/episodes/one", files: `${LESSONS}/series/physics/episodes/one`, unit: `${LESSONS}/series/physics/episodes/one`, parent: { url: LESSONS, path: "series/physics/episodes/one" } },
  "a film": { at: "tide", files: TIDE, unit: `${TIDE}/series/_/episodes/_`, style: "/api/style/tide/_" },
  "a scene": { at: "tide/scenes/shore", files: `${TIDE}/series/shore`, unit: `${TIDE}/series/shore/episodes/_`, style: "/api/style/tide/shore", parent: { url: TIDE, path: "scenes/shore" } },
  "a shot": { at: "tide/scenes/shore/shots/one", files: `${TIDE}/series/shore/episodes/one`, unit: `${TIDE}/series/shore/episodes/one`, parent: { url: TIDE, path: "scenes/shore/shots/one" } },
};
/** A unit beside an episode, and one beside a shot, with nothing wrong in it. */
export const BESIDE = {
  "an episode": { at: "lessons/series/physics/episodes/two", unit: `${LESSONS}/series/physics/episodes/two` },
  "a shot": { at: "tide/scenes/shore/shots/two", unit: `${TIDE}/series/shore/episodes/two` },
};
