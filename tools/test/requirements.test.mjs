import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, copyFile, chmod, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { scratchEnv } from "./fixtures/scratch-env.mjs";
import { checkRequirements, hasBinary, resolveBinary } from "../requirements.mjs";
import { onTestedFfmpeg, testedFfmpeg } from "../ffmpeg-version.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "readiness-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binary = join(root, "blender.mjs");
  await writeFile(binary, '#!/usr/bin/env node\nconsole.log("Blender 4.5.1");\n');
  await chmod(binary, 0o755);
  return { root, binary };
}
test("readiness respects BLENDER_BIN, version range and current environment", async t => {
  const { binary } = await fixture(t);
  const old = process.env.BLENDER_BIN;
  t.after(() => { if (old === undefined) delete process.env.BLENDER_BIN; else process.env.BLENDER_BIN = old; });
  process.env.BLENDER_BIN = binary;
  assert.equal(hasBinary("blender"), true);
  assert.deepEqual(checkRequirements({ requires: { system: ["blender"], env: ["AV_TEST_MISSING_CREDENTIAL_12345"] } }), [{ kind: "env", name: "AV_TEST_MISSING_CREDENTIAL_12345" }]);
  for (const [version, supported] of [["5.0.0", false], ["5.2.1 LTS", true], ["5.3.0", false]]) {
    await writeFile(binary, `#!/usr/bin/env node\nconsole.log('Blender ${version}');\n`);
    assert.equal(hasBinary("blender"), supported, version);
  }
});
test("FFmpeg and FFprobe are looked for by the names the engine starts them by, whichever component asks", t => {
  const names = ["FFMPEG_PATH", "FFMPEG_BIN", "QA_FFMPEG", "FFPROBE_PATH", "FFPROBE_BIN", "QA_FFPROBE"];
  const old = names.map(name => process.env[name]);
  t.after(() => names.forEach((name, i) => { if (old[i] === undefined) delete process.env[name]; else process.env[name] = old[i]; }));
  for (const name of names) process.env[name] = "";
  assert.deepEqual([resolveBinary("ffmpeg"), resolveBinary("ffprobe")], ["ffmpeg", "ffprobe"]);
  process.env.QA_FFMPEG = "/third/ffmpeg";
  assert.equal(resolveBinary("ffmpeg"), "/third/ffmpeg");
  process.env.FFMPEG_BIN = "/second/ffmpeg";
  assert.equal(resolveBinary("ffmpeg"), "/second/ffmpeg");
  process.env.FFMPEG_PATH = "/first/ffmpeg";
  process.env.FFPROBE_PATH = process.execPath;
  assert.equal(resolveBinary("ffmpeg"), "/first/ffmpeg");
  assert.deepEqual(checkRequirements({ requires: { system: ["ffmpeg", "ffprobe"] } }), [{ kind: "system", name: "ffmpeg" }]);
});
/** What doctor and its checks load, for an engine that holds nothing else. */
const DOCTOR = ["tools/doctor.mjs", "tools/requirements.mjs", "tools/ffmpeg-version.mjs", "tools/infographic-words.mjs", "packages/media-input/src/programs.mjs"];
async function doctorIn(root) {
  await mkdir(join(root, "tools"), { recursive: true });
  await mkdir(join(root, "packages", "media-input", "src"), { recursive: true });
  for (const name of DOCTOR) await copyFile(new URL(`../../${name}`, import.meta.url), join(root, name));
}
test("doctor says which FFmpeg the engine holds, and of an older one that it is, exiting as before", { skip: process.platform === "win32" }, async t => {
  const { root } = await fixture(t);
  await doctorIn(root);
  await mkdir(join(root, "packages", "render-worker"));
  await copyFile(new URL("../../packages/render-worker/engine.env", import.meta.url), join(root, "packages/render-worker/engine.env"));
  await writeFile(join(root, "composed.json"), JSON.stringify({ profile: "test", components: [], capabilities: {} }));
  await writeFile(join(root, "compose.config.json"), JSON.stringify({ components: {} }));
  const program = async (name, says) => { const file = join(root, name); await writeFile(file, `#!/bin/sh\necho '${says}'\n`, { mode: 0o755 }); return file; };
  const ask = async (mpeg, probe) => {
    const env = { ...scratchEnv(root), FFMPEG_PATH: await program("my-ffmpeg", mpeg), FFPROBE_PATH: await program("my-ffprobe", probe) };
    return spawnSync(process.execPath, [join(root, "tools", "doctor.mjs"), root], { encoding: "utf8", env });
  };
  const tested = testedFfmpeg();
  assert.ok(tested.major >= 9);
  const now = await ask(`ffmpeg version n${tested.version}-39-gabc Copyright`, `ffprobe version n${tested.version}`);
  assert.match(now.stdout, /✓ ffmpeg {5}ffmpeg version n/);
  assert.doesNotMatch(now.stdout, /is older/);
  const old = await ask("ffmpeg version 6.1.1-3ubuntu5 Copyright", "ffprobe version 8.0");
  assert.match(old.stdout, /! ffmpeg {5}ffmpeg version 6\.1\.1-3ubuntu5 Copyright\n +ffmpeg 6\.1\.1 is older than the 9[\d.]* the engine is tested with .*audio edits and long extensions cannot be made/);
  assert.match(old.stdout, /! ffprobe {4}ffprobe version 8\.0\n +ffprobe 8\.0 is older than the 9[\d.]* the engine is tested with \(packages\/render-worker\/engine\.env\)\n/);
  assert.equal(old.status, now.status);
  assert.doesNotMatch((await ask("ffmpeg version N-118000-gabcdef Copyright", "ffprobe version 10.1")).stdout, /is older/, "a build of no release does not say, and a newer one is not older");
  const none = spawnSync(process.execPath, [join(root, "tools", "doctor.mjs"), root], { encoding: "utf8", env: { ...scratchEnv(root), FFMPEG_PATH: "/nowhere/ffmpeg" } });
  assert.match(none.stdout, /! ffmpeg {5}\/nowhere\/ffmpeg not found: .*FFMPEG_PATH/);
  const relative = spawnSync(process.execPath, [join(root, "tools", "doctor.mjs"), root], { encoding: "utf8", cwd: root, env: { ...scratchEnv(root), FFMPEG_PATH: "./my-ffmpeg", FFPROBE_PATH: "", FFPROBE_BIN: "./my-ffprobe" } });
  assert.match(relative.stdout, /! ffmpeg {5}FFMPEG_PATH is "\.\/my-ffmpeg", a path that begins at/);
  assert.match(relative.stdout, /! ffprobe {4}FFPROBE_BIN is "\.\/my-ffprobe", a path that begins at/);
  assert.equal(relative.status, now.status);
});
test("a test that needs the tested FFmpeg says so where it fails on an older one, and nowhere else", { skip: process.platform === "win32" }, async t => {
  const { root } = await fixture(t);
  const old = process.env.FFMPEG_PATH;
  t.after(() => { if (old === undefined) delete process.env.FFMPEG_PATH; else process.env.FFMPEG_PATH = old; });
  const file = process.env.FFMPEG_PATH = join(root, "ffmpeg");
  const failure = async (says, body = () => { throw new TypeError("it broke"); }) => { await writeFile(file, `#!/bin/sh\necho '${says}'\n`, { mode: 0o755 }); return onTestedFfmpeg(body)().then(() => null, error => error); };
  const older = await failure("ffmpeg version 6.1.1 Copyright");
  assert.ok(older instanceof TypeError);
  assert.match(older.message, /^it broke\n\nThis test needs FFmpeg 9, .*ffmpeg 6\.1\.1 is older/);
  assert.match(older.stack, /This test needs FFmpeg 9[^]*\n +at /);
  assert.equal((await failure(`ffmpeg version n${testedFfmpeg().version} Copyright`)).message, "it broke");
  assert.equal(await failure("ffmpeg version 6.1.1 Copyright", () => undefined), null);
});
test("doctor rechecks snapshot readiness without rewriting composition", async t => {
  const { root, binary } = await fixture(t);
  await doctorIn(root);
  await mkdir(join(root, "packages", "blender"), { recursive: true });
  const composed = { profile: "test", components: [{ name: "blender", path: "packages/blender", present: true, ready: false, missing: [{ kind: "system", name: "blender" }] }],
    capabilities: { "scene.render": { provider: "blender", ready: false, providers: [{ name: "blender", ready: false }] } } };
  await writeFile(join(root, "composed.json"), JSON.stringify(composed));
  await writeFile(join(root, "compose.config.json"), JSON.stringify({ components: { blender: { path: "packages/blender", requires: { system: ["blender"] } } } }));
  const doctor = spawnSync(process.execPath, [join(root, "tools", "doctor.mjs")], { encoding: "utf8", env: scratchEnv(root, { BLENDER_BIN: binary }) });
  assert.match(doctor.stdout, /✓ scene\.render/);
  const missing = spawnSync(process.execPath, [join(root, "tools", "doctor.mjs")], { encoding: "utf8", env: scratchEnv(root, { BLENDER_BIN: join(root, "absent") }) });
  assert.match(missing.stdout, /! scene\.render/);
  assert.match(missing.stdout, /needs system blender/);
  assert.deepEqual(JSON.parse(await readFile(join(root, "composed.json"), "utf8")), composed);
});

