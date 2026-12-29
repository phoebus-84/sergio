// GET and PUT /api/person (ADR-0127): who this copy's person is, what they are
// called, and what a gateway that starts with another operator key says of the
// decisions made with the one before. It starts all the same, and makes a key
// where there is none, as it did.

import { afterEach, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import { buildGateReview } from "@studio/contracts/src/gate-review.mjs";
import { PERSON_ROUTES, validatePeople } from "@studio/contracts/src/people.mjs";
import { personKeyOf } from "@studio/contracts/src/person-key.mjs";
import { signReceipt } from "@studio/contracts/src/receipt.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway } from "../src/server.js";
import { NO_AGENT } from "./support/no-agent.js";

const savedRoot = process.env.AVG_LIBRARY_ROOT;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});
const made = (name: string) => { const dir = mkdtempSync(join(tmpdir(), name)); cleanups.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };

function studio() {
  delete process.env.AVG_LIBRARY_ROOT;
  const [root, keys] = [made("gw-person-"), made("gw-person-keys-")];
  const keyFile = join(keys, "operator-key");
  const key = () => readFileSync(keyFile, "utf-8").trim();
  /** The gateway started, asked by `ask`, and stopped by `stop`. */
  const start = async () => {
    const config = loadConfig();
    config.token.file = join(keys, "token");
    config.operatorKey.file = keyFile;
    config.libraryRoots = [root];
    config.logging.level = "fatal";
    const token = resolveToken(config.token);
    const gateway = await createGateway(config, token, undefined, NO_AGENT);
    await gateway.app.ready();
    const stop = () => gateway.app.close();
    cleanups.push(stop);
    const ask = async (who: "agent" | "person" | null, method: "GET" | "PUT", body?: unknown) => {
      const res = await gateway.app.inject({ method, url: "/api/person", ...(who ? { headers: { authorization: `Bearer ${who === "agent" ? token : key()}` } } : {}), ...(body === undefined ? {} : { payload: body as object }) });
      if (res.statusCode === 200) expect(validatePeople(PERSON_ROUTES[`${method} /api/person`], res.json())).toEqual([]);
      return { status: res.statusCode, body: res.json(), text: res.body };
    };
    return { ask, stop };
  };
  const decide = (by: string) => appendJournalEvent(join(root, "harbour/series/boats/episodes/one"), {
    type: "approval-granted", actor: "runtime", episode: { channel: "harbour", series: "boats", episode: "one" },
    data: signReceipt(buildGateReview({ stageId: "script", decision: "approved", origin: "human", actor: "runtime", episode: "harbour/boats/one", binding: { planHash: "a".repeat(64), outputs: [{ path: "a.md", sha256: "a".repeat(64) }] } }), by) as never,
  });
  mkdirSync(join(root, "harbour/series/boats/episodes/one"), { recursive: true });
  return { root, keys, keyFile, key, start, decide };
}

it("says who it is to either credential, and takes a name from a person alone", async () => {
  const s = studio();
  const { ask } = await s.start();
  const nobody = { key: personKeyOf(s.key()), name: null, replaced: null };
  for (const who of ["agent", "person"] as const) expect((await ask(who, "GET")).body).toEqual(nobody);
  expect((await ask(null, "GET")).status).toBe(401);
  expect(await ask("agent", "PUT", { name: "Pi" })).toMatchObject({ status: 403, body: { error: "OPERATOR_REQUIRED" } });
  for (const body of [{}, { name: "" }, { name: "a\nb" }, { name: "Ada", key: "x" }, { name: 1 }, []]) expect(await ask("person", "PUT", body), JSON.stringify(body)).toMatchObject({ status: 400, body: { error: "BAD_REQUEST" } });
  expect((await ask("person", "GET")).body).toEqual(nobody);
  expect((await ask("person", "PUT", { name: "Ada" })).body).toEqual({ ...nobody, name: "Ada" });
  expect((await ask("agent", "GET")).body.name).toBe("Ada");
  expect((await ask("person", "PUT", { name: null })).body.name).toBeNull();
  // Nothing of it is in the library, and nothing answered has the operator key in it.
  expect(readdirSync(s.root)).toEqual(["harbour"]);
  expect((await ask("person", "GET")).text).not.toContain(s.key());
});

it("starts with another key, or with none, and says how many decisions do not count until they do", async () => {
  const s = studio();
  const first = await s.start();
  await s.decide(s.key());
  await first.stop();
  const before = s.key();
  for (const how of ["gone", "another"]) {
    if (how === "gone") rmSync(s.keyFile);
    else writeFileSync(s.keyFile, "another key, typed by hand", { mode: 0o600 });
    const { ask, stop } = await s.start();
    expect(existsSync(s.keyFile)).toBe(true);
    const { body } = await ask("person", "GET");
    expect(body.replaced, how).toEqual({ at: expect.any(String), decisions: 1, more: false });
    if (how === "another") expect(body).toMatchObject({ key: null, why: expect.stringMatching(/43 characters/) });
    await stop();
  }
  writeFileSync(s.keyFile, before, { mode: 0o600 });
  const back = await s.start();
  expect((await back.ask("person", "GET")).body).toMatchObject({ key: personKeyOf(before), replaced: null });
});

it("starts when what is kept beside the key cannot be read or written", async () => {
  const s = studio();
  mkdirSync(`${s.keyFile}.person.json`);
  const { ask } = await s.start();
  expect((await ask("person", "GET")).body).toMatchObject({ key: personKeyOf(s.key()), replaced: null });
});
