import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  awsImageMaker, buildImage, deleteRetiredImages, ensureImage, installationId, leftovers, parseMachines, readImages, readImagesFile, readRetiredImages, recipeFingerprint, recordImage, warmUp, warmUpCommand,
  type CommandRunner, type Exec, type ImageRecipe, type SignalSource,
} from "../src/index.js";
import { fakeAws, fakeRunPod, noSleep, RUNPOD_KEY } from "./cloud-fakes.js";
import { localShell } from "./helpers.js";

const MACHINES = parseMachines({
  machines: {
    "cloud-engine": { provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", image: "auto", region: "eu-north-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 1.8 }, roles: { remotion: {} } },
    "cloud-gpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], baseImage: "runpod/pytorch:1.0.2", diskGb: 20, maxPerHour: 1 }, roles: { comfyui: {} } },
    "cloud-fixed-ami": { provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", image: "ami-0123456789abcdef0", region: "eu-north-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 1 }, roles: { remotion: {} } },
  },
});

const signals: SignalSource = { on: () => undefined, off: () => undefined, listenerCount: () => 0 };
/** This computer's installation id, for the tests (never the user's own). */
const HERE = "inst-this-computer";

function setup(options: { failOn?: RegExp } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "images-"));
  const stateDir = path.join(dir, "leases");
  const record = path.join(dir, "images.json");
  const root = path.join(dir, "repo");
  mkdirSync(root);
  writeFileSync(path.join(root, "setup.sh"), "echo install\n");
  writeFileSync(path.join(root, "engine.env"), "NODE_VERSION=24\n");
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 1.5 });
  const rp = fakeRunPod();
  let clock = Date.parse("2026-11-29T10:00:00Z");
  const commands: string[] = [];
  const exec: Exec = async (_destination, command) => {
    if (command !== "true") commands.push(command);
    clock += 60_000;
    return options.failOn?.test(command) ? { code: 1, stdout: "", stderr: "line one\nsetup failed: no network" } : { code: 0, stdout: "ok", stderr: "" };
  };
  const recipe: ImageRecipe = {
    name: "remotion",
    fingerprint: { files: ["setup.sh", "engine.env"] },
    install: async ({ run }) => void (await run("bash setup.sh")),
    verify: async ({ run }) => void (await run("bash engine.sh version")),
    warmUp: ["~/sergio/node_modules", "~/sergio/.engine"],
  };
  const options_ = {
    machines: MACHINES,
    machine: "cloud-engine",
    recipe,
    record,
    root,
    stateDir,
    publicKey: "ssh-ed25519 AAAA test",
    deps: { fetch: rp.fetch, run: ec2.run, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep },
    now: () => clock,
    ssh: () => exec,
    signals,
    installation: HERE,
  };
  const leases = () => (existsSync(stateDir) ? readdirSync(stateDir).filter((f) => f.endsWith(".json")) : []);
  const awsCalls = (verb: string) => ec2.calls.filter((c) => c[2] === verb);
  return { ec2, rp, record, root, recipe, commands, leases, awsCalls, options: options_ };
}

