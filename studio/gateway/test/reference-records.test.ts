// A golden reference's frozen snapshot (`reviews/references/<id>/…`), and the
// render and report it names, are bound by the hashes its signed approval
// carries: one changed reads `invalid`, one gone `missing-file`. The file
// routes changed them like any file (#264: `PUT reviews/references/r1/
// episode-spec.json` answered 200). They are refused now, 403
// `ENGINE_RECORD`, at every level, and the reference still verifies after
// each refused attempt.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildReferenceApproval, verifySeriesReference } from "@studio/contracts/src/series-references.mjs";
import { signReceipt } from "@studio/contracts/src/receipt.mjs";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const KEY = "reference-records-test-key-not-a-real-one";
const REF = { channel: "acme", series: "s1", episode: "ep-01" };
const SERIES = ["acme", "series", "s1"];
const EPISODE = [...SERIES, "episodes", "ep-01"];
const ID = "ep-01-v1";
const SNAPSHOT = `reviews/references/${ID}`;
const RENDER = "output/render-1-abcd1234.mp4";
const REPORT = "output/render-1-abcd1234.report.json";
const require = createRequire(import.meta.url);
const EXAMPLE = dirname(require.resolve("@studio/contracts/fixtures/series-template/example/episode-spec.json"));
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

const LEVELS = {
  channel: { prefix: "/api/channels/acme", toEpisode: "series/s1/episodes/ep-01/" },
  series: { prefix: "/api/channels/acme/series/s1", toEpisode: "episodes/ep-01/" },
  episode: { prefix: "/api/channels/acme/series/s1/episodes/ep-01", toEpisode: "" },
} as const;

