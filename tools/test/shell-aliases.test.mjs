// The doctor's word on the operator's aliases (#179), over a shell whose home
// and start files are this test's own: the machine's are never read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aliasedAway, aliasWarnings, programOf } from "../shell-aliases.mjs";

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
    assert.deepEqual(aliasedAway(shell, { env, timeout: 60_000 }).map(({ name, runs }) => [name, programOf(runs)]), [["ls", "eza"], ["cat", "bat"]]);
  });

  test(`${shell}: says nothing of an ls that is still ls, or of a shell with no alias`, (t) => {
    const coloured = home(t, startFile, "alias ls='ls --color=auto'\n");
    assert.deepEqual(aliasedAway(shell, { env: coloured.env, timeout: 60_000 }), []);
    assert.deepEqual(aliasedAway(shell, { env: home(t, startFile, "").env, timeout: 60_000 }), []);
  });
}

test("asks no shell whose aliases a harness does not read, and none when there is none", () => {
  assert.deepEqual(aliasedAway("/usr/bin/fish"), []);
  assert.deepEqual(aliasedAway(""), []);
  assert.deepEqual(aliasedAway("/nowhere/bash"), []);
});

test("the warning names the alias and what to do", () => {
  const [said] = aliasWarnings([{ name: "ls", runs: "eza --icons" }]);
  assert.match(said, /aliases `ls` to `eza --icons`/);
  assert.match(said, /\[ -t 0 \] && alias ls=/);
});

test("doctor prints it, and exits as before", { skip: !existsSync("/bin/bash") }, (t) => {
  const { dir, env } = home(t, ".bashrc", "alias ls='eza'\n");
  mkdirSync(join(dir, "tools"));
  for (const name of ["doctor.mjs", "requirements.mjs", "shell-aliases.mjs"]) copyFileSync(new URL(`../${name}`, import.meta.url), join(dir, "tools", name));
  writeFileSync(join(dir, "composed.json"), JSON.stringify({ profile: "test", components: [], capabilities: {} }));
  writeFileSync(join(dir, "compose.config.json"), JSON.stringify({ components: {} }));
  const ask = () => spawnSync(process.execPath, [join(dir, "tools", "doctor.mjs")], { encoding: "utf-8", cwd: dir, env: { ...env, SHELL: "/bin/bash" } });
  const warned = ask();
  assert.match(warned.stdout, /\nShell:\n {2}! your shell aliases `ls` to `eza`/);
  writeFileSync(join(dir, ".bashrc"), "");
  const plain = ask();
  assert.doesNotMatch(plain.stdout, /\nShell:/);
  assert.equal(warned.status, plain.status);
});