test("buildImage: a clean builder from the base image, install, verify, create-image WITH reboot, wait, tags, record, builder deleted", async () => {
  const t = setup();
  const built = await buildImage({ ...t.options, commit: "abc1234" });
  assert.equal(built.status, "built");
  if (built.status !== "built") return;
  // from the base image, never a recorded one
  assert.equal(t.awsCalls("run-instances")[0]![t.awsCalls("run-instances")[0]!.indexOf("--image-id") + 1], "ami-0amd64new000000");
  assert.deepEqual(t.commands, ["bash setup.sh", "bash engine.sh version"]);
  const create = t.awsCalls("create-image");
  assert.equal(create.length, 1);
  assert.ok(create[0]!.includes("--reboot"), "create-image asks for the reboot");
  assert.ok(!create[0]!.includes("--no-reboot"));
  assert.equal(create[0]![create[0]!.indexOf("--instance-id") + 1], built.lease.id);
  const fp = recipeFingerprint(t.recipe, t.root);
  const image = t.ec2.images.get(built.record.image)!;
  assert.deepEqual(
    [image.tags["av-recipe"], image.tags["av-fingerprint"], image.tags["av-commit"], image.tags["av-built-on"], image.tags["av-installation"]],
    ["remotion", fp, "abc1234", "cloud-engine", HERE],
  );
  assert.match(image.name, /^av-remotion-abc1234-20261129-/);
  const tagSpecs = JSON.parse(create[0]![create[0]!.indexOf("--tag-specifications") + 1]!) as { ResourceType: string }[];
  assert.deepEqual(tagSpecs.map((s) => s.ResourceType), ["image", "snapshot"]);
  assert.ok(t.ec2.calls.some((c) => c[2] === "wait" && c[3] === "image-available"));
  assert.equal(image.state, "available");
  // the builder goes only after the image is available
  const order = t.ec2.calls.map((c) => (c[2] === "wait" ? `wait ${c[3]}` : c[2]));
  assert.ok(order.indexOf("wait image-available") < order.indexOf("terminate-instances"));
  assert.equal(t.ec2.instances.get(built.lease.id)!.state, "terminated");
  assert.deepEqual(t.leases(), []);
  const [record] = readImages(t.record);
  assert.deepEqual(
    [record!.provider, record!.place, record!.recipe, record!.image, record!.fingerprint, record!.account, record!.commit, record!.sizeGb],
    ["aws", "eu-north-1", "remotion", built.record.image, fp, "111122223333", "abc1234", 30],
  );
  assert.ok(record!.cost! > 0 && Math.abs(record!.cost! - built.cost) < 1e-3);
  assert.equal(built.replaced, undefined);
});

test("buildImage deletes the builder when the install or the check fails, and makes no image", async () => {
  for (const failOn of [/setup\.sh/, /version/]) {
    const t = setup({ failOn });
    await assert.rejects(buildImage(t.options), (e: Error & { code?: string }) => e.code === "recipe-failed" && /no network/.test(e.message));
    assert.equal(t.awsCalls("create-image").length, 0);
    assert.ok([...t.ec2.instances.values()].every((i) => i.state === "terminated"));
    assert.equal(t.ec2.instances.size, 1);
    assert.deepEqual(t.leases(), []);
    assert.ok(!existsSync(t.record));
  }
});

test("an image that fails is deleted with its snapshot, nothing is recorded, the builder is deleted", async () => {
  const t = setup();
  t.ec2.imageEnds = "failed";
  await assert.rejects(buildImage(t.options), { code: "image-failed" });
  assert.equal(t.ec2.images.size, 0);
  assert.equal(t.ec2.snapshots.size, 0);
  assert.ok([...t.ec2.instances.values()].every((i) => i.state === "terminated"));
  assert.deepEqual(t.leases(), []);
  // it was recorded as unfinished the moment AWS named it, and forgotten once deleted
  assert.deepEqual(readImagesFile(t.record), { version: 1, images: [], retired: [] });
});