/** A proposed reference, approved with the operator's key and promoted, as `vpr reference approve` leaves it. */
function promote(root: string): string {
  const episode = join(root, ...EPISODE);
  const put = (relative: string, content: string | Buffer): string => {
    mkdirSync(dirname(join(episode, relative)), { recursive: true });
    writeFileSync(join(episode, relative), content);
    return `sha256:${sha(content)}`;
  };
  cpSync(join(EXAMPLE, "templates/poetry-short/1.0.0"), join(root, ...SERIES, "templates/poetry-short/1.0.0"), { recursive: true });
  const specText = readFileSync(join(EXAMPLE, "episode-spec.json"), "utf-8");
  const spec = JSON.parse(specText);
  spec.episodeRef = REF;
  const specBytes = `${JSON.stringify(spec, null, 2)}\n`;
  const specHash = put(`${SNAPSHOT}/episode-spec.json`, specBytes);
  const timelineHash = put(`${SNAPSHOT}/edit-timeline.json`, JSON.stringify({ derivedFrom: { spec: { path: "episode-spec.json", hash: specHash } } }));
  const renderHash = put(RENDER, "fake mp4");
  const reportHash = put(REPORT, JSON.stringify({ timeline: { path: "artifacts/edit-timeline.json", hash: timelineHash } }));
  const proposal = {
    apiVersion: "studio.video/v1alpha1", kind: "SeriesReference", id: ID, episodeRef: REF, template: spec.template,
    spec: { path: `${SNAPSHOT}/episode-spec.json`, hash: specHash },
    timeline: { path: `${SNAPSHOT}/edit-timeline.json`, hash: timelineHash },
    render: { path: RENDER, hash: renderHash },
    report: { path: REPORT, hash: reportHash },
    metadata: { proposedAt: "2026-10-06T00:00:00.000Z" },
  };
  put(`${SNAPSHOT}/proposal.json`, `${JSON.stringify(proposal, null, 2)}\n`);
  const descriptor = { ...proposal, approval: signReceipt(buildReferenceApproval({ reference: proposal as never }), KEY) };
  const target = join(root, ...SERIES, "templates", spec.template.id, "references", `${ID}.json`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(descriptor, null, 2)}\n`);
  return spec.template.id;
}

describe("a reference's snapshot, and the render it names, refused to the file routes (#264)", () => {
  let gateway: GatewayInstance;
  let base: string;
  let token: string;
  let root: string;
  let keys: string;
  let templateId: string;
  const savedRoot = process.env.AVG_LIBRARY_ROOT;
  const auth = () => ({ authorization: `Bearer ${token}` });
  const json = () => ({ ...auth(), "content-type": "application/json" });

  const verdict = () => verifySeriesReference({ seriesDir: join(root, ...SERIES), templateId, referenceId: ID, key: KEY });
  async function refused(res: Response): Promise<void> {
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe("ENGINE_RECORD");
    expect(validateLevelFiles("EngineRecordRefusal", body)).toEqual([]);
    // The reference still verifies after each refused attempt.
    expect(verdict().state).toBe("trusted");
  }

  beforeAll(async () => {
    delete process.env.AVG_LIBRARY_ROOT;
    root = mkdtempSync(join(tmpdir(), "gw-reference-records-"));
    keys = mkdtempSync(join(tmpdir(), "gw-reference-records-keys-"));
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "error";
    token = resolveToken(config.token);
    gateway = await createGateway(config, token);
    base = await gateway.start();
  });

  afterAll(async () => {
    await gateway?.stop();
    rmSync(root, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
    if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  });

  beforeEach(async () => {
    await fs.rm(join(root, "acme"), { recursive: true, force: true });
    await fs.mkdir(join(root, ...EPISODE, "journal"), { recursive: true });
    templateId = promote(root);
    expect(verdict().state).toBe("trusted");
  });

  for (const [level, { prefix, toEpisode }] of Object.entries(LEVELS)) {
    describe(`at the ${level} level`, () => {
      const spec = `${toEpisode}${SNAPSHOT}/episode-spec.json`;
      const del = (path: string, recursive = false) =>
        fetch(`${base}${prefix}/files?path=${encodeURIComponent(path)}${recursive ? "&recursive=true" : ""}`, { method: "DELETE", headers: auth() });
      const move = (from: string, to: string) => fetch(`${base}${prefix}/move`, { method: "POST", headers: json(), body: JSON.stringify({ from, to }) });

      it("refuses a write, a make, an upload, a restore and a file/* write of the snapshot", async () => {
        await refused(await fetch(`${base}${prefix}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path: spec, content: "{}" }) }));
        await refused(await fetch(`${base}${prefix}/file/${spec}`, { method: "PUT", headers: json(), body: JSON.stringify({ content: "{}" }) }));
        await refused(await fetch(`${base}${prefix}/files`, { method: "POST", headers: json(), body: JSON.stringify({ path: `${toEpisode}${SNAPSHOT}/extra.json`, content: "{}" }) }));
        await refused(await fetch(`${base}${prefix}/files`, { method: "POST", headers: json(), body: JSON.stringify({ path: `${toEpisode}reviews/references/other`, kind: "directory" }) }));
        const form = new FormData();
        form.append("dir", `${toEpisode}${SNAPSHOT}`);
        form.append("file", new Blob(["{}"]), "edit-timeline.json");
        await refused(await fetch(`${base}${prefix}/upload`, { method: "POST", headers: auth(), body: form }));
        await refused(await fetch(`${base}${prefix}/revisions/restore`, { method: "POST", headers: json(), body: JSON.stringify({ path: spec, id: "x" }) }));
      });

      it("refuses a delete or a move of the snapshot, of its folder, and of the reviews folder", async () => {
        await refused(await del(spec));
        await refused(await del(`${toEpisode}reviews/references`, true));
        await refused(await del(`${toEpisode}reviews`, true));
        await refused(await move(spec, `${toEpisode}spec.json`));
        await refused(await move(`${toEpisode}${SNAPSHOT}`, `${toEpisode}kept`));
      });

      it("refuses a change of the render or the report the reference names", async () => {
        const report = `${toEpisode}${REPORT}`;
        await refused(await fetch(`${base}${prefix}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path: report, content: "{}" }) }));
        const form = new FormData();
        form.append("dir", `${toEpisode}output`);
        form.append("file", new Blob(["other"]), "render-1-abcd1234.mp4");
        await refused(await fetch(`${base}${prefix}/upload`, { method: "POST", headers: auth(), body: form }));
        await refused(await del(`${toEpisode}${RENDER}`));
        await refused(await del(`${toEpisode}output`, true));
        await refused(await move(`${toEpisode}${RENDER}`, `${toEpisode}output/other.mp4`));
      });

      it("leaves the episode's other renders to the routes", async () => {
        await fs.writeFile(join(root, ...EPISODE, "output", "render-2-ffff0000.mp4"), "x");
        expect((await del(`${toEpisode}output/render-2-ffff0000.mp4`)).status).toBe(200);
        expect(verdict().state).toBe("trusted");
      });
    });
  }

  it("refuses a delete or a move of the episode a reference names, its source, and says the way out", async () => {
    const res = await fetch(`${base}${LEVELS.series.prefix}/files?path=episodes/ep-01&recursive=true`, { method: "DELETE", headers: auth() });
    const said = await res.clone().json() as { message: string; details: { record: string } };
    expect(said.details.record).toBe("reference-source");
    expect(said.message).toMatch(/withdraws the reference first \(`vpr reference withdraw`\)/);
    await refused(res);
    await refused(await fetch(`${base}${LEVELS.series.prefix}/move`, { method: "POST", headers: json(), body: JSON.stringify({ from: "episodes/ep-01", to: "episodes/ep-02" }) }));
  });

  it("leaves a withdrawn reference's render to the routes", async () => {
    await fs.writeFile(join(root, ...SERIES, "templates", templateId, "references", `${ID}.withdrawal.json`), "{}\n");
    const res = await fetch(`${base}${LEVELS.episode.prefix}/files?path=${encodeURIComponent(RENDER)}`, { method: "DELETE", headers: auth() });
    expect(res.status).toBe(200);
  });
});
