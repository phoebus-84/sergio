import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { PATH_ENGINE_ONLY, guardPath } from "../src/path-guard.mjs";
import { validateGatewayError } from "../src/gateway-error.mjs";
import { validateAgentSession } from "../src/agent-session.mjs";
import { validateToolRuns } from "../src/tool-runs.mjs";
import { engineRecordAt } from "../src/engine-records.mjs";
import { REPLAYED_HEADER, REQUEST_KEY_HEADER, REQUEST_KEY_ROUTES, UNIT_MAKING_ROUTES, isRequestKey, makesUnit, newRequestKey, takesRequestKey } from "../src/request-key.mjs";

const schema = JSON.parse(readFileSync(new URL("../schemas/v1alpha1/gateway-error.schema.json", import.meta.url), "utf-8"));

test("a key is what the schema says it is", () => {
  for (const key of [
    newRequestKey(), "2f0f3c1e-8a4b-4f0e-9d62-6f1f6f3f2b11", "a".repeat(16), "a".repeat(128), "render:lighthouse.010",
    "", "a".repeat(15), "a".repeat(129), "../../../../etc/passwd", "sixteen letters and", "\"2f0f3c1e-8a4b-4f0e\"", "one-key-of-many, another-key", "chiave-caffè-lunghissima", "a\nb-0123456789abcdef",
  ]) assert.equal(isRequestKey(key), validateGatewayError(key, "RequestKey").length === 0, JSON.stringify(key));
  for (const other of [undefined, null, 1, ["a".repeat(16)]]) assert.equal(isRequestKey(other), false);
  assert.notEqual(newRequestKey(), newRequestKey());
});

test("the schema names the headers as they are sent", () => {
  assert.equal(schema.$defs.RequestKeyRefusal.properties.details.properties.header.const, REQUEST_KEY_HEADER);
  assert.ok(schema.$defs.RequestKey.description.includes(`\`${REPLAYED_HEADER}: true\``));
});

test("a request is told to take a key by its method and its path", () => {
  for (const route of REQUEST_KEY_ROUTES) {
    const [method, path] = route.split(" ");
    const asked = path.replace(/:[a-zA-Z]+/g, "caff%C3%A8%2F1");
    assert.ok(takesRequestKey(method, asked), route);
    assert.equal(makesUnit(method, asked), UNIT_MAKING_ROUTES.includes(route), route);
    assert.ok(takesRequestKey("post", `${asked}?token=x`), route);
    assert.ok(!takesRequestKey("GET", asked), route);
    assert.ok(!takesRequestKey(method, `${asked}/more`), route);
  }
  assert.ok(!takesRequestKey("POST", "/api/films/tide/units/_/_/cut/frame"));
});

test("the routes with codes of their own have the key's", () => {
  for (const error of schema.$defs.RequestKeyErrorCode.enum) {
    const refusal = { error, message: "m", correlationId: "c", details: { header: REQUEST_KEY_HEADER } };
    assert.deepEqual(validateGatewayError(refusal, "RequestKeyRefusal"), []);
    assert.deepEqual(validateAgentSession("AgentSessionError", refusal), []);
    assert.deepEqual(validateToolRuns("ToolRunRefusal", refusal), []);
  }
});

test("where keys are kept is the engine's, at any level", () => {
  assert.equal(engineRecordAt([".requests", "x.json"]), "requests");
  assert.equal(engineRecordAt(["series", "s", ".requests"]), "requests");
  assert.equal(engineRecordAt([".Requests", "x.json"], true), "requests");
  assert.equal(engineRecordAt(["requests", "x.json"]), null);
});

test("a path into where the keys are is refused to every tool, by its text and by where it leads", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "request-keys-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "unit/.requests"), { recursive: true });
  await writeFile(path.join(root, "unit/.requests/a.json"), "{}");
  await writeFile(path.join(root, "unit/requests.json"), "{}");
  await symlink(path.join(root, "unit/.requests/a.json"), path.join(root, "unit/note.json"));
  for (const asked of [".requests", ".requests/a.json", ".Requests/a.json", "note.json"]) {
    assert.equal((await guardPath(path.join(root, "unit"), asked)).code, PATH_ENGINE_ONLY, asked);
  }
  assert.equal((await guardPath(root, "unit/.requests/a.json")).code, PATH_ENGINE_ONLY);
  assert.equal((await guardPath(path.join(root, "unit"), "requests.json")).allowed, true);
});