test("doctor warns of a file in the studio folder that names what is not a key, or that decides what runs there, and exits as before", async t => {
  const studio = await mkdtemp(join(tmpdir(), "doctor-studio-"));
  t.after(() => rm(studio, { recursive: true, force: true }));
  const { root } = await fixture(t);
  await doctorIn(root);
  await mkdir(join(root, "packages", "start-environment", "src"), { recursive: true });
  await copyFile(new URL("../../packages/start-environment/src/index.mjs", import.meta.url), join(root, "packages/start-environment/src/index.mjs"));
  await writeFile(join(root, "composed.json"), JSON.stringify({ profile: "test", components: [], capabilities: {} }));
  await writeFile(join(root, "compose.config.json"), JSON.stringify({ components: {} }));
  const env = scratchEnv(studio);
  const ask = (args, more = {}) => spawnSync(process.execPath, [join(root, "tools", "doctor.mjs"), ...args], { encoding: "utf8", cwd: root, env: { ...env, ...more } });
  await writeFile(join(studio, ".env"), "FAL_KEY=made-up\n");
  const plain = ask([studio]);
  assert.doesNotMatch(plain.stdout, /Studio folder/);
  await writeFile(join(studio, ".env"), "FAL_KEY=made-up\nAVG_TTS_WORKER_URL=http://voice.example\n");
  for (const named of [ask([studio]), ask([], { SERGIO_STUDIO_DIR: studio })]) {
    assert.ok(named.stdout.includes(`! ${join(studio, ".env")} names AVG_TTS_WORKER_URL`), named.stdout);
    assert.equal(named.status, plain.status);
  }
  await rm(join(studio, ".env"));
  await symlink("keys-elsewhere", join(studio, ".env"));
  assert.ok(ask([studio]).stdout.includes(`! ${join(studio, ".env")} is a link, `));
  // with none named, the folder install.sh makes
  await mkdir(join(studio, "sergio-studio"));
  await writeFile(join(studio, "sergio-studio", "bunfig.toml"), "");
  const settings = ask([]);
  assert.ok(settings.stdout.includes(`! ${join(studio, "sergio-studio", "bunfig.toml")} is there`), settings.stdout);
  assert.equal(settings.status, plain.status);
  // that folder's library is the one whose infographic specs are read
  await mkdir(join(studio, "sergio-studio", "library", "a"), { recursive: true });
  await writeFile(join(studio, "sergio-studio", "library", "a", "old.json"), JSON.stringify({ version: 1, palette: {}, scenes: [{ id: "s1", template: "orbit" }] }));
  const specs = ask([]);
  assert.ok(specs.stdout.includes(`! ${join("a", "old.json")}: scene "s1" (orbit) says no \`center\``), specs.stdout);
  assert.equal(specs.status, plain.status);
});
