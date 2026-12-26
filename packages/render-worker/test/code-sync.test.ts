import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gitRemote, gitSshCommand, INCOMING_REF, localGit, pushCommit, RENDER_CODE, renderCommit, syncCode, type Git } from "../src/code-sync.js";
import { bootstrapEngine, engineBlenderBin } from "../src/bootstrap.js";
import type { ExecInput } from "../src/ssh.js";

const SHA = "a".repeat(40);

function fakeGit(status: string, push = { code: 0, stderr: "" }): Git & { calls: { args: readonly string[]; env?: Record<string, string> }[] } {
  const calls: { args: readonly string[]; env?: Record<string, string> }[] = [];
  const git = ((args: readonly string[], options: { env?: Record<string, string> } = {}) => {
    calls.push({ args, ...(options.env ? { env: options.env } : {}) });
    if (args[0] === "rev-parse") return { code: 0, stdout: `${SHA}\n`, stderr: "" };
    if (args[0] === "status") return { code: 0, stdout: status, stderr: "" };
    if (args[0] === "push") return { code: push.code, stdout: "", stderr: push.stderr };
    return { code: 1, stdout: "", stderr: "unexpected" };
  }) as Git & { calls: typeof calls };
  git.calls = calls;
  return git;
}

test("the render commit is HEAD, checked only over the code that renders", async () => {
  const git = fakeGit("");
  assert.equal(await renderCommit(git), SHA);
  assert.deepEqual(git.calls[1]!.args, ["status", "--porcelain", "--untracked-files=all", "--", ...RENDER_CODE]);
});

test("uncommitted render code stops the render and names the files", async () => {
  const git = fakeGit(" M packages/remotion-composer/src/render.ts\nM  bun.lock\n");
  await assert.rejects(renderCommit(git), (e: Error & { code?: string }) => e.code === "dirty-code" && /render\.ts/.test(e.message) && /bun\.lock/.test(e.message));
});

test("a clone path becomes an ssh remote, ~ kept for the remote side", () => {
  assert.equal(gitRemote({ name: "x", destination: "someone@100.64.0.9", repo: "~/clone" }), "ssh://someone@100.64.0.9/~/clone");
  assert.equal(gitRemote({ name: "x", destination: "box", repo: "/srv/clone" }), "ssh://box/srv/clone");
});

test("a destination that reads as an option is given to no program: git is told an address, and refuses it", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "render-worker-git-"));
  const git = (...args: string[]) => spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf-8" });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "one");
  const sha = git("rev-parse", "HEAD").stdout.trim();
  // stands for ssh: says what it was given, and connects to nothing
  const said = join(dir, "said");
  const ssh = join(dir, "ssh.sh");
  writeFileSync(ssh, `printf '%s\\n' "$@" >> '${said}'\nexit 255\n`);
  const push = (destination: string) => pushCommit({ git: localGit(dir), target: { name: "x", destination, repo: "~/clone" }, sha, sshProgram: `sh ${ssh}` });
  for (const destination of ["-oAnOption=x", "--an-option", "-"]) {
    assert.ok(gitRemote({ name: "x", destination, repo: "~/clone" }).startsWith("ssh://"));
    await assert.rejects(push(destination), { code: "code-sync-failed" }, destination);
    assert.equal(spawnSync("test", ["-e", said]).status, 1, `${destination}: ssh was not run`);
  }
  await assert.rejects(push("engine.example"), { code: "code-sync-failed" });
  assert.equal(spawnSync("test", ["-e", said]).status, 0, "for a host, it is");
});

