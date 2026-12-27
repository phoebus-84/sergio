import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkMedia, initChannelRepo, readMediaLock, writeMediaLock } from "../../src/channel-repo.js";

/**
 * What the engine keeps in a channel's folder (.gitignore, .gitattributes, the
 * media lock, the cache of hashes) is written new, in the channel, and never
 * through a link; a channel where it cannot be is refused as it was found.
 */

let root: string;
const channel = () => join(root, "library", "sample");
const outside = () => join(root, "outside");
const AUTHOR = { name: "Test", email: "test@example.invalid" };
const put = (path: string, text: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); };
/** Every path under a folder, links not followed, each file with its text. */
const all = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  return entry.isDirectory() ? [`${path}/`, ...all(path)] : entry.isFile() ? [`${path}: ${readFileSync(path, "utf-8")}`] : [path];
}).sort();

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "channel-files-")));
  put(join(channel(), "channel.json"), '{"id":"sample"}\n');
  put(join(channel(), "assets", "sea.png"), "a sea");
  put(join(outside(), "kept.txt"), "a file outside\n");
  mkdirSync(join(root, "home"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const CALLS: Record<string, () => unknown> = {
  "vpr channel init --commit": () => initChannelRepo(channel(), { commit: true, author: AUTHOR }),
  "vpr channel init": () => initChannelRepo(channel()),
  "vpr channel media": () => writeMediaLock(channel()),
};
const LINKS: Record<string, { at: string; to: () => string; calls?: string[] }> = {
  "the lock, a link to a file": { at: "media.lock.jsonl", to: () => join(outside(), "kept.txt") },
  "the lock, a link to nothing": { at: "media.lock.jsonl", to: () => join(outside(), "new") },
  "the cache's folder, a link": { at: ".cache", to: outside },
  "the hashes, a link to nothing": { at: ".cache/media-hashes.json", to: () => join(outside(), "new") },
  ".gitignore, a link to nothing": { at: ".gitignore", to: () => join(outside(), "new"), calls: ["vpr channel init --commit", "vpr channel init"] },
  ".gitattributes, a link to a file": { at: ".gitattributes", to: () => join(outside(), "kept.txt"), calls: ["vpr channel init --commit", "vpr channel init"] },
};

describe("a channel's own files are never links", () => {
  for (const [what, { at, to, calls = Object.keys(CALLS) }] of Object.entries(LINKS)) {
    it.each(calls)(`${what}: %s refuses it, says which, and has written nothing`, (call) => {
      mkdirSync(join(channel(), at, ".."), { recursive: true });
      symlinkSync(to(), join(channel(), at));
      const before = all(root);
      expect(CALLS[call]!).toThrow(new RegExp(`^${at.replace(/\./g, "\\.")} is a link, .*Nothing was written\\. Take the link away`));
      expect(all(root)).toEqual(before);
    });
  }

  it("a link beside them, whatever its name, is left as it is", () => {
    const beside = ["media.lock.jsonl.tmp", ".cache/media-hashes.json.tmp"];
    mkdirSync(join(channel(), ".cache"));
    for (const name of beside) symlinkSync(join(outside(), "kept.txt"), join(channel(), name));
    const before = all(outside());
    for (const call of Object.values(CALLS)) call();
    expect(all(outside())).toEqual(before);
    expect(readMediaLock(channel()).has("assets/sea.png")).toBe(true);
    expect(readdirSync(channel()).sort()).toEqual([".cache", ".git", ".gitattributes", ".gitignore", "assets", "channel.json", ...["media.lock.jsonl", beside[0]!]]);
  });

  it("nor a pipe, which is not waited for", () => {
    for (const at of [".gitattributes", ".gitignore", "media.lock.jsonl"]) {
      execFileSync("mkfifo", [join(channel(), at)]);
      const before = all(root);
      expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(`${at} is no file`);
      expect(all(root)).toEqual(before);
      rmSync(join(channel(), at));
    }
    execFileSync("mkfifo", [join(channel(), "media.lock.jsonl.tmp")]);
    expect(writeMediaLock(channel()).files).toBe(1);
  });

  it("nor in place of a folder on its way, a file", () => {
    put(join(channel(), ".cache"), "a file");
    const before = all(root);
    for (const call of Object.values(CALLS)) expect(call).toThrow(/^\.cache is no folder\. Nothing was written/);
    expect(all(root)).toEqual(before);
  });

  it.each([["a media file", ".png", false], ["a folder", "", true]])("a name that is no text, of %s, is refused in words and nothing is written", (_, end, folder) => {
    writeMediaLock(channel()); // for the check, which asks for one
    const path = Buffer.concat([Buffer.from(join(channel(), "assets", "sea-")), Buffer.from([0xff]), Buffer.from(end)]);
    if (folder) mkdirSync(path); else writeFileSync(path, "x");
    const names = () => [channel(), join(channel(), "assets")].map((dir) => readdirSync(dir, { encoding: "latin1" }).sort());
    const before = names();
    for (const call of [...Object.values(CALLS), () => checkMedia(channel())]) expect(call).toThrow(/^assets holds (a file|a folder) whose name is no text \(UTF-8\).*sea-\uFFFD/);
    expect(CALLS["vpr channel init"]!).toThrow(/Nothing was written/);
    expect(names()).toEqual(before);
  });

  it("a folder whose name is no text is refused beside one that is text and reads the same", () => {
    writeMediaLock(channel());
    for (const name of [Buffer.from("\uFFFD"), Buffer.from([0xff])]) {
      const folder = Buffer.concat([Buffer.from(`${channel()}/`), name]);
      mkdirSync(folder);
      writeFileSync(Buffer.concat([folder, Buffer.from("/one.png")]), "one");
    }
    for (const call of [...Object.values(CALLS), () => checkMedia(channel())]) expect(call).toThrow(/^The channel's folder holds a folder whose name is no text/);
    expect(existsSync(join(channel(), ".git"))).toBe(false);
  });

  it("a lock that is a link is not read either; hashes that are one are made again", () => {
    writeMediaLock(channel());
    put(join(outside(), "hashes"), "{}");
    rmSync(join(channel(), ".cache"), { recursive: true });
    symlinkSync(outside(), join(channel(), ".cache"));
    expect(checkMedia(channel()).ok).toBe(true);
    rmSync(join(channel(), "media.lock.jsonl"));
    symlinkSync(join(outside(), "kept.txt"), join(channel(), "media.lock.jsonl"));
    expect(() => checkMedia(channel())).toThrow(/^media\.lock\.jsonl is a link/);
  });

  it("a link in place of a media file whose hash is kept, as long and as old, is named as a link", () => {
    const sea = join(channel(), "assets", "sea.png");
    const to = "abcde"; // as long as the file: "a sea"
    const when = new Date(1_700_000_000_000);
    utimesSync(sea, when, when);
    writeMediaLock(channel());
    rmSync(sea);
    symlinkSync(to, sea);
    lutimesSync(sea, when, when);
    writeMediaLock(channel());
    expect(readMediaLock(channel()).get("assets/sea.png")).toEqual([{ link: to }]);
  });

  it("on a system where a folder cannot be held open by its path too", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    writeMediaLock(channel());
    expect(checkMedia(channel()).ok).toBe(true);
    expect(existsSync(join(channel(), ".cache", "media-hashes.json"))).toBe(true);
    expect(readdirSync(channel()).sort()).toEqual([".cache", "assets", "channel.json", "media.lock.jsonl"]);
    rmSync(join(channel(), ".cache"), { recursive: true });
    symlinkSync(outside(), join(channel(), ".cache"));
    expect(() => writeMediaLock(channel())).toThrow(/^\.cache is a link/);
  });
});
