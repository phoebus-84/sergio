import { describe, it, beforeEach, afterEach } from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agentMode, agentModeFromSettings, agentModeOfEpisode, agentModeOfFiles } from "../src/agent-mode.mjs";

// The tests need a YAML parser only for these shapes; JSON is YAML.
const parse = (text) => JSON.parse(text);
const REF = { channel: "chan", series: "ser", episode: "ep" };

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agent-mode-"));
  mkdirSync(join(root, "chan", "series", "ser", "episodes", "ep"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const channelSettings = () => join(root, "chan", "settings.yaml");
const seriesSettings = () => join(root, "chan", "series", "ser", "settings.yaml");
const episodeSettings = () => join(root, "chan", "series", "ser", "episodes", "ep", "settings.yaml");
const write = (file, doc) => writeFileSync(file, typeof doc === "string" ? doc : JSON.stringify(doc));

describe("agentModeFromSettings", () => {
  it("reads the two modes", () => {
    assert.equal(agentModeFromSettings({ agent: { mode: "free" } }), "free");
    assert.equal(agentModeFromSettings({ agent: { mode: "guarded" } }), "guarded");
  });
  it("is null when the settings do not say", () => {
    assert.equal(agentModeFromSettings({ budget: {} }), null);
    assert.equal(agentModeFromSettings({ agent: {} }), null);
  });
  it("is invalid for anything else", () => {
    assert.equal(agentModeFromSettings({ agent: { mode: "FREE" } }), "invalid");
    assert.equal(agentModeFromSettings({ agent: "free" }), "invalid");
    assert.equal(agentModeFromSettings([]), "invalid");
  });
});

describe("agentMode", () => {
  it("is guarded when nothing declares it", () => {
    assert.deepEqual(agentMode(root, REF, parse), { mode: "guarded", from: null });
  });

  it("is the channel's when the series does not say", () => {
    write(channelSettings(), { agent: { mode: "free" } });
    write(seriesSettings(), "# nothing here\n");
    assert.deepEqual(agentMode(root, REF, parse), { mode: "free", from: channelSettings() });
  });

  it("is the series' before the channel's", () => {
    write(channelSettings(), { agent: { mode: "free" } });
    write(seriesSettings(), { agent: { mode: "guarded" } });
    assert.deepEqual(agentMode(root, REF, parse), { mode: "guarded", from: seriesSettings() });
  });

  it("never reads the episode's own settings, which the agent writes", () => {
    write(episodeSettings(), { agent: { mode: "free" } });
    assert.equal(agentMode(root, REF, parse).mode, "guarded");
  });

  it("is guarded when the nearest settings cannot be parsed, whatever the channel says", () => {
    write(channelSettings(), { agent: { mode: "free" } });
    write(seriesSettings(), "{ not yaml");
    assert.deepEqual(agentMode(root, REF, parse), { mode: "guarded", from: seriesSettings() });
  });

  it("is guarded when the mode is not one of the two", () => {
    write(channelSettings(), { agent: { mode: "anything-goes" } });
    assert.deepEqual(agentMode(root, REF, parse), { mode: "guarded", from: channelSettings() });
  });

  it("reads the same from an episode's directory", () => {
    const dir = join(root, "chan", "series", "ser", "episodes", "ep");
    assert.deepEqual(agentModeOfEpisode(dir, parse), { mode: "guarded", from: null });
    write(channelSettings(), { agent: { mode: "free" } });
    assert.deepEqual(agentModeOfEpisode(dir, parse), agentMode(root, REF, parse));
    assert.equal(agentModeOfEpisode(dir, parse).mode, "free");
  });

  it("reads a film's mode from the film, not from a scene or a shot", () => {
    mkdirSync(join(root, "film", "scenes", "one", "shots", "a"), { recursive: true });
    writeFileSync(join(root, "film", "film.yaml"), "title: a film\n");
    const shot = { channel: "film", series: "one", episode: "a" };
    write(join(root, "film", "scenes", "one", "settings.yaml"), { agent: { mode: "free" } });
    assert.equal(agentMode(root, shot, parse).mode, "guarded");
    write(join(root, "film", "settings.yaml"), { agent: { mode: "free" } });
    assert.deepEqual(agentMode(root, shot, parse), { mode: "free", from: join(root, "film", "settings.yaml") });
  });
});

describe("agentModeOfFiles", () => {
  it("reads as agentMode does, and with a text in place of a file says what the mode would be", () => {
    write(channelSettings(), { agent: { mode: "free" } });
    const files = [seriesSettings(), channelSettings()];
    assert.deepEqual(agentModeOfFiles(files, parse), agentMode(root, REF, parse));
    const instead = (file, text) => (f) => {
      if (f !== file) return readFileSync(f, "utf-8");
      if (text === null) throw Object.assign(new Error("gone"), { code: "ENOENT" });
      return text;
    };
    assert.equal(agentModeOfFiles(files, parse, instead(seriesSettings(), JSON.stringify({ agent: { mode: "guarded" } }))).mode, "guarded");
    assert.equal(agentModeOfFiles(files, parse, instead(channelSettings(), null)).mode, "guarded");
    assert.equal(agentModeOfFiles(files, parse, instead(channelSettings(), JSON.stringify({ budget: {} }))).mode, "guarded");
  });
});

it("is guarded where the settings are no regular file, by each way it is asked, and is answered", () => {
  for (const make of [(file) => execFileSync("mkfifo", [file]), (file) => symlinkSync("/dev/zero", file)]) {
    rmSync(channelSettings(), { force: true });
    make(channelSettings());
    // In a process of its own, which is ended if no answer comes: nothing here takes a part of that time.
    const asked = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { agentMode, agentModeOfEpisode, agentModeOfFiles } from ${JSON.stringify(new URL("../src/agent-mode.mjs", import.meta.url).href)};
      const [root, ref, episode, file] = process.argv.slice(1), parse = () => ({ agent: { mode: "free" } });
      const all = [() => agentMode(root, JSON.parse(ref), parse), () => agentModeOfEpisode(episode, parse), () => agentModeOfFiles([file], parse)];
      console.log(all.map((ask) => ask().mode).join(" "));
    `, root, JSON.stringify(REF), dirname(episodeSettings()), channelSettings()], { encoding: "utf-8", timeout: 20_000, killSignal: "SIGKILL" });
    assert.deepEqual([asked.signal, asked.stdout.trim()], [null, "guarded guarded guarded"], asked.stderr);
  }
});
