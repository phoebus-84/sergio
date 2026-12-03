/**
 * pva_report_issue: when Sergio itself fails, it drafts a GitHub issue the
 * operator can read, edit and post. The repository is public, so nothing of
 * the operator's machine or library goes in by accident.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createToolHost } from "../mcp/host.js";
import {
  MAX_URL_LENGTH,
  draftIssue,
  issuesUrl,
  redact,
  registerIssueTools,
  type IssueEnvironment,
} from "../src/issue-report.js";

const ENV: IssueEnvironment = {
  home: "/Users/ada",
  libraryRoot: "/Users/ada/films/library",
  version: "0.3.0",
  commit: "abcdef123456",
  harness: "claude-code",
  platform: "darwin arm64",
  node: "v24.1.0",
  issuesUrl: "https://github.com/phoebus-84/sergio/issues",
  secrets: ["0123456789abcdef-fal-key"],
};

describe("redact", () => {
  it("names the library and the home folder instead of their paths", () => {
    expect(redact("cannot read /Users/ada/films/library/tide/series/a/x.json", ENV))
      .toBe("cannot read <library>/tide/series/a/x.json");
    expect(redact("spawn /Users/ada/opt/blender/blender ENOENT", ENV)).toBe("spawn ~/opt/blender/blender ENOENT");
  });

  it("removes keys and tokens, whether known or shaped like one", () => {
    const text = [
      "FAL_KEY=0123456789abcdef-fal-key",
      "openai sk-proj-AbCdEfGhIjKlMnOpQrStUv12",
      "gh ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123",
      "Authorization: Bearer eyJhbGciOi.payload.sig",
      "aws AKIAABCDEFGHIJKLMNOP",
      "api_key: hunter2-hunter2",
    ].join("\n");
    const out = redact(text, ENV);
    for (const secret of ["0123456789abcdef-fal-key", "sk-proj-AbCd", "ghp_AbCd", "eyJhbGciOi", "AKIAABCDEFGHIJKLMNOP", "hunter2"]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain("Bearer ***");
  });

  it("removes keys written in JSON, in URLs, after a flag, or in shapes it was not told about", () => {
    const text = [
      '{"api_key":"json-secret-1","password": "json-secret-2", "token" : "json-secret-3"}',
      "Authorization: Basic YWRhOmh1bnRlcjJodW50ZXIy",
      "fetch https://ada:url-secret-4@example.com/x failed",
      "replicate --api-key flag-secret-5 --model x",
      "hf hf_AbCdEfGhIjKlMnOpQrStUvWx",
      "stripe sk_live_AbCdEfGhIjKlMnOp12",
      "eleven sk_0123456789abcdef0123456789abcdef",
      "google AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz0123456",
      "slack xoxb-1234567890-abcdefghij",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
    ].join("\n");
    const out = redact(text, ENV);
    for (const secret of [
      "json-secret-1", "json-secret-2", "json-secret-3", "YWRhOmh1bnRlcjJodW50ZXIy", "url-secret-4", "flag-secret-5",
      "hf_AbCd", "sk_live_AbCd", "sk_0123456789abcdef", "AIzaSyAbCd", "xoxb-1234567890", "eyJzdWIiOiIxIn0",
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain("https://ada:***@example.com/x");
    expect(out).toContain("--api-key ***");
  });

  it("removes the operator's address, private network addresses and mounted disks", () => {
    const out = redact(
      "mail ada.lovelace@example.org · ssh 192.168.1.20 · wg 10.89.89.1 · tailnet 100.101.102.103 · lan 172.20.0.4 · /Volumes/Archivio 2/films · git@github.com:phoebus-84/sergio",
      ENV,
    );
    for (const personal of ["ada.lovelace@example.org", "192.168.1.20", "10.89.89.1", "100.101.102.103", "172.20.0.4", "Archivio 2"]) {
      expect(out).not.toContain(personal);
    }
    expect(out).toContain("<email>");
    expect(out).toContain("<private-address>");
    expect(out).toContain("/Volumes/<disk>/films");
    // A repository's address is not the operator's.
    expect(out).toContain("git@github.com:phoebus-84/sergio");
  });
});

describe("draftIssue", () => {
  it("says what failed, what was expected and on which engine, with a link that opens it on GitHub", () => {
    const draft = draftIssue(
      {
        title: "pva_render_cut fails on a cut with no audio track",
        happened: "The render stops before the first frame.",
        doing: "Rendering a scene's cut",
        error: "Error: ENOENT /Users/ada/films/library/a/b/c/audio.wav",
        expected: "A silent render",
        tool: "pva_render_cut",
      },
      ENV,
    );
    expect(draft.title).toBe("pva_render_cut fails on a cut with no audio track");
    expect(draft.body).toContain("The render stops before the first frame.");
    expect(draft.body).toContain("<library>/a/b/c/audio.wav");
    expect(draft.body).toContain("`pva_render_cut`");
    expect(draft.body).toContain("Sergio 0.3.0 (abcdef123456)");
    expect(draft.body).toContain("claude-code");
    expect(draft.url.startsWith("https://github.com/phoebus-84/sergio/issues/new?")).toBe(true);
    const url = new URL(draft.url);
    expect(url.searchParams.get("title")).toBe(draft.title);
    expect(url.searchParams.get("body")).toBe(draft.body);
    expect(draft.truncated).toBe(false);
    expect(draft.gh).toContain("gh issue create --repo phoebus-84/sergio");
  });

  it("keeps the link under GitHub's limit and says where the whole report is", () => {
    const draft = draftIssue(
      { title: "long", happened: "x", error: "line of a long stack trace\n".repeat(2000) },
      ENV,
      { file: "<library>/.reports/issue-1.md" },
    );
    expect(draft.url.length).toBeLessThanOrEqual(MAX_URL_LENGTH);
    expect(draft.truncated).toBe(true);
    expect(new URL(draft.url).searchParams.get("body")).toContain("<library>/.reports/issue-1.md");
  });
});

describe("issuesUrl", () => {
  it("reads where issues go from the repository's package.json", () => {
    expect(issuesUrl()).toBe("https://github.com/phoebus-84/sergio/issues");
  });
});

describe("pva_report_issue", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pva-issue-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function call(params: Record<string, unknown>, env: Record<string, string>) {
    const host = createToolHost({
      mode: "mcp",
      cwd: dir,
      modelRegistry: { getApiKeyForProvider: async () => undefined },
      notify: () => {},
      setStatus: () => {},
      message: () => {},
    });
    registerIssueTools(host.api as never);
    const tool = host.tools.get("pva_report_issue")!;
    const saved = { ...process.env };
    Object.assign(process.env, env);
    try {
      return await tool.execute("call-1", params, undefined, undefined, host.ctx);
    } finally {
      process.env = saved;
    }
  }

  it("writes the draft into the library's reports and never posts it", async () => {
    const library = join(dir, "library");
    mkdirSync(library);
    const result = await call(
      { title: "pva_music_render times out", happened: "It waits forever.", error: `at ${library}/x` },
      { AVG_LIBRARY_ROOT: library },
    );
    const text = (result.content as unknown as Array<{ text: string }>)[0]!.text;
    const reports = readdirSync(join(library, ".reports"));
    expect(reports).toHaveLength(1);
    const saved = readFileSync(join(library, ".reports", reports[0]!), "utf-8");
    expect(saved).toContain("# pva_music_render times out");
    expect(saved).toContain("at <library>/x");
    expect(text).toContain("https://github.com/phoebus-84/sergio/issues/new?");
    expect(text).toContain("operator");
  });

  it("still drafts when there is no library to write into", async () => {
    const result = await call({ title: "t", happened: "h" }, { AVG_LIBRARY_ROOT: join(dir, "nowhere") });
    expect(existsSync(join(dir, "nowhere"))).toBe(false);
    expect((result.content as unknown as Array<{ text: string }>)[0]!.text).toContain("issues/new?");
  });
});