test("create-image is never aborted: an abort during it records the image, then deletes it (and keeps it recorded if it cannot)", async () => {
  for (const removable of [true, false]) {
    const t = setup();
    const stop = new AbortController();
    t.ec2.onCreateImage = () => {
      stop.abort(new Error("operator pressed Ctrl-C"));
      // the account was read before; now it cannot be, so the half-made image cannot be shown ours
      if (!removable) t.ec2.stsFails = true;
    };
    await assert.rejects(buildImage({ ...t.options, signal: stop.signal }), (e: Error & { code?: string }) =>
      removable ? /Ctrl-C/.test(e.message) : e.code === "image-left" && /Ctrl-C/.test(e.message) && /retired/.test(e.message));
    assert.ok(!t.ec2.signalled.includes("create-image"), "create-image got no signal");
    assert.equal(t.awsCalls("create-image").length, 1);
    assert.ok([...t.ec2.instances.values()].every((i) => i.state === "terminated"));
    assert.deepEqual(t.leases(), []);
    assert.deepEqual(readImages(t.record), []);
    const retired = readRetiredImages(t.record);
    if (removable) {
      assert.equal(t.ec2.images.size, 0);
      assert.equal(t.ec2.snapshots.size, 0);
      assert.deepEqual(retired, []);
    } else {
      const [id] = [...t.ec2.images.keys()];
      assert.deepEqual(retired.map((r) => [r.image, r.why, r.recipe]), [[id, "unfinished", "remotion"]]);
      assert.match(retired[0]!.problem!, /account could not be read/);
      // found again later, and deleted once the account can be read
      t.ec2.stsFails = false;
      const cleaned = await deleteRetiredImages({ machines: MACHINES, machine: "cloud-engine", installation: HERE, record: t.record, deps: t.options.deps });
      assert.deepEqual(cleaned.deleted.map((d) => d.image), [id]);
      assert.equal(t.ec2.images.size, 0);
      assert.deepEqual(readRetiredImages(t.record), []);
    }
  }
});

function withOld(t: ReturnType<typeof setup>, account: string | null = "111122223333", image: { tags?: Record<string, string>; owner?: string } = {}) {
  const tags = image.tags ?? { "av-recipe": "remotion", "av-fingerprint": "sha256:old", "av-installation": HERE };
  t.ec2.images.set("ami-0old0000001", { state: "available", region: "eu-north-1", name: "av-remotion-old", snapshots: ["snap-0old1"], sizeGb: 30, tags, ...(image.owner ? { owner: image.owner } : {}) });
  t.ec2.snapshots.add("snap-0old1");
  // an image nobody recorded: never touched
  t.ec2.images.set("ami-0other00001", { state: "available", region: "eu-north-1", name: "hand-made", snapshots: ["snap-0other1"], sizeGb: 8, tags: {} });
  t.ec2.snapshots.add("snap-0other1");
  recordImage(t.record, { provider: "aws", place: "eu-north-1", recipe: "remotion", image: "ami-0old0000001", fingerprint: "sha256:old", built: "2026-11-01T00:00:00Z", ...(account ? { account } : {}) });
}

test("the replaced image and its snapshots are deleted once the new one is available; an image not recorded by us never is", async () => {
  const t = setup();
  withOld(t);
  const built = await buildImage(t.options);
  assert.equal(built.status, "built");
  if (built.status !== "built") return;
  assert.deepEqual(built.replaced, { image: "ami-0old0000001", deleted: true, snapshots: ["snap-0old1"] });
  assert.ok(!t.ec2.images.has("ami-0old0000001"));
  assert.ok(!t.ec2.snapshots.has("snap-0old1"));
  assert.ok(t.ec2.images.has("ami-0other00001") && t.ec2.snapshots.has("snap-0other1"));
  assert.deepEqual(t.awsCalls("deregister-image").map((c) => c[c.indexOf("--image-id") + 1]), ["ami-0old0000001"]);
  assert.deepEqual(readImages(t.record).map((r) => r.image), [built.record.image]);
  assert.deepEqual(readRetiredImages(t.record), []);
});

