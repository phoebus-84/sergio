// A cast.yaml that is there and cannot be read is never taken for one that is
// not: a scene whose cast is out of reach has not left its roles to the film
// (issue 429). What would hold whoever opens it is refused, not waited on.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RECORD_LONGEST, castRole, castSeen, castsAsked, checkAsks, createCharacter, readCast, rolesSeen, serializeYaml, uncastRole } from "../src/index.js";

const FILM = { film: "tide" }, SCENE = { channel: "tide", series: "010-shore" };
let box: string;
let root: string;
const at = { scene: () => join(root, "tide/scenes/010-shore/cast.yaml"), film: () => join(root, "tide/cast.yaml") };

beforeEach(async () => {
  box = mkdtempSync(join(tmpdir(), "cast-unread-"));
  root = join(box, "library");
  mkdirSync(join(root, "tide/scenes/010-shore"), { recursive: true });
  writeFileSync(join(root, "tide/film.yaml"), "title: Tide\n");
  for (const id of ["fox", "owl"]) createCharacter(root, ["tide"], { id, name: id.toUpperCase() });
  await castRole(root, FILM, { role: "host", character: "fox" });
  await castRole(root, FILM, { role: "guide", character: "fox" });
  await castRole(root, SCENE, { role: "host", character: "owl" });
});
afterEach(() => rmSync(box, { recursive: true, force: true }));

const who = () => castSeen(root, SCENE).roles.map(({ role, castIn }) => [role.role, role.character, "film" in castIn ? "film" : "scene"]);

/** What a cast.yaml can be when it is there and is not one that is read. */
const UNREAD: [what: string, says: RegExp, change: (file: string) => void][] = [
  ["a link whose target is away", /cast\.yaml is a link that leads to nothing/, (file) => { renameSync(file, join(box, "kept.yaml")); symlinkSync(join(box, "away/cast.yaml"), file); }],
  ["a link that leads round to itself", /cast\.yaml is a link that leads round to itself/, (file) => { rmSync(file); symlinkSync("cast.yaml", file); }],
  ["a pipe", /cast\.yaml is not a regular file/, (file) => { rmSync(file); execFileSync("mkfifo", [file]); }],
  ["a folder", /cast\.yaml is not a regular file/, (file) => { rmSync(file); mkdirSync(file); }],
  ["longer than a record is read", /cast\.yaml is longer than the \d+ bytes a record is read to/, (file) => writeFileSync(file, "#".repeat(RECORD_LONGEST + 1))],
];

describe.each(UNREAD)("%s", (_what, says, change) => {
  it("as the scene's cast.yaml, is a cast that cannot be read, and the film's roles are not taken for it", async () => {
    change(at.scene());
    expect(readCast(root, SCENE)).toMatchObject({ cast: null, exists: true, problems: [{ message: expect.stringMatching(says) }] });
    expect(() => castSeen(root, SCENE)).toThrow(says);
    expect(() => castSeen(root, SCENE)).toThrow(/the cast of tide\/010-shore cannot be read/);
    // Nor is it written over.
    await expect(castRole(root, SCENE, { role: "host", character: "owl" })).rejects.toThrow(says);
  });

  it("as the film's, is said, and the scene keeps its own", () => {
    change(at.film());
    expect(who()).toEqual([["host", "owl", "scene"]]);
    expect(castSeen(root, SCENE).unread?.message).toMatch(says);
    expect(castSeen(root, SCENE).unread?.message).not.toContain(box);
    expect(checkAsks(root, SCENE, [{ role: "host" }])).toEqual([]);
    expect(() => checkAsks(root, SCENE, [{ role: "guide" }])).toThrow(/the cast of tide cannot be read/);
  });
});

it("a scene's folder that may not be searched is a cast that cannot be read", () => {
  // Root may search any folder: the test is then somebody else while it asks.
  const uid = process.getuid!();
  chmodSync(box, 0o755);
  chmodSync(join(root, "tide/scenes/010-shore"), 0o000);
  try {
    if (uid === 0) process.seteuid!(65534);
    expect(() => castSeen(root, SCENE)).toThrow(/the cast of tide\/010-shore cannot be read: \$ cast\.yaml could not be read \(EACCES\)/);
  } finally {
    if (uid === 0) process.seteuid!(0);
    chmodSync(join(root, "tide/scenes/010-shore"), 0o755);
  }
});

