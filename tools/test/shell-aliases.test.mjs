// The doctor's word on the operator's aliases (#179), over a shell whose home
// and start files are this test's own: the machine's are never read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { aliasedAway, aliasesWritten, aliasWarnings, programOf } from "../shell-aliases.mjs";

const SHELLS = [["/bin/bash", ".bashrc"], ["/bin/zsh", ".zshrc"], ["/usr/bin/zsh", ".zshrc"]].filter(([shell]) => existsSync(shell));

/** A home with those start files, and the environment of a shell started in it. */
function home(t, startFile, text) {
  const dir = mkdtempSync(join(tmpdir(), "doctor-shell-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, startFile), text);
  return { dir, env: { PATH: process.env.PATH, HOME: dir, ZDOTDIR: dir, TERM: "dumb" } };
}

test("an alias's program is its first word that is one", () => {
  assert.equal(programOf("eza --group-directories-first"), "eza");
  assert.equal(programOf("LS_COLORS=x command /usr/bin/ls -l"), "ls");
  assert.equal(programOf("\\ls -A"), "ls");
  assert.equal(programOf("'/opt/bin/eza' -l"), "eza");
});

for (const [shell, startFile] of SHELLS) {
  test(`${shell}: names an ls and a cat that are other programs, whatever the start file prints`, (t) => {
    const { env } = home(t, startFile, "echo hello\nalias ls='eza --icons=always'\nalias cat=\"bat --style='plain'\"\n");
    assert.deepEqual(aliasedAway(shell, { env, timeout: 60_000 }).aliases.map(({ name, runs }) => [name, programOf(runs)]), [["ls", "eza"], ["cat", "bat"]]);
  });

  test(`${shell}: says nothing of an ls that is still ls, or of a shell with no alias`, (t) => {
    const coloured = home(t, startFile, "alias ls='ls --color=auto'\n");
    assert.deepEqual(aliasedAway(shell, { env: coloured.env, timeout: 60_000 }), { aliases: [] });
    assert.deepEqual(aliasedAway(shell, { env: home(t, startFile, "").env, timeout: 60_000 }), { aliases: [] });
  });
}

test("asks no shell whose aliases a harness does not read, and none when there is none", () => {
  assert.deepEqual(aliasedAway("/usr/bin/fish"), { aliases: [] });
  assert.deepEqual(aliasedAway(""), { aliases: [] });
  assert.deepEqual(aliasedAway("/nowhere/bash"), { aliases: [], failed: "it did not answer" });
});

test("a shell that does not end, or prints without end, is given up, and that is said", { skip: !existsSync("/bin/bash") }, (t) => {
  const hangs = home(t, ".bashrc", "while :; do :; done\n");
  assert.match(aliasedAway("/bin/bash", { env: hangs.env, timeout: 300 }).failed, /did not end within/);
  const prints = home(t, ".bashrc", "while :; do echo again; done\n");
  // The bound doctor itself uses.
  assert.deepEqual(aliasedAway("/bin/bash", { env: prints.env, timeout: 60_000 }), { aliases: [], failed: "its start file prints too much" });
});

test("the start files are read as text without a shell, the last alias written holding", (t) => {
  const { env } = home(t, ".bashrc", "alias ls='ls -l'\n  alias ls=\"eza --icons\" # mine\n# alias cat=bat\n[ -t 0 ] && alias cat=bat\n");
  assert.deepEqual(aliasesWritten("/bin/bash", { env }), { aliases: [{ name: "ls", runs: "eza --icons" }] });
  assert.deepEqual(aliasesWritten("/usr/bin/fish", { env }), { aliases: [] });
});

test("the warning names the alias and what to do", () => {
  const [said] = aliasWarnings([{ name: "ls", runs: "eza --icons" }]);
  assert.match(said, /aliases `ls` to `eza --icons`/);
  assert.match(said, /\[ -t 0 \] && alias ls=/);
});

test("doctor prints it, and exits as before", { skip: !existsSync("/bin/bash") }, (t) => {
  const { dir, env } = home(t, ".bashrc", "echo said by the start file\nif [ -e ~/ran ]; then touch ~/ran-2; fi\ntouch ~/ran\nalias ls='eza'\n");
  for (const name of ["tools/doctor.mjs", "tools/requirements.mjs", "tools/ffmpeg-version.mjs", "tools/infographic-words.mjs", "tools/shell-aliases.mjs", "packages/media-input/src/programs.mjs"]) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    copyFileSync(new URL(`../../${name}`, import.meta.url), join(dir, name));
  }
  writeFileSync(join(dir, "composed.json"), JSON.stringify({ profile: "test", components: [], capabilities: {} }));
  writeFileSync(join(dir, "compose.config.json"), JSON.stringify({ components: {} }));
  const ask = (...args) => spawnSync(process.execPath, [join(dir, "tools", "doctor.mjs"), ...args], { encoding: "utf-8", cwd: dir, env: { ...env, SHELL: "/bin/bash" } });
  const warned = ask();
  assert.match(warned.stdout, /\nShell:\n {2}starting your shell once to read its aliases .*\n {2}! your shell aliases `ls` to `eza`/);
  assert.doesNotMatch(warned.stdout, /said by the start file/);
  // Left out: nothing of the person's runs, and the answer says what it may miss.
  const quiet = ask("--no-shell");
  assert.match(quiet.stdout, /\nShell:\n {2}your shell was not started: .*may miss some aliases\n {2}! your shell aliases `ls` to `eza`/);
  assert.equal(existsSync(join(dir, "ran-2")), false);
  writeFileSync(join(dir, ".bashrc"), "");
  const plain = ask();
  assert.doesNotMatch(plain.stdout, /your shell aliases/);
  assert.equal(warned.status, plain.status);
});
