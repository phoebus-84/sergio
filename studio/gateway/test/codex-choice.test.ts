// Which Codex the gateway starts (#271): one older than the version the
// gateway's client was written from is passed over, and with none left the
// gateway says which it found and what it needs. The choice is the one Pi's
// is made by (agent-choice.ts).

import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askVersion } from "../src/rpc/agent-choice.js";
import { chooseCodex, codexCandidates, LEAST_CODEX_VERSION } from "../src/rpc/codex-choice.js";
import { codexSpawnEnv } from "../src/rpc/codex-manager.js";

const at = (name: string) => ({ command: name, prefix: [], name });

describe("which Codex the gateway starts", () => {
  it("needs the version its client was written from", () => {
    expect(LEAST_CODEX_VERSION).toBe("0.179.0");
  });

  it("takes only the Codex the operator names, else the usual folders, then codex on PATH", () => {
    expect(codexCandidates("/opt/codex")).toEqual([{ command: "/opt/codex", prefix: [], name: "/opt/codex", given: true }]);
    expect(codexCandidates().at(-1)).toEqual({ command: "codex", prefix: [], name: "codex on PATH", onPath: true });
  });

  it("passes over a Codex too old for the next one, and with none left says which were found and the least needed", async () => {
    const versions: Record<string, string | null> = { "/old/codex": "0.170.0", "/new/codex": "0.179.0" };
    const choice = await chooseCodex([at("/old/codex"), at("/new/codex")], ({ command }) => versions[command] ?? null);
    expect(choice.chosen).toMatchObject({ command: "/new/codex", version: "0.179.0", usable: true });
    expect(choice.found.map((codex) => [codex.name, codex.usable])).toEqual([["/old/codex", false], ["/new/codex", true]]);

    const none = await chooseCodex([at("/old/codex"), { ...at("codex on PATH"), onPath: true }], ({ command }) => (command === "/old/codex" ? "0.170.0" : null));
    expect(none.chosen).toBeNull();
    expect(none.unavailable).toMatch(/^The Codex found is \/old\/codex \(0\.170\.0\); the gateway needs Codex 0\.179\.0 or later/);
    expect(none.unavailable).toMatch(/AVG_CODEX_COMMAND/);
    expect((await chooseCodex([{ ...at("codex on PATH"), onPath: true }], () => null)).unavailable).toMatch(/^No Codex was found; /);
  });

  it("takes the Codex the operator named though it says no version, and refuses one too old", async () => {
    const [given] = codexCandidates("/opt/wrapper/codex");
    expect((await chooseCodex([given!], () => null)).chosen).toMatchObject({ version: null, usable: true });
    expect((await chooseCodex([given!], () => "0.178.9")).chosen).toBeNull();
  });
});

describe("asking a Codex its version", () => {
  let dir: string;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it("reads `codex-cli x.y.z`, asked in the environment a session gets: the CODEX_HOME it is given, no operator key's location", async () => {
    dir = mkdtempSync(join(tmpdir(), "codex-version-"));
    const file = join(dir, "codex.mjs");
    writeFileSync(file, `process.stdout.write(process.env.CODEX_HOME === "/elsewhere" && !process.env.AVG_OPERATOR_KEY_FILE ? "codex-cli 0.179.0\\n" : "codex-cli 0.1.0\\n");`);
    const env = codexSpawnEnv({ PATH: process.env.PATH, AVG_OPERATOR_KEY_FILE: "/secret/key" }, { libraryRoot: dir, repoRoot: dir, codexHome: "/elsewhere" });
    expect(await askVersion({ command: process.execPath, prefix: [file] }, 5_000, env)).toBe("0.179.0");
  });
});