it("a link that leads to a cast is followed, and one that is not there is no cast", () => {
  renameSync(at.scene(), join(box, "kept.yaml"));
  expect(who()).toEqual([["host", "fox", "film"], ["guide", "fox", "film"]]);
  symlinkSync(join(box, "kept.yaml"), at.scene());
  expect(who()).toEqual([["host", "owl", "scene"], ["guide", "fox", "film"]]);
});

it("stops at a cast that cannot be read: nothing above it is asked", () => {
  const asked: unknown[] = [];
  expect(rolesSeen(castsAsked(root, SCENE), (production) => { asked.push(production); return production === FILM ? [] : null; })).toEqual([]);
  expect(asked).toEqual([SCENE]);
});

describe("a cast that would be longer than one is read", () => {
  const names = () => readCast(root, FILM).cast!.roles.map(({ role }) => role);
  const length = () => readFileSync(at.film()).length;
  const REFUSED = /the cast was not written: it would be \d+ bytes, over the 262144 a cast is read to\. Shorten the notes of its roles, or take out those that are not used/;
  /** A film's cast as the engine writes it, of many roles, this many bytes short of the longest that is read. */
  const fill = (short: number) => {
    const roles = Array.from({ length: 420 }, (_, n) => ({ role: `r${n}`, character: "fox", note: "x".repeat(600) }));
    const text = () => serializeYaml({ apiVersion: "studio.video/v1alpha1", kind: "Cast", roles });
    for (let over = text().length - (RECORD_LONGEST - short); over > 0;) {
      const cut = Math.min(over, 599);
      const role = roles.find(({ note }) => note.length === 600)!;
      role.note = role.note.slice(cut);
      over -= cut;
    }
    writeFileSync(at.film(), text());
    expect(length()).toBe(RECORD_LONGEST - short);
  };

  it("is not written by casting one role more, and stays as it was: read, and changed by what shortens it", async () => {
    fill(700);
    const before = readFileSync(at.film());
    // Counted in bytes, as it is read, and not in characters.
    await expect(castRole(root, FILM, { role: "more", character: "fox", note: "é".repeat(400) })).rejects.toThrow(REFUSED);
    expect(readFileSync(at.film()).equals(before)).toBe(true);
    expect(names()).toHaveLength(420);
    await uncastRole(root, FILM, "r419");
    await castRole(root, FILM, { role: "more", character: "fox", note: "é".repeat(400) });
    expect(names().slice(-2)).toEqual(["r418", "more"]);
  });

  it("is written up to the last byte that is read", async () => {
    const before = length();
    await castRole(root, FILM, { role: "more", character: "fox", note: "x" });
    const one = length() - before;
    fill(one);
    await expect(castRole(root, FILM, { role: "more", character: "fox", note: "xx" })).rejects.toThrow(REFUSED);
    await castRole(root, FILM, { role: "more", character: "fox", note: "x" });
    expect([length(), names().at(-1)]).toEqual([RECORD_LONGEST, "more"]);
  });

  it("is not written by taking a role out either, where writing it anew makes it longer", async () => {
    // By hand, on one line each: the engine writes a line for every key.
    const role = (n: number) => `{role: r${n}, character: fox, name: n, voice: v, note: a}`;
    writeFileSync(at.film(), `{apiVersion: studio.video/v1alpha1, kind: Cast, roles: [${Array.from({ length: 4_400 }, (_, n) => role(n)).join(",")}]}`);
    const before = readFileSync(at.film());
    expect(before.length).toBeLessThan(RECORD_LONGEST);
    await expect(uncastRole(root, FILM, "r0")).rejects.toThrow(REFUSED);
    expect(readFileSync(at.film()).equals(before)).toBe(true);
  });
});