test("a synced engine gets nothing; another is pushed the commit, checks it out and syncs", async () => {
  const target = { name: "render-box", destination: "someone@100.64.0.9", repo: "~/clone" };
  const commands: string[] = [];
  const exec = async (_d: string, command: string, _i?: ExecInput) => {
    commands.push(command);
    return { code: 0, stdout: "", stderr: "" };
  };
  const git = fakeGit("");
  assert.equal(await syncCode({ git, exec, target, sha: SHA, synced: SHA }), false);
  assert.equal(git.calls.length, 0);

  assert.equal(await syncCode({ git, exec, target, sha: SHA, synced: null, sshProgram: "my-ssh" }), true);
  assert.deepEqual(git.calls[0]!.args, ["push", "--quiet", "ssh://someone@100.64.0.9/~/clone", `+${SHA}:${INCOMING_REF}`]);
  assert.match(git.calls[0]!.env!.GIT_SSH_COMMAND!, /^my-ssh -o BatchMode=yes/);
  assert.equal(commands[0], `cd ~/clone && git checkout --quiet --force -B engine ${SHA} && ~/clone/packages/render-worker/engine.sh sync ${SHA}`);
});

test("a refused push stops before anything runs on the engine", async () => {
  let ran = false;
  const exec = async () => {
    ran = true;
    return { code: 0, stdout: "", stderr: "" };
  };
  await assert.rejects(
    syncCode({ git: fakeGit("", { code: 1, stderr: "permission denied" }), exec, target: { name: "b", destination: "b", repo: "~/c" }, sha: SHA, synced: null }),
    { code: "code-sync-failed" },
  );
  assert.equal(ran, false);
});

test("local git runs beside the event loop, which goes on while it runs", async () => {
  let ticked = false;
  setImmediate(() => (ticked = true));
  const run = await localGit(process.cwd())(["rev-parse", "--is-inside-work-tree"]);
  assert.equal(run.code, 0);
  assert.equal(run.stdout.trim(), "true");
  assert.equal(ticked, true);
});

test("a rented machine's clone is pushed to on its port, with its own known-hosts file", () => {
  const target = { name: "cloud-gpu", destination: "root@203.0.113.9", repo: "~/sergio", port: 40022, knownHostsFile: String.raw`C:\lib\.render\leases\cloud-gpu-pod1.known_hosts` };
  assert.equal(gitRemote(target), "ssh://root@203.0.113.9:40022/~/sergio");
  assert.equal(gitSshCommand(target, "ssh"), "ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=C:/lib/.render/leases/cloud-gpu-pod1.known_hosts");
  assert.equal(gitSshCommand({ name: "b", destination: "b", repo: "~/c" }, "ssh"), "ssh -o BatchMode=yes -o ConnectTimeout=10");
});

test("an engine from nothing: the clone made, the commit pushed, the role installed, the dependencies synced", async () => {
  const commands: string[] = [];
  const exec = async (_d: string, command: string, _i?: ExecInput) => {
    commands.push(command);
    return { code: 0, stdout: "", stderr: "" };
  };
  const git = fakeGit("");
  const target = { name: "cloud-gpu", destination: "root@203.0.113.9", repo: "~/sergio", port: 40022 };
  const done = await bootstrapEngine({ exec, git, target, role: "blender" });
  assert.equal(done.sha, SHA);
  assert.equal(done.bin, "~/sergio/.engine/blender/blender");
  assert.equal(engineBlenderBin("/srv/clone/"), "/srv/clone/.engine/blender/blender");
  assert.match(commands[0]!, /command -v git[\s\S]*mkdir -p ~\/sergio && cd ~\/sergio && \(git rev-parse --git-dir >\/dev\/null 2>&1 \|\| git init -q\)$/);
  assert.deepEqual(git.calls.find((c) => c.args[0] === "push")!.args, ["push", "--quiet", "ssh://root@203.0.113.9:40022/~/sergio", `+${SHA}:${INCOMING_REF}`]);
  assert.equal(commands[1], `cd ~/sergio && git checkout --quiet --force -B engine ${SHA} && SETUP_ROLE=blender bash packages/render-worker/setup.sh 1>&2 && ~/sergio/packages/render-worker/engine.sh sync ${SHA}`);
  // a Blender engine's code must be committed: the commit is checked over BLENDER_CODE
  assert.ok(git.calls.some((c) => c.args[0] === "status" && c.args.includes("packages/blender")));
  const failing = async () => ({ code: 1, stdout: "", stderr: "E: Unable to locate package git" });
  await assert.rejects(bootstrapEngine({ exec: failing, git, target, role: "blender" }), /could not make its clone: E: Unable to locate package git/);
});