test("the replaced image stays recorded as retired until its deletion is confirmed: a builder left running does not lose it", async () => {
  const t = setup();
  withOld(t);
  // deleting the builder fails: buildImage rejects before it gets to the replaced image
  const run: CommandRunner = (program, args, options) =>
    args[1] === "terminate-instances" ? Promise.resolve({ code: 254, stdout: "", stderr: "An error occurred (RequestLimitExceeded)" }) : t.ec2.run(program, args, options);
  await assert.rejects(buildImage({ ...t.options, deps: { ...t.options.deps, run } }), { code: "lease-left" });
  const [current] = readImages(t.record);
  assert.match(current!.image, /^ami-0img/);
  assert.deepEqual(readRetiredImages(t.record).map((r) => [r.image, r.why]), [["ami-0old0000001", "replaced"]]);
  assert.ok(t.ec2.images.has("ami-0old0000001"));
  // leftovers and ensureImage say it still bills
  const found = await leftovers(MACHINES, { stateDir: path.join(path.dirname(t.record), "leases"), deps: t.options.deps, images: t.record });
  assert.deepEqual(found.images.map((r) => r.image), ["ami-0old0000001"]);
  const ensured = ensureImage({ machines: MACHINES, machine: "cloud-engine", recipe: t.recipe, record: t.record, root: t.root, estimate: { pricePerGbMonth: 0.05 } });
  assert.deepEqual(ensured.action === "use" && ensured.source === "recorded" && ensured.retired?.map((r) => r.image), ["ami-0old0000001"]);
  // deleted later, and only then forgotten
  const cleaned = await deleteRetiredImages({ machines: MACHINES, machine: "cloud-engine", installation: HERE, record: t.record, deps: t.options.deps });
  assert.deepEqual(cleaned, { deleted: [{ image: "ami-0old0000001", place: "eu-north-1", snapshots: ["snap-0old1"] }], kept: [] });
  assert.ok(!t.ec2.images.has("ami-0old0000001") && !t.ec2.snapshots.has("snap-0old1"));
  assert.deepEqual(readRetiredImages(t.record), []);
  assert.deepEqual(readImages(t.record).map((r) => r.image), [current!.image]);
});

