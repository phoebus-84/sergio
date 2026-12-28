/**
 * Under Pi, Sergio gets the brief Claude Code reads from the MCP server, and
 * the rule a studio folder's Claude Code settings enforce: the producer does
 * not edit Sergio's code. Pi asks nothing before a tool runs, so the
 * extension blocks it.
 */

import { describe, expect, it } from "vitest";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PRODUCER_BRIEF } from "../src/producer-brief.js";
import { recordDenials } from "../cli/code-denials.mjs";
import { blockedEdit, registerProducerGuard } from "../src/producer-guard.js";

const ROOT = realpathSync(resolve(__dirname, "..", "..", ".."));
const STUDIO = "/home/ada/sergio-studio";

describe("blockedEdit", () => {
  it("keeps the producer off the files that say whose decisions count, by any host's own tools", () => {
    const library = join(STUDIO, "library");
    expect(recordDenials("/work/library")).toContain("Edit(//work/library/**/.people/**)");
    for (const path of [".people/accepted.json", "harbour/.people/list.json", "harbour/.people/vouched/a.json", "tide/.People/LIST.json"]) {
      for (const toolName of ["edit", "write"]) expect(blockedEdit({ toolName, path: join(library, path), cwd: STUDIO, root: ROOT, library }), path).toMatch(/a person's to change/);
    }
    for (const path of ["harbour/people/list.json", "harbour/.peoples/list.json"]) expect(blockedEdit({ toolName: "write", path: join(library, path), cwd: STUDIO, root: ROOT, library })).toBeNull();
  });

  it("refuses an edit or a write into Sergio's code from a studio folder", () => {
    for (const toolName of ["edit", "write"]) {
      const reason = blockedEdit({ toolName, path: join(ROOT, "studio", "agent", "src", "x.ts"), cwd: STUDIO, root: ROOT });
      expect(reason).toContain("pva_report_issue");
    }
  });

  it("resolves a relative path from where Pi runs", () => {
    expect(blockedEdit({ toolName: "edit", path: "../../x.ts", cwd: join(ROOT, "studio", "agent"), root: ROOT })).toBeNull();
    expect(blockedEdit({ toolName: "write", path: "library/a.md", cwd: STUDIO, root: ROOT })).toBeNull();
  });

  it("lets the producer write into a library that lives inside the checkout", () => {
    const library = join(ROOT, "library");
    expect(blockedEdit({ toolName: "write", path: join(library, "a", "brief.md"), cwd: STUDIO, root: ROOT, library })).toBeNull();
    expect(blockedEdit({ toolName: "write", path: join(ROOT, "README.md"), cwd: STUDIO, root: ROOT, library })).not.toBeNull();
  });

  it("refuses a record of research in the library, there or not, however it is spelled, and nothing beside it", () => {
    const library = join(STUDIO, "library");
    const blocked = (toolName: string, path: string, cwd = STUDIO) => blockedEdit({ toolName, path, cwd, root: ROOT, library });
    for (const path of ["tide/references/ferry.reference.json", "tide/scenes/010-shore/References/ferry.REFERENCE.json", "lessons/research/sources/paper.json", "lessons/.revisions/references/ferry.reference.json/1"]) {
      for (const toolName of ["edit", "write"]) expect(blocked(toolName, `library/${path}`), path).toMatch(/pva_save_reference_picture|pva_add_research_source/);
      expect(blocked("read", `library/${path}`)).toBeNull();
      expect(blocked("write", join("/elsewhere", path))).toBeNull();
    }
    expect(blocked("write", "../references/ferry.reference.json", join(library, "tide/scenes"))).toMatch(/record/);
    for (const path of ["tide/references/ferry.png", "tide/research/notes.md", "tide/references/reference.json.md", "lessons/research/sources/paper/notes.json"]) expect(blocked("write", `library/${path}`), path).toBeNull();
  });

  it("sees through a link to a new file inside the checkout", () => {
    const studio = mkdtempSync(join(tmpdir(), "sergio-guard-"));
    try {
      symlinkSync(join(ROOT, "studio"), join(studio, "code"));
      expect(blockedEdit({ toolName: "write", path: "code/new-file.ts", cwd: studio, root: ROOT })).not.toBeNull();
    } finally {
      rmSync(studio, { recursive: true, force: true });
    }
  });

  it("reads a path the way Pi does: @, ~ and file:// do not get past it", () => {
    for (const path of [`@${join(ROOT, "package.json")}`, `file://${join(ROOT, "package.json")}`, "~/package.json", "@~/package.json"]) {
      expect(blockedEdit({ toolName: "write", path, cwd: STUDIO, root: ROOT, home: ROOT }), path).not.toBeNull();
    }
    expect(blockedEdit({ toolName: "write", path: "~/notes.md", cwd: STUDIO, root: ROOT, home: "/home/ada" })).toBeNull();
  });

  it("keeps guarding a session that runs inside a library kept in the checkout", () => {
    // The gateway starts Pi in an episode's folder, and that folder is in the checkout when the library is.
    const episode = join(ROOT, "library", "tide", "series", "a", "episodes", "e1");
    expect(blockedEdit({ toolName: "edit", path: join(ROOT, "studio", "agent", "src", "x.ts"), cwd: episode, root: ROOT })).not.toBeNull();
    expect(blockedEdit({ toolName: "edit", path: "../../../../../../package.json", cwd: episode, root: ROOT })).not.toBeNull();
    expect(blockedEdit({ toolName: "write", path: "brief.md", cwd: episode, root: ROOT })).toBeNull();
    expect(blockedEdit({ toolName: "write", path: join(ROOT, "library", "tide", "channel.md"), cwd: episode, root: ROOT })).toBeNull();
  });

  it("lets the developer, working in the checkout, edit it", () => {
    expect(blockedEdit({ toolName: "edit", path: join(ROOT, "package.json"), cwd: ROOT, root: ROOT })).toBeNull();
  });

  it("leaves other tools and other folders alone", () => {
    expect(blockedEdit({ toolName: "read", path: join(ROOT, "package.json"), cwd: STUDIO, root: ROOT })).toBeNull();
    expect(blockedEdit({ toolName: "write", path: join(STUDIO, "library", "x.py"), cwd: STUDIO, root: ROOT })).toBeNull();
  });
});

describe("registerProducerGuard", () => {
  function handlers() {
    const on = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    registerProducerGuard({ on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => on.set(name, fn) } as never);
    return on;
  }

  it("adds the producer's brief to the system prompt", () => {
    const result = handlers().get("before_agent_start")!({ systemPrompt: "You are Pi." }, { cwd: STUDIO }) as { systemPrompt: string };
    expect(result.systemPrompt.startsWith("You are Pi.")).toBe(true);
    expect(result.systemPrompt).toContain(PRODUCER_BRIEF);
  });

  it("blocks the call through Pi's tool_call event", () => {
    const result = handlers().get("tool_call")!(
      { toolName: "write", input: { path: join(ROOT, "bin", "sergio") } },
      { cwd: STUDIO },
    ) as { block: boolean; reason: string };
    expect(result.block).toBe(true);
  });
});

describe("a cut's record and a unit's journal", () => {
  it("are blocked to Pi's edit and write as it is given them, at every level, and nothing beside them is", () => {
    const studio = mkdtempSync(join(tmpdir(), "sergio-guard-"));
    const on = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    registerProducerGuard({ on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => on.set(name, fn) } as never);
    const asked = (toolName: string, path: string) => on.get("tool_call")!({ toolName, input: { path } }, { cwd: studio }) as { block: boolean; reason: string } | undefined;
    const env = process.env.AVG_LIBRARY_ROOT;
    delete process.env.AVG_LIBRARY_ROOT;
    try {
      for (const unit of ["lessons/series/physics/episodes/tides", "tide", "tide/scenes/010-shore", "tide/scenes/010-shore/shots/010-sky"]) {
        for (const tool of ["edit", "write"]) {
          for (const file of ["artifacts/cut-record.json", "Artifacts/Cut-Record.json", "artifacts/../artifacts/cut-record.json"]) expect(asked(tool, `library/${unit}/${file}`)?.reason, file).toMatch(/only the engine writes there\. pva_edit_cut/);
          for (const file of ["journal/events.jsonl", "Journal/Events.JSONL"]) expect(asked(tool, `library/${unit}/${file}`)?.reason, file).toMatch(/is a unit's journal: only the engine writes there/);
          for (const file of ["artifacts/cut.json", "artifacts/my-cut-record.json", "artifacts/cut-record.json.md", "cut-record.json", "journal/my-events.jsonl", "journal/notes.md", "events.jsonl"]) expect(asked(tool, `library/${unit}/${file}`), file).toBeUndefined();
        }
        expect(asked("read", `library/${unit}/journal/events.jsonl`)).toBeUndefined();
      }
    } finally {
      if (env !== undefined) process.env.AVG_LIBRARY_ROOT = env;
      rmSync(studio, { recursive: true, force: true });
    }
  });
});

describe("the brief", () => {
  it("says the same thing to every harness", () => {
    expect(PRODUCER_BRIEF).toContain("pva-executive-producer");
    expect(PRODUCER_BRIEF).toContain("pva_report_issue");
    expect(PRODUCER_BRIEF).toContain("pva_request_approval");
    // Skills run some commands "from the repository root"; a studio folder is elsewhere.
    expect(PRODUCER_BRIEF).toContain(`the checkout at ${ROOT}`);
  });
});
