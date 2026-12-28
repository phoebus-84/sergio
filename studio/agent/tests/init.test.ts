/**
 * `sergio init <folder>`: a studio folder of its own, with Sergio turned on
 * there and nowhere else. Run against a stand-in `claude` that records what
 * it was asked, so no harness configuration on this machine is touched.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = realpathSync(resolve(__dirname, "..", "..", ".."));
const BIN = join(ROOT, "bin", "sergio");

let dir: string;
let fakeBin: string;
let log: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sergio-init-")));
  fakeBin = join(dir, "fake-bin");
  log = join(dir, "claude.log");
  mkdirSync(fakeBin);
  // Records each call as "<cwd> <args>"; answers the marketplace listing from $FAKE_MARKETPLACES.
  writeFileSync(
    join(fakeBin, "claude"),
    `#!/bin/sh
echo "$(pwd) $*" >> "${log}"
if [ "$1 $2 $3" = "plugin marketplace list" ]; then echo "\${FAKE_MARKETPLACES:-[]}"; fi
exit 0
`,
  );
  chmodSync(join(fakeBin, "claude"), 0o755);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function init(args: string[], env: Record<string, string> = {}, path = `${fakeBin}:/usr/bin:/bin`) {
  const result = spawnSync(process.execPath, [BIN, "init", ...args], {
    cwd: dir,
    encoding: "utf-8",
    env: { PATH: path, HOME: dir, ...env },
    timeout: 60_000,
  });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}

/** Whether an Edit(/…) rule covers `path`: the rule's own path, or a folder above it. */
function coversPath(rule: string, path: string): boolean {
  const target = rule.slice("Edit(/".length, -1).replace(/\/\*\*$/, "");
  return path === target || path.startsWith(`${target}/`);
}

function calls(): string[] {
  return existsSync(log) ? readFileSync(log, "utf-8").trim().split("\n") : [];
}