test("remove deletes only an image of ours: this account, the builder's recipe and fingerprint tags; otherwise it stays retired", async () => {
  const cases: [string, Parameters<typeof withOld>[2], RegExp][] = [
    ["hand-made, same account", { tags: {} }, /no av-recipe tag/],
    ["another recipe", { tags: { "av-recipe": "blender", "av-fingerprint": "sha256:old" } }, /av-recipe is blender, not remotion/],
    ["another fingerprint", { tags: { "av-recipe": "remotion", "av-fingerprint": "sha256:other" } }, /av-fingerprint is sha256:other/],
    ["another owner", { owner: "999988887777" }, /belongs to account 999988887777, not 111122223333/],
    // the same account and recipe, from another computer's library (a library synced between two)
    ["another installation", { tags: { "av-recipe": "remotion", "av-fingerprint": "sha256:old", "av-installation": "inst-other" } }, /av-installation is inst-other, not this installation's inst-this-computer/],
    ["no installation tag", { tags: { "av-recipe": "remotion", "av-fingerprint": "sha256:old" } }, /no av-installation tag/],
  ];
  for (const [what, image, problem] of cases) {
    const t = setup();
    withOld(t, "111122223333", image);
    const built = await buildImage(t.options);
    assert.equal(built.status === "built" && built.replaced?.deleted, false, what);
    assert.match(built.status === "built" ? built.replaced!.problem! : "", problem, what);
    assert.equal(t.awsCalls("deregister-image").length, 0, what);
    assert.equal(t.awsCalls("delete-snapshot").length, 0, what);
    assert.ok(t.ec2.images.has("ami-0old0000001") && t.ec2.snapshots.has("snap-0old1"), what);
    const [kept] = readRetiredImages(t.record);
    assert.equal(kept?.image, "ami-0old0000001", what);
    assert.match(kept!.problem!, problem, what);
    // and the later clean-up refuses it too
    const cleaned = await deleteRetiredImages({ machines: MACHINES, machine: "cloud-engine", installation: HERE, record: t.record, deps: t.options.deps });
    assert.deepEqual(cleaned.deleted, [], what);
    assert.ok(t.ec2.images.has("ami-0old0000001"), what);
  }
});

test("an unknown account is not the same account: the replaced image is kept, recorded, and the result says why", async () => {
  // the old record names no account
  const a = setup();
  withOld(a, null);
  const first = await buildImage(a.options);
  assert.equal(first.status === "built" && first.replaced?.deleted, false);
  assert.match(first.status === "built" ? first.replaced!.problem! : "", /account .*unknown/);
  // this account cannot be read (sts fails): the new record has none
  const b = setup();
  withOld(b);
  b.ec2.stsFails = true;
  const second = await buildImage(b.options);
  assert.equal(second.status === "built" && second.record.account, undefined);
  assert.equal(second.status === "built" && second.replaced?.deleted, false);
  assert.match(second.status === "built" ? second.replaced!.problem! : "", /not read/);
  for (const t of [a, b]) {
    assert.equal(t.awsCalls("deregister-image").length, 0);
    assert.ok(t.ec2.images.has("ami-0old0000001"));
    assert.deepEqual(readRetiredImages(t.record).map((r) => r.image), ["ami-0old0000001"]);
  }
});

test("deleteReplaced: false keeps the replaced image; one of another account is never deleted", async () => {
  const kept = setup();
  withOld(kept);
  const a = await buildImage({ ...kept.options, deleteReplaced: false });
  assert.deepEqual(a.status === "built" && a.replaced, { image: "ami-0old0000001", deleted: false, snapshots: [] });
  assert.ok(kept.ec2.images.has("ami-0old0000001"));
  assert.equal(kept.awsCalls("deregister-image").length, 0);
  // kept, so still recorded: retired and marked kept, which the later clean-up leaves alone unless told
  assert.deepEqual(readRetiredImages(kept.record).map((r) => [r.image, r.why, r.kept]), [["ami-0old0000001", "replaced", true]]);
  const cleaned = await deleteRetiredImages({ machines: MACHINES, machine: "cloud-engine", installation: HERE, record: kept.record, deps: kept.options.deps });
  assert.deepEqual([cleaned.deleted, cleaned.kept.map((r) => r.image)], [[], ["ami-0old0000001"]]);
  assert.ok(kept.ec2.images.has("ami-0old0000001"), "the clean-up keeps the image the build was told to keep");
  const asked = await deleteRetiredImages({ machines: MACHINES, machine: "cloud-engine", installation: HERE, record: kept.record, deps: kept.options.deps, includeKept: true });
  assert.deepEqual(asked.deleted.map((d) => d.image), ["ami-0old0000001"]);
  assert.ok(!kept.ec2.images.has("ami-0old0000001"));

  const other = setup();
  withOld(other, "999988887777");
  const b = await buildImage(other.options);
  assert.equal(b.status === "built" && b.replaced?.deleted, false);
  assert.match(b.status === "built" ? b.replaced!.problem! : "", /999988887777/);
  assert.ok(other.ec2.images.has("ami-0old0000001"));
});

test("RunPod: building is unsupported and nothing is started; a declared image is refused", async () => {
  const t = setup();
  const result = await buildImage({ ...t.options, machine: "cloud-gpu" });
  assert.equal(result.status, "unsupported");
  assert.match(result.status === "unsupported" ? result.reason : "", /public Docker images/);
  assert.equal(t.rp.requests.length, 0);
  await assert.rejects(buildImage({ ...t.options, machine: "cloud-fixed-ami" }), { code: "image-declared" });
  assert.equal(t.ec2.calls.length, 0);
});

test("ensureImage: fresh is used; missing or stale says build with its cost, or install at start; it never builds", () => {
  const t = setup();
  const ask = { machines: MACHINES, machine: "cloud-engine", recipe: t.recipe, record: t.record, root: t.root, estimate: { pricePerGbMonth: 0.05, pricePerHour: 1.5, buildSeconds: 600, imageGb: 10 } };
  const missing = ensureImage(ask);
  assert.equal(missing.action, "build");
  if (missing.action !== "build") return;
  assert.equal(missing.reason, "missing");
  assert.deepEqual(missing.estimate, { seconds: 600, cost: { build: 0.25, monthly: 0.5 } });
  assert.equal(missing.alternative?.action, "install-at-start");
  assert.equal(missing.place, "eu-north-1");

  const fp = recipeFingerprint(t.recipe, t.root);
  recordImage(t.record, { provider: "aws", place: "eu-north-1", recipe: "remotion", image: "ami-0fresh000001", fingerprint: fp, built: "2026-11-29T00:00:00Z" });
  const fresh = ensureImage(ask);
  assert.equal(fresh.action, "use");
  assert.equal(fresh.action === "use" && fresh.source === "recorded" && fresh.record.image, "ami-0fresh000001");

  writeFileSync(path.join(t.root, "setup.sh"), "echo install v2\n");
  const stale = ensureImage(ask);
  assert.equal(stale.action, "build");
  assert.equal(stale.action === "build" && stale.reason, "stale");
  assert.equal(stale.action === "build" && stale.current?.image, "ami-0fresh000001");
  // defaults: the recipe's estimate, else 900 s at maxPerHour
  const byDefault = ensureImage({ ...ask, estimate: { pricePerGbMonth: 0.05 } });
  assert.deepEqual(byDefault.action === "build" && byDefault.estimate.cost.build, 0.45);

  const pod = ensureImage({ ...ask, machine: "cloud-gpu" });
  assert.equal(pod.action, "install-at-start");
  assert.match(pod.action === "install-at-start" ? pod.unsupported! : "", /public Docker images/);
  assert.deepEqual(pod.action === "install-at-start" && pod.estimate.cost, { build: 0, monthly: 0 });

  assert.deepEqual(ensureImage({ ...ask, machine: "cloud-fixed-ami" }), { action: "use", source: "declared", image: "ami-0123456789abcdef0" });
  assert.equal(t.ec2.calls.length, 0);
  assert.equal(t.rp.requests.length, 0);
});

test("a recipe's fingerprint: its files' contents in order, or its string; an unreadable file is an error", () => {
  const t = setup();
  const a = recipeFingerprint(t.recipe, t.root);
  assert.equal(a, recipeFingerprint({ fingerprint: { files: [path.join(t.root, "setup.sh"), "engine.env"] } }, t.root));
  assert.notEqual(a, recipeFingerprint({ fingerprint: { files: ["engine.env", "setup.sh"] } }, t.root));
  assert.notEqual(a, recipeFingerprint({ fingerprint: { files: ["setup.sh", "engine.env"], text: "48 tabs" } }, t.root));
  assert.match(recipeFingerprint({ fingerprint: "blender 5.0.1" }), /^sha256:[0-9a-f]{64}$/);
  assert.throws(() => recipeFingerprint({ fingerprint: { files: ["missing.sh"] } }, t.root), { code: "bad-recipe" });
});

test("warm-up reads the listed directories in parallel after a boot, skips a missing one, and is never fatal", async () => {
  const command = warmUpCommand(["~/sergio/node_modules", "/opt/my dir"], 8);
  assert.match(command, /find ~\/sergio\/node_modules -type f -print0 \| xargs -0 -r -P 8/);
  assert.match(command, /'\/opt\/my dir'/);
  assert.match(command, /& .*& wait; true$/);

  const dir = mkdtempSync(path.join(tmpdir(), "warm-"));
  mkdirSync(path.join(dir, "a", "b"), { recursive: true });
  writeFileSync(path.join(dir, "a", "b", "f.js"), "x".repeat(1000));
  const shell = localShell();
  const posix = (p: string) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`);
  const done = await warmUp({ exec: shell, destination: "fresh" }, { warmUp: [posix(path.join(dir, "a")), posix(path.join(dir, "absent"))] });
  assert.equal(done.ok, true);
  assert.equal(shell.calls.length, 1);
  assert.deepEqual(await warmUp({ exec: shell, destination: "fresh" }, {}), { ok: true, seconds: 0, skipped: true });
  const failing: Exec = async () => {
    throw new Error("connection reset");
  };
  assert.equal((await warmUp({ exec: failing, destination: "fresh" }, { warmUp: ["/x"] })).ok, false);
});

test("a snapshot whose delete fails stays recorded with the retired image and is deleted on a later pass, even once the image is gone", async () => {
  const t = setup();
  withOld(t);
  recordImage(t.record, { provider: "aws", place: "eu-north-1", recipe: "remotion", image: "ami-0new0000001", fingerprint: "sha256:new", built: "2026-12-01T00:00:00Z", account: "111122223333" });
  t.ec2.snapshotFails.add("snap-0old1");
  const first = await deleteRetiredImages({ machines: MACHINES, machine: "cloud-engine", installation: HERE, record: t.record, deps: t.options.deps });
  assert.deepEqual(first.deleted, []);
  assert.ok(!t.ec2.images.has("ami-0old0000001"), "the image is deregistered");
  const [kept] = readRetiredImages(t.record);
  assert.deepEqual([kept?.image, kept?.snapshots], ["ami-0old0000001", ["snap-0old1"]], "its snapshots recorded before the image went");
  assert.match(kept!.problem!, /snap-0old1.*RequestLimitExceeded/);
  // later: the image is gone, its recorded snapshot is deleted, and only then is it forgotten
  t.ec2.snapshotFails.clear();
  const second = await deleteRetiredImages({ machines: MACHINES, machine: "cloud-engine", installation: HERE, record: t.record, deps: t.options.deps });
  assert.deepEqual(second.deleted, [{ image: "ami-0old0000001", place: "eu-north-1", snapshots: ["snap-0old1"] }]);
  assert.ok(!t.ec2.snapshots.has("snap-0old1"));
  assert.deepEqual(readRetiredImages(t.record), []);
});

test("a snapshot still in use right after its image is deregistered is asked again, for a minute", async () => {
  const t = setup();
  withOld(t);
  t.ec2.snapshotInUse.set("snap-0old1", 2);
  const built = await buildImage(t.options);
  assert.deepEqual(built.status === "built" && built.replaced, { image: "ami-0old0000001", deleted: true, snapshots: ["snap-0old1"] });
  assert.ok(!t.ec2.snapshots.has("snap-0old1"));
  assert.equal(t.awsCalls("delete-snapshot").filter((c) => c.includes("snap-0old1")).length, 3);
});

test("the image's id is said the moment AWS gives it, and an image whose first record fails is deleted, not lost", async () => {
  const t = setup();
  const logs: string[] = [];
  // the record cannot be read when the image is recorded (a hand edit, say)
  t.ec2.onCreateImage = () => writeFileSync(t.record, "{ not json");
  await assert.rejects(buildImage({ ...t.options, deps: { ...t.options.deps, log: (l) => void logs.push(l) } }), { code: "bad-images-file" });
  const id = t.awsCalls("deregister-image")[0]?.[4];
  assert.match(String(id), /^ami-0img/);
  assert.ok(logs.some((l) => l.includes(String(id)) && /made/.test(l)), "logged as soon as AWS named it");
  assert.equal(t.ec2.images.size, 0);
  assert.equal(t.ec2.snapshots.size, 0);
  assert.ok([...t.ec2.instances.values()].every((i) => i.state === "terminated"));
});

test("Ctrl-C during create-image waits for its answer, records the image, then deletes the builder", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  const order: string[] = [];
  const exits: number[] = [];
  const run: CommandRunner = async (program, args, options) => {
    if (args[1] === "create-image") {
      signals.emit("SIGINT", "SIGINT");
      await new Promise((r) => setTimeout(r, 30));
      const answer = await t.ec2.run(program, args, options);
      order.push("create-image answered");
      return answer;
    }
    if (args[1] === "terminate-instances") order.push("builder terminated");
    return t.ec2.run(program, args, options);
  };
  await assert.rejects(buildImage({ ...t.options, signals, exit: (c) => void exits.push(c), deps: { ...t.options.deps, run } }));
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(order.slice(0, 2), ["create-image answered", "builder terminated"]);
  assert.deepEqual(exits, [130]);
  // the image is never lost: deleted, or recorded to delete
  const [id] = t.awsCalls("create-image").length ? [...t.ec2.deregistered, ...t.ec2.images.keys()] : [];
  assert.ok(id, "an image was made");
  assert.ok(t.ec2.deregistered.has(id!) || readRetiredImages(t.record).some((r) => r.image === id));
});

test("a create-image whose answer is lost is found by its name", async () => {
  const t = setup();
  t.ec2.createImageTimeouts = 1;
  const built = await buildImage(t.options);
  assert.equal(built.status, "built");
  assert.equal(t.awsCalls("create-image").length, 1, "never made twice");
  assert.equal(built.status === "built" && built.record.image, [...t.ec2.images.keys()][0]);
});

test("the clean-up leaves alone an unfinished image whose build is still running (its builder's lease exists)", async () => {
  const t = setup();
  let cleanedDuring: Awaited<ReturnType<typeof deleteRetiredImages>> | undefined;
  // another process cleans up while this build waits for its image
  t.ec2.onCreateImage = () => undefined;
  const run: CommandRunner = async (program, args, options) => {
    if (args[1] === "wait" && args[2] === "image-available" && !cleanedDuring) {
      cleanedDuring = await deleteRetiredImages({ machines: MACHINES, machine: "cloud-engine", installation: HERE, record: t.record, deps: t.options.deps });
    }
    return t.ec2.run(program, args, options);
  };
  const built = await buildImage({ ...t.options, deps: { ...t.options.deps, run } });
  assert.equal(built.status, "built");
  assert.deepEqual(cleanedDuring!.deleted, []);
  assert.match(cleanedDuring!.kept[0]?.problem ?? "", /build may still be running.*lease/);
  assert.equal(t.awsCalls("deregister-image").length, 0);
  // once the builder is gone, an unfinished image left behind is deleted
  const [entry] = readRetiredImages(t.record);
  assert.equal(entry, undefined, "the finished image left the retired list");
});

test("this computer's installation id is made once, in the user's state directory, outside any library", () => {
  const home = mkdtempSync(path.join(tmpdir(), "home-"));
  const first = installationId({ env: {}, home });
  assert.match(first, /^[0-9a-f-]{36}$/);
  assert.equal(installationId({ env: {}, home }), first);
  assert.ok(existsSync(path.join(home, ".local", "state", "sergio", "installation")));
  const state = mkdtempSync(path.join(tmpdir(), "state-"));
  assert.notEqual(installationId({ env: { XDG_STATE_HOME: state }, home }), first);
  assert.ok(existsSync(path.join(state, "sergio", "installation")));
});

test("aws: an answer that is not a list of images does not say that one is gone", async () => {
  const image = { id: "ami-0img000001", place: "eu-north-1", snapshots: ["snap-0a1"] };
  const block = { provider: "aws", maxPerHour: 1 };
  const calls: string[] = [];
  const maker = (stdout: string) => awsImageMaker({ sleep: noSleep, run: async (_program, args) => (calls.push(args[1]!), { code: 0, stdout: args[1] === "describe-images" ? stdout : "", stderr: "" }) });
  for (const stdout of ["", "{}", "null", "<html>", '{"Images":null}', '{"Images":[', '{"Images":[],"NextToken":"more"}', '{"Images":[],"message":"try later"}', '{"Images":["ami"]}']) {
    await assert.rejects(maker(stdout).remove(block, image), /AWS did not say whether image ami-0img000001 exists/);
  }
  assert.ok(!calls.includes("delete-snapshot"));
  assert.deepEqual(await maker('{"Images":[]}').remove(block, image), { snapshots: ["snap-0a1"] });
});
