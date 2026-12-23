import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const bindingsDir = resolve(__dirname, "../bindings/ts");

function readBinding(name) {
  return readFileSync(resolve(bindingsDir, `${name}.ts`), "utf-8");
}

describe("TypeScript bindings", () => {
  it("generates one .ts file per schema", () => {
    const expected = [
      "asset", "capability-binding", "edit-timeline", "editorial-artifact",
      "error-envelope", "identity", "journal-event", "pipeline-manifest",
      "narration", "provider-job", "review-thread", "vocabulary", "workspace", "series-template",
      "library-answers", "agent-session", "gateway-event", "film-cut", "gateway-info", "film-units", "level-files", "production-answers", "tool-runs", "unit-space", "series-answers",
    ];
    for (const name of expected) {
      assert.ok(existsSync(resolve(bindingsDir, `${name}.ts`)), `Missing binding: ${name}.ts`);
    }
  });

  it("generates capability enum with image.generate", () => {
    const content = readBinding("vocabulary");
    assert.ok(content.includes('"image.generate"'), "vocabulary.ts should contain image.generate");
    assert.ok(content.includes('"speech.synthesize"'), "vocabulary.ts should contain speech.synthesize");
  });

  it("knows speech.align wherever a capability is named (avg-8hs.2)", () => {
    assert.ok(readBinding("vocabulary").includes('"speech.align"'), "vocabulary.ts should contain speech.align");
    // The others take the vocabulary's own type, so that no list of theirs falls behind it.
    for (const name of ["capability-binding", "provider-job"]) {
      assert.match(readBinding(name), /import type \{ Capability \} from "\.\/vocabulary\.js";/, name);
      assert.match(readBinding(name), /^\s*capability: Capability;$/m, name);
    }
  });

  it("generates journal event type with stage.started", () => {
    const content = readBinding("journal-event");
    assert.ok(content.includes('"stage.started"'), "journal-event.ts should contain stage.started");
    assert.ok(content.includes('"episode.created"'), "journal-event.ts should contain episode.created");
  });

  it("generates review message status with open, resolved, wont-fix", () => {
    const content = readBinding("review-thread");
    assert.ok(content.includes('"open"'), "review-thread.ts should contain open");
    assert.ok(content.includes('"resolved"'), "review-thread.ts should contain resolved");
    assert.ok(content.includes('"wont-fix"'), "review-thread.ts should contain wont-fix");
  });

  it("generates provider job status with submitted, completed, failed", () => {
    const content = readBinding("provider-job");
    assert.ok(content.includes('"submitted"'), "provider-job.ts should contain submitted");
    assert.ok(content.includes('"completed"'), "provider-job.ts should contain completed");
    assert.ok(content.includes('"failed"'), "provider-job.ts should contain failed");
    assert.ok(content.includes('"cancelled"'), "provider-job.ts should contain cancelled");
  });

  it("generates capability binding with in-proc and http transport", () => {
    const content = readBinding("capability-binding");
    assert.ok(content.includes('"in-proc"'), "capability-binding.ts should contain in-proc");
    assert.ok(content.includes('"http"'), "capability-binding.ts should contain http");
  });

  it("generates identity with ContentHash pattern", () => {
    const content = readBinding("identity");
    assert.ok(content.includes("ContentHash"), "identity.ts should contain ContentHash");
    assert.ok(content.includes("ChannelId"), "identity.ts should contain ChannelId");
    assert.ok(content.includes("Provenance"), "identity.ts should contain Provenance");
  });

  it("generates canonical narration manifests and legacy read compatibility", () => {
    const content = readBinding("narration");
    assert.ok(content.includes("NarrationSegment"));
    assert.ok(content.includes("SynthesisAttempt"));
    assert.ok(content.includes("SegmentQualityReport"));
    assert.ok(content.includes("NarrationManifest"));
    assert.ok(content.includes("LegacyNarrationSidecar"));
  });

  it("workspace has imports from identity", () => {
    const content = readBinding("workspace");
    assert.ok(content.includes("./identity"), "workspace.ts should import from identity");
  });

  it("generates the v1alpha2 edit timeline in its own directory", () => {
    const path = resolve(bindingsDir, "v1alpha2/edit-timeline.ts");
    assert.ok(existsSync(path), "Missing binding: v1alpha2/edit-timeline.ts");
    const content = readFileSync(path, "utf-8");
    assert.ok(content.includes('apiVersion: "studio.video/v1alpha2";'));
    assert.ok(content.includes("items: (VisualItem | AudioItem)[];"), "array of a union needs parentheses");
    assert.ok(content.includes("assets: Record<string, Asset>;"), "maps carry their value type");
  });

  it("generates word timing with speech spans as tuples", () => {
    const content = readBinding("word-timing");
    assert.ok(content.includes("export interface WordTiming {"));
    assert.ok(content.includes("export type SpeechSpan = [Seconds, Seconds];"), "prefixItems become a TS tuple");
  });

  it("generates the cue grammar as a union", () => {
    const content = readBinding("cue");
    assert.ok(content.includes("export type Cue = WordPattern | number | WordCue | LineCue | TakeCue | MarkCue;"));
  });

  it("generates series templates, pinned episode specs and golden references", () => {
    const content = readBinding("series-template");
    for (const name of ["SeriesTemplate", "TemplatePin", "EpisodeSpec", "SeriesReference"]) {
      assert.ok(content.includes(`export interface ${name} {`));
    }
    assert.ok(content.includes("approval: GateReview;"));
    assert.ok(content.includes('from "./gate-review.js"'));
  });

  it("generates the narration takes contract", () => {
    const content = readBinding("narration-takes");
    assert.ok(content.includes("export interface NarrationTakes {"));
    assert.ok(content.includes("holds?: Hold[];"));
  });

  it("generates the gateway's answers about the library, a film's format, a unit's approach in force and how a missing unit is refused included (ADR-0063, #200, #300)", () => {
    const content = readBinding("library-answers");
    for (const name of ["ChannelSummary", "SeriesSummary", "EpisodeSummary", "EpisodeDetail", "FilmSummary", "FilmTree", "SceneNode", "ShotNode"]) {
      assert.ok(content.includes(`export interface ${name} {`), name);
    }
    assert.ok(content.includes("export type EpisodeDetailAnswer = EpisodeDetail;"));
    assert.ok(content.includes("export type LibraryRefusal = GatewayError & {"));
    assert.ok(content.includes("export type UnitManifest = Record<string, unknown> | null;"));
    assert.ok(content.includes('import type { FilmFormat, PictureApproach, VoiceSource, SoundSource } from "./film.js";'));
    assert.ok(content.includes("export interface ApproachInForce {"));
    assert.ok(content.includes("export interface SoundInForce {"));
    assert.ok(readBinding("film").includes("export interface Approach {"));
  });

  it("generates the gateway's one HTTP error, which each family's refusal narrows (ADR-0079, #186)", () => {
    const content = readBinding("gateway-error");
    assert.ok(content.includes("export interface GatewayError {"));
    assert.ok(content.includes("retryable?: boolean;"));
    assert.ok(readBinding("film-units").includes("export type FilmRefusal = GatewayError & {"));
    assert.ok(readBinding("journal-answers").includes("export type JournalRefusal = GatewayError & {"));
  });

  it("generates a unit's session with the agent: each kind of entry, and the two answers a message can have (ADR-0064)", () => {
    const content = readBinding("agent-session");
    for (const name of ["PersonEntry", "TurnStartEntry", "AgentTextEntry", "ToolEntry", "ToolEndEntry", "TurnEndEntry", "AgentSessionPage", "AgentMessage", "HandedOver", "NotHandedOver", "AgentStopAnswer"]) {
      assert.ok(content.includes(`export interface ${name} {`), name);
    }
    assert.ok(content.includes("export type AgentEntry = PersonEntry | TurnStartEntry | AgentTextEntry | ToolEntry | ToolEndEntry | TurnEndEntry;"));
    assert.ok(content.includes("export type AgentMessageAnswer = HandedOver | NotHandedOver;"));
    assert.ok(content.includes("earlier: EntryId | null;"));
  });

  it("imports into a binding the definitions its schema's $refs name in other schemas, each once and no more", () => {
    const schemasDir = resolve(__dirname, "../schemas/v1alpha1");
    for (const file of readdirSync(schemasDir).filter((f) => f.endsWith(".schema.json"))) {
      const name = file.replace(".schema.json", "");
      const schema = JSON.parse(readFileSync(resolve(schemasDir, file), "utf-8"));
      const named = new Map();
      (function walk(node) {
        if (Array.isArray(node)) return node.forEach(walk);
        if (!node || typeof node !== "object") return;
        if (typeof node.$ref === "string") {
          const [target, pointer = ""] = node.$ref.split("#");
          if (target && pointer.startsWith("/$defs/")) {
            const ext = basename(target).replace(".schema.json", "");
            if (!named.has(ext)) named.set(ext, new Set());
            named.get(ext).add(pointer.slice("/$defs/".length));
          }
        }
        Object.values(node).forEach(walk);
      })(schema);
      const imported = new Map();
      const seen = [];
      for (const match of readBinding(name).matchAll(/^import type \{ ([^}]+) \} from "\.\/([^"]+)\.js";$/gm)) {
        const names = match[1].split(", ");
        seen.push(...names);
        imported.set(match[2], new Set(names));
      }
      assert.equal(new Set(seen).size, seen.length, `${name}.ts imports a name twice: ${seen.join(", ")}`);
      assert.deepEqual(
        Object.fromEntries([...imported].map(([k, v]) => [k, [...v].sort()])),
        Object.fromEntries([...named].map(([k, v]) => [k, [...v].sort()])),
        `${name}.ts imports what its schema's $refs name`,
      );
    }
  });
});