describe("sergio init", () => {
  it("makes the folder a studio and turns the plugin on there, at project scope", () => {
    const studio = join(dir, "my studio");
    const out = init([studio]);
    expect(out.status).toBe(0);
    expect(existsSync(join(studio, "library"))).toBe(true);
    expect(calls()).toContain(`${studio} plugin marketplace add ${ROOT}`);
    expect(calls()).toContain(`${studio} plugin install sergio@sergio --scope project`);
    const settings = JSON.parse(readFileSync(join(studio, ".claude", "settings.json"), "utf-8"));
    expect(settings.permissions.allow).toContain("mcp__plugin_sergio_pva__pva_budget_status");
    expect(settings.permissions.allow).toContain("mcp__plugin_sergio_pva__pva_report_issue");
    expect(settings.permissions.deny).toContain(`Edit(/${ROOT}/**)`);
    // What research records of its pictures and sources is written by the studio's tools, and freed by a person.
    // So are a cut's record and a unit's journal, by the engine.
    for (const record of ["references/*.reference.json", "research/sources/*.json", ".revisions/references/**", "artifacts/cut-record.json", "journal/events.jsonl"]) expect(settings.permissions.deny).toContain(`Edit(/${realpathSync(join(studio, "library"))}/**/${record})`);
    expect(settings.permissions.additionalDirectories).toEqual([ROOT]);
    expect(settings.permissions.deny.some((rule: string) => rule.startsWith("Write("))).toBe(false);
    expect(out.stdout).toContain(`cd '${studio}'`);
  });

  it("keeps what a studio's settings already say, and can run twice", () => {
    const studio = join(dir, "studio");
    mkdirSync(join(studio, ".claude"), { recursive: true });
    writeFileSync(
      join(studio, ".claude", "settings.json"),
      JSON.stringify({ model: "opus", permissions: { allow: ["Bash(ls:*)"] } }),
    );
    expect(init([studio]).status).toBe(0);
    expect(init([studio]).status).toBe(0);
    const settings = JSON.parse(readFileSync(join(studio, ".claude", "settings.json"), "utf-8"));
    expect(settings.model).toBe("opus");
    expect(settings.permissions.allow[0]).toBe("Bash(ls:*)");
    expect(new Set(settings.permissions.allow).size).toBe(settings.permissions.allow.length);
  });

  it("links an existing library instead of making an empty one", () => {
    const library = join(dir, "films");
    mkdirSync(library);
    const studio = join(dir, "studio");
    expect(init([studio, `--library=${library}`]).status).toBe(0);
    expect(lstatSync(join(studio, "library")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(studio, "library"))).toBe(library);
  });

  it("keeps a library that lives inside the checkout writable", () => {
    const library = join(ROOT, ".test-tmp", `library-${process.pid}`);
    mkdirSync(library, { recursive: true });
    try {
      const studio = join(dir, "studio");
      const out = init([studio, `--library=${library}`]);
      expect(out.status).toBe(0);
      expect(out.stdout).toContain("this library lives inside Sergio's code");
      const deny: string[] = JSON.parse(readFileSync(join(studio, ".claude", "settings.json"), "utf-8")).permissions.deny;
      expect(deny).not.toContain(`Edit(/${ROOT}/**)`);
      expect(deny).toContain(`Edit(/${ROOT}/studio/**)`);
      expect(deny).toContain(`Edit(/${ROOT}/package.json)`);
      expect(deny.filter((rule) => coversPath(rule, library))).toEqual([]);
    } finally {
      rmSync(library, { recursive: true, force: true });
    }
  });

  it("denies what git does not track too, when the library lives inside the checkout", () => {
    // node_modules and .env are untracked, and editing them changes Sergio as much as its source does.
    const library = join(ROOT, ".test-tmp", `library-${process.pid}`);
    mkdirSync(library, { recursive: true });
    try {
      const studio = join(dir, "studio");
      expect(init([studio, `--library=${library}`]).status).toBe(0);
      const deny: string[] = JSON.parse(readFileSync(join(studio, ".claude", "settings.json"), "utf-8")).permissions.deny;
      expect(deny).toContain(`Edit(/${ROOT}/node_modules/**)`);
      // .git is a folder in a clone and a file in a worktree: covered either way.
      expect(deny.some((rule) => coversPath(rule, join(ROOT, ".git")))).toBe(true);
      expect(deny.filter((rule) => coversPath(rule, library))).toEqual([]);
    } finally {
      rmSync(library, { recursive: true, force: true });
    }
  });

  it("refuses the home folder, and a folder that holds the checkout", () => {
    // In the home folder, .claude/settings.json is the user's own: the plugin would be on everywhere.
    const home = init([]);
    expect(home.status).toBe(1);
    expect(home.stderr).toContain("home folder");
    expect(existsSync(join(dir, "library"))).toBe(false);
    const above = init([dirname(ROOT)]);
    expect(above.status).toBe(1);
    expect(above.stderr).toContain("holds Sergio's code");
    expect(calls()).toEqual([]);
  });

  it("refuses a --library other than the library the studio already has", () => {
    const studio = join(dir, "studio");
    expect(init([studio]).status).toBe(0);
    const films = join(dir, "films");
    mkdirSync(films);
    const out = init([studio, `--library=${films}`]);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("already has a library");
    const linked = join(dir, "linked");
    expect(init([linked, `--library=${films}`]).status).toBe(0);
    expect(init([linked, `--library=${films}`]).status).toBe(0);
  });

  it("says where Sergio reads its keys from in a studio", () => {
    const out = init([join(dir, "studio")]);
    expect(out.stdout).toContain(`Keys: ${join(dir, "studio", ".env")}`);
  });

  it("warns of a file in the studio that names what is not a key, or that decides what runs there: the file, the name; and does as ever", () => {
    const studio = join(dir, "studio");
    expect(init([studio]).stdout).not.toContain("Warning:");
    writeFileSync(join(studio, ".env"), "FAL_KEY=made-up\n");
    expect(init([studio]).stdout).not.toContain("Warning:");
    writeFileSync(join(studio, ".env"), "FAL_KEY=made-up\nAVG_TTS_WORKER_URL=http://voice.example\n");
    const named = init([studio]);
    expect(named.stdout).toContain(`Warning: ${join(studio, ".env")} names AVG_TTS_WORKER_URL`);
    expect(named.stdout).not.toContain("made-up");
    rmSync(join(studio, ".env"));
    symlinkSync("keys-elsewhere", join(studio, ".env"));
    const linked = init([studio]);
    expect(linked.stdout).toContain(`Warning: ${join(studio, ".env")} is a link, `);
    expect(linked.stdout).not.toContain("keys-elsewhere");
    writeFileSync(join(studio, "bunfig.toml"), "");
    const settings = init([studio]);
    expect(settings.stdout).toContain(`Warning: ${join(studio, "bunfig.toml")} is there`);
    expect([named.status, settings.status]).toEqual([0, 0]);
  });

  it("refuses a studio inside Sergio's own code", () => {
    const out = init([join(ROOT, "studio-here")]);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("inside Sergio's code");
    expect(existsSync(join(ROOT, "studio-here"))).toBe(false);
  });

  it("leaves alone a marketplace named sergio that is another checkout", () => {
    const out = init([join(dir, "studio")], {
      FAKE_MARKETPLACES: JSON.stringify([{ name: "sergio", source: "directory", path: "/elsewhere/sergio" }]),
    });
    expect(out.status).toBe(0);
    expect(out.stdout).toContain("/elsewhere/sergio");
    expect(calls().some((c) => c.includes("plugin install"))).toBe(false);
  });

  it("turns the Pi package on in the folder when Pi is installed, keeping its other packages", () => {
    writeFileSync(join(fakeBin, "pi"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(fakeBin, "pi"), 0o755);
    const studio = join(dir, "studio");
    mkdirSync(join(studio, ".pi"), { recursive: true });
    writeFileSync(join(studio, ".pi", "settings.json"), JSON.stringify({ packages: ["npm:pi-mcp-adapter"] }));
    const out = init([studio]);
    expect(out.status).toBe(0);
    const settings = JSON.parse(readFileSync(join(studio, ".pi", "settings.json"), "utf-8"));
    expect(settings.packages).toEqual(["npm:pi-mcp-adapter", join(ROOT, "studio", "agent")]);
    expect(init([studio]).status).toBe(0);
    expect(JSON.parse(readFileSync(join(studio, ".pi", "settings.json"), "utf-8")).packages).toHaveLength(2);
    expect(out.stdout).toMatch(/&& claude\s+\(or\)\s+pi/);
  });

  it("turns Codex's plugin and the pva server on in the folder, and the plugin off everywhere else", () => {
    const codexHome = join(dir, "codex-home");
    mkdirSync(codexHome);
    writeFileSync(join(codexHome, "config.toml"), 'model = "gpt"\n');
    // Like the real one, `plugin add` turns the plugin on for every folder.
    writeFileSync(
      join(fakeBin, "codex"),
      `#!/bin/sh
echo "$(pwd) $*" >> "${log}"
if [ "$1 $2" = "plugin add" ] && ! grep -q 'sergio@sergio' "$CODEX_HOME/config.toml"; then
  printf '\\n[plugins."sergio@sergio"]\\nenabled = true\\n' >> "$CODEX_HOME/config.toml"
fi
exit 0
`,
    );
    chmodSync(join(fakeBin, "codex"), 0o755);
    const studio = join(dir, "studio");
    mkdirSync(join(studio, ".codex"), { recursive: true });
    writeFileSync(join(studio, ".codex", "config.toml"), 'approval_policy = "on-request"\n');

    for (let run = 0; run < 2; run++) {
      const out = init([studio, "--only=codex"], { CODEX_HOME: codexHome });
      expect(out.status).toBe(0);
      expect(out.stdout).toContain("Codex: plugin sergio@sergio and the pva server on");
    }
    expect(calls()).toContain(`${studio} plugin marketplace add ${ROOT}`);
    expect(calls()).toContain(`${studio} plugin add sergio@sergio`);

    const user = readFileSync(join(codexHome, "config.toml"), "utf-8");
    expect(user).toContain('model = "gpt"');
    expect(user).toMatch(/\[plugins\."sergio@sergio"\]\nenabled = false/);

    const project = readFileSync(join(studio, ".codex", "config.toml"), "utf-8");
    expect(project).toContain('approval_policy = "on-request"');
    expect(project.match(/sergio init: begin/g)).toHaveLength(1);
    expect(project).toContain('plugins."sergio@sergio".enabled = true');
    expect(project).toContain(`mcp_servers.pva.args = [${JSON.stringify(join(ROOT, "bin", "sergio"))}, "mcp"]`);
    expect(project).toContain(`mcp_servers.pva.cwd = ${JSON.stringify(studio)}`);
    // Dotted keys at the top, no table: a key written after the block is still the file's own.
    expect(project.startsWith("# sergio init: begin")).toBe(true);
    expect(project.split("\n").some((line) => /^\s*\[/.test(line))).toBe(false);
  });

  it("moves an older block to the top, and leaves alone a Codex config that already declares the server or the plugin", () => {
    writeFileSync(join(fakeBin, "codex"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(fakeBin, "codex"), 0o755);
    const codexHome = join(dir, "codex-home");
    mkdirSync(codexHome);
    const studio = join(dir, "studio");
    mkdirSync(join(studio, ".codex"), { recursive: true });
    const config = join(studio, ".codex", "config.toml");
    // An older init appended its block, tables included, at the end.
    writeFileSync(config, 'model = "gpt"\n\n# sergio init: begin (old)\n[mcp_servers.pva]\ncommand = "node"\n# sergio init: end\nsandbox = "x"\n');
    expect(init([studio, "--only=codex"], { CODEX_HOME: codexHome }).status).toBe(0);
    const moved = readFileSync(config, "utf-8");
    expect(moved.startsWith("# sergio init: begin")).toBe(true);
    expect(moved.match(/sergio init: begin/g)).toHaveLength(1);
    expect(moved).toContain('model = "gpt"');
    expect(moved).toContain('sandbox = "x"');
    expect(moved.split("\n").some((line) => /^\s*\[/.test(line))).toBe(false);

    for (const table of ["[mcp_servers.pva]", '[plugins."sergio@sergio"]', "[mcp_servers]"]) {
      const before = `${table}\ncommand = "mine"\n`;
      writeFileSync(config, before);
      const out = init([studio, "--only=codex"], { CODEX_HOME: codexHome });
      expect(out.status).toBe(0);
      expect(out.stdout).toMatch(/Codex: skipped, .*already declares/);
      expect(readFileSync(config, "utf-8")).toBe(before);
    }
  });

  it("reads Codex's marketplace list however it prints the folder", () => {
    const other = join(dir, "elsewhere");
    mkdirSync(other);
    const codexHome = join(dir, "codex-home");
    mkdirSync(codexHome);
    const fake = (listing: string) => {
      writeFileSync(
        join(fakeBin, "codex"),
        `#!/bin/sh\necho "$(pwd) $*" >> "${log}"\nif [ "$1 $2 $3" = "plugin marketplace list" ]; then printf '%s\\n' '${listing}'; fi\nexit 0\n`,
      );
      chmodSync(join(fakeBin, "codex"), 0o755);
    };
    for (const listing of [`sergio  ${other}`, `sergio: ${other} (local)`, `- sergio (${other})`, `  * sergio   path=${other}`]) {
      fake(listing);
      const out = init([join(dir, "studio"), "--only=codex"], { CODEX_HOME: codexHome });
      expect(out.stdout, listing).toMatch(/Codex: skipped, .*another checkout/);
    }
    for (const listing of [`sergio  ${ROOT}`, `sergio-other  ${other}`, "sergio  /no/such/folder"]) {
      fake(listing);
      const out = init([join(dir, "studio"), "--only=codex"], { CODEX_HOME: codexHome });
      expect(out.stdout, listing).toContain("Codex: plugin sergio@sergio and the pva server on");
    }
  });

  it("leaves alone a Pi studio that loads Sergio from another checkout", () => {
    // Two Sergio packages in one folder: Pi would load both, or fail on the one that moved.
    writeFileSync(join(fakeBin, "pi"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(fakeBin, "pi"), 0o755);
    const other = join(dir, "elsewhere", "sergio", "studio", "agent");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "package.json"), JSON.stringify({ name: "@studio/agent" }));
    const studio = join(dir, "studio");
    mkdirSync(join(studio, ".pi"), { recursive: true });
    writeFileSync(join(studio, ".pi", "settings.json"), JSON.stringify({ packages: [other] }));
    const out = init([studio]);
    expect(out.status).toBe(0);
    expect(out.stdout).toMatch(/Pi: skipped, .*another checkout/);
    expect(out.stdout).toContain(other);
    expect(JSON.parse(readFileSync(join(studio, ".pi", "settings.json"), "utf-8")).packages).toEqual([other]);
  });

  it("says so when Claude Code is not installed, and still makes the studio", () => {
    const out = init([join(dir, "studio")], {}, "/usr/bin:/bin");
    expect(out.status).toBe(0);
    expect(existsSync(join(dir, "studio", "library"))).toBe(true);
    expect(out.stdout).toMatch(/claude.*not found/i);
  });
});
