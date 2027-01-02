// ---------------------------------------------------------------------------
// Characters on a set, filmed
// ---------------------------------------------------------------------------
// `pva_rig_shot` films one character on an empty stage. `pva_stage_shot` is
// the picture with more than one thing in it: several characters, each a
// role of the cast or a rig of the episode, standing on marks, turned to
// each other, each doing one thing after another — and, when a set is
// named, in a place. A set is a film location's 3D set (a .glb, ADR-0057), a
// .glb of the episode, or a .blend of the episode, made as any Blender
// scene is; an object in it named `mark.<name>` is a place by that name.
//
// Free. Blender runs where the library's machines file prefers (prefer.blender,
// ADR-0056), else here; `machine` names the place. Nothing a caller wrote is run: the
// staging is described, not scripted, and the set's own Python stays off.
// What a look at one frame does not show is measured and said: whether each
// character was in the picture, whether the set hid it, whether two came to
// stand in one place, whether a body was moved faster than its feet step,
// whether a part of a body passed into another (a hand into the head) or
// through a thing of the set, and how near a hand came to what it reached
// for. A character that plays no clip stands with its arms beside it; one
// that walks goes round what stands in its way.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { RIG_SHOT_DEFAULTS, RIG_SHOT_LIMITS, SHOT_CAMERAS, type ShotCamera } from "@av/blender/rig-shot";
import { RIG_FACINGS, type RigFacing } from "@av/blender/rig-sheet";
import {
  STAGE_FRAMINGS, STAGE_LIMBS, STAGE_PARTS, STAGE_SHOT_LIMITS, stageSettings, stageShot,
  type StageAct, type StageFraming, type StageLimb, type StagePart, type StagePlace, type StagePlayer, type StageShotReport, type StageShotRequest,
} from "@av/blender/stage-shot";
import { channelPath, episodePath, projectKind } from "@studio/contracts/src/layout.mjs";
import { setMesh } from "./location-tools.js";
import { CLIP_NAME, playedBy, resolveRig } from "./rig-source.js";
import { THROUGH_MARK, throughText } from "./rig-sheet-tools.js";
import { guardEpisodePath, guardPath } from "./trust-guards.js";
import { blenderApprovalAnswer, blenderKey, MACHINE_PARAM, placeBlender, placeLines, runBlenderAt } from "./blender-place.js";
import { APPROVED_USD_PARAM } from "./rented.js";
import { stageShotFrames } from "./shot-frames.js";
import { faceOf, feelingAfter, lineOf, noFace, restOf, speechTrack, syncOf, syncWords, turnedWords, type Line } from "./face-shots.js";
import { needsFfmpeg } from "./media-programs.js";
import { restFrame } from "@av/face";
import { jsonText, putInUnit, type Output, withStaging } from "./unit-writes.js";
import { needHeldSync } from "@studio/contracts/src/held-files.mjs";

export const STAGE_SHOT_TOOL = "pva_stage_shot";

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const XY = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const fileSha = (path: string, shown: string) => sha256(needHeldSync("media", path, shown));

/** A place as it is asked for: a mark's name, or "x, y" in metres. */
export function placeOf(text: string): StagePlace {
  const xy = XY.exec(text);
  return xy ? [Number(xy[1]), Number(xy[2])] : text.trim();
}

const metres = (value: number) => `${Number(value.toFixed(2))} m`;
const secs = (value: number) => `${Number(value.toFixed(2))}s`;
const share = (value: number) => `${Math.round(value * 100)}%`;
const placed = (place: readonly number[]) => `${Number(place[0]!.toFixed(2))}, ${Number(place[1]!.toFixed(2))}`;

/** A body moved this much faster or slower than its clip walks is said to slide. */
export const SLIDE_SLACK = 0.15;
/** A hand further than this share of the body's height from what it reached for did not touch it. */
export const TOUCH_SLACK = 0.02;

const cm = (value: number) => `${Math.max(1, Math.round(value * 100))} cm`;

export interface StagedPlayer {
  name: string;
  /** How its place was asked for, at the start and in each act: a mark's name is said by name. */
  at?: string;
  does: { clip?: string; to?: string; towards?: string; turn?: number; says?: string }[];
  who: string;
}

/** What was filmed and what was measured, as lines the agent reads before it looks at the film. */
export function describeStageShot(report: StageShotReport, staged: readonly StagedPlayer[], file: string, megabytes: number, setShown: string | null): string[] {
  const lines = [`✅ ${file} — ${secs(report.seconds)}, ${report.width}×${report.height} at ${report.fps} fps, ${megabytes.toFixed(1)}MB, no sound`];
  // A model of a place has no marks: where it lies on the stage is what a place in metres is chosen from.
  const box = report.setBounds;
  const lies = box ? ` (a model of a place: it fills x ${box.min[0]} to ${box.max[0]}, y ${box.min[1]} to ${box.max[1]}, z ${box.min[2]} to ${box.max[2]} m on the stage)` : null;
  const camera = report.camera.kind === "set"
    ? "the set's own camera"
    : `camera ${report.camera.view}, ${report.camera.framing}, on ${report.camera.on?.join(" and ") ?? (report.players.length > 1 ? "everyone" : report.players[0]!.name)}, ${report.camera.follow ? "going with them" : "staying where it is"}`;
  lines.push(`   ${setShown ? `on the set ${setShown}${lies ?? (report.marks.length ? ` (marks: ${report.marks.join(", ")})` : " (it has no marks)")}` : "on an empty stage"}; ${camera}`);
  const warnings: string[] = [];
  report.players.forEach((player, index) => {
    const asked = staged[index]!;
    const did = player.does.map((act, number) => {
      const how = asked.does[number] ?? {};
      const clip = how.clip ? `plays ${how.clip}` : null;
      if (act.to) {
        const way = `goes to ${how.to && !XY.test(how.to) ? how.to : placed(act.to)}${act.round?.length ? ` round ${act.round.join(" and ")}` : ""}${how.clip ? ` playing ${how.clip}` : ""}, ${metres(act.metres ?? 0)} in ${secs(act.seconds)}${touchText(player.name, player.tall, act, warnings)}`;
        if (act.pace !== undefined && act.speed !== undefined && act.pace > 0) {
          const off = act.speed / act.pace - 1;
          if (Math.abs(off) > SLIDE_SLACK) {
            warnings.push(`   ⚠️ ${player.name} is moved at ${Number(act.speed.toFixed(2))} m/s on its way to ${how.to && !XY.test(how.to) ? how.to : placed(act.to)} and its clip walks at ${Number(act.pace.toFixed(2))}: its feet will slide. Leave \`seconds\` out of that act and it goes at its clip's pace`);
            return way;
          }
          return `${way} at its clip's pace (${Number(act.pace.toFixed(2))} m/s)`;
        }
        return way;
      }
      const turns = how.towards ? `turns to ${how.towards}` : how.turn !== undefined ? `turns to ${how.turn}°` : null;
      const touch = touchText(player.name, player.tall, act, warnings);
      if (how.says) return `says "${how.says}" (${secs(act.seconds)})${turns ? `, ${turns.replace("turns", "turned")}` : ""}${touch}`;
      if (clip) return `${clip} for ${secs(act.seconds)}${turns ? `, ${turns.replace("turns", "turned")}` : ""}${touch}`;
      if (touch) return `${touch.slice(2)}${turns ? `, ${turns.replace("turns", "turned")}` : ""} (${secs(act.seconds)})`;
      return turns ? `${turns} (${secs(act.seconds)})` : `waits ${secs(act.seconds)}`;
    });
    lines.push(
      `   ${player.name} (${asked.who}), ${metres(player.tall)} tall, at ${asked.at && !XY.test(asked.at) ? asked.at : placed(player.at)}` +
        (did.length ? `: ${did.join("; then ")}` : player.skeleton ? ": stands" : ": stands (it has no skeleton)"),
    );
    if (player.inFrame < 0.995) {
      warnings.push(player.inFrame === 0 ? `   ⚠️ ${player.name} is never in the picture` : `   ⚠️ ${player.name} is in the picture for ${share(player.inFrame)} of the shot`);
    }
    if (player.hidden > 0.005) warnings.push(`   ⚠️ ${player.name} is behind something of the set for ${share(player.hidden)} of the shot`);
    const hangs = Object.values(player.standing ?? {});
    if (hangs.some((degrees) => degrees > -75)) {
      lines.push(`   ${player.name} stands with its arms ${hangs.length > 1 && hangs[0] !== hangs[1] ? `at ${hangs.join("° and ")}°` : `at ${hangs[0]}°`} below the horizontal when it plays nothing: lower, a hand would pass into its body`);
    }
    for (const through of player.through ?? []) {
      const deep = through.depth / Math.max(player.tall, 1e-6) >= THROUGH_MARK;
      const text = throughText({ ...through, depth: through.depth / Math.max(player.tall, 1e-6) }, `${Math.max(1, Math.round(through.depth * 100))} cm`);
      (deep ? warnings : lines).push(`   ${deep ? "⚠️ " : ""}${player.name}: ${text}, deepest at ${secs(through.at)}`);
    }
    for (const inside of player.inSet ?? []) {
      const deep = inside.depth / Math.max(player.tall, 1e-6) >= THROUGH_MARK;
      (deep ? warnings : lines).push(`   ${deep ? "⚠️ " : ""}${player.name} passes ${cm(inside.depth)} through ${inside.thing} of the set, from ${secs(inside.from)} for ${secs(inside.seconds)}, deepest at ${secs(inside.at)}`);
    }
  });
  for (const pair of report.tooClose) warnings.push(`   ⚠️ ${pair.players[0]} and ${pair.players[1]} stand in the same place from ${secs(pair.from)}: one passes through the other`);
  for (const thing of report.carried ?? []) {
    lines.push(`   ${thing.object} is in ${thing.by}'s ${thing.with} from ${secs(thing.from)} ${thing.until === null ? "to the end of the shot" : `until ${secs(thing.until)}`}${thing.left ? `, and is left at ${thing.left.map((v) => Number(v.toFixed(2))).join(", ")}` : ""}`);
  }
  lines.push(...warnings, ...report.notes.map((note) => `   ${note}`));
  lines.push("   look at it before it is used (pva_inspect_media): what is measured is where each body's chest is, whether a part of a body passes into another of it or through the set, and how near the middle of a hand came to what it reached for. Fingers that do not close on what they hold, a hand in someone else's body, a look that misses the other's face, a light that flatters nobody are seen, not measured");
  return lines;
}

/** What an act touched, as words after what else it did; what it missed goes among the warnings. */
function touchText(name: string, tall: number, act: StageShotReport["players"][number]["does"][number], warnings: string[]): string {
  const slack = Math.max(tall, 1e-6) * TOUCH_SLACK;
  const reachable = (touch: { far: number; long: number }) =>
    touch.far > touch.long
      ? `it was ${metres(touch.far)} from where the limb starts, which is ${metres(touch.long)} long: bring the two nearer`
      : `though it was within reach (${metres(touch.far)} away, the limb ${metres(touch.long)} long): look at the frames`;
  if (act.reach) {
    const reach = act.reach;
    if (reach.from === null || reach.from === undefined || reach.seconds <= 0) {
      warnings.push(`   ⚠️ ${name}'s ${reach.with} never got to ${reach.for}: the shot ended first. Give the shot or the act more seconds`);
      return `, reaching for ${reach.for} with its ${reach.with}`;
    }
    if (reach.gap > slack) warnings.push(`   ⚠️ ${name}'s ${reach.with} stays ${cm(reach.gap)} from ${reach.for}: ${reachable(reach)}`);
    return `, its ${reach.with} on ${reach.for} from ${secs(reach.from)} for ${secs(reach.seconds)}`;
  }
  if (act.take) {
    const take = act.take;
    if (take.at === null || take.at === undefined) {
      warnings.push(`   ⚠️ ${name} never took ${take.object}: the shot ended first`);
      return `, going for ${take.object} with its ${take.with}`;
    }
    if (!take.taken) {
      warnings.push(`   ⚠️ ${name} did not take ${take.object}: its ${take.with} stayed ${cm(take.gap)} from it, and it was left where it was: ${reachable(take)}`);
      return `, goes for ${take.object} with its ${take.with} at ${secs(take.at)}`;
    }
    if (take.gap > slack) warnings.push(`   ⚠️ ${name}'s ${take.with} was ${cm(take.gap)} from ${take.object} when it took it, and carries it that far from the hand: ${reachable(take)}`);
    return `, takes ${take.object} in its ${take.with} at ${secs(take.at)}`;
  }
  if (act.put) {
    const put = act.put;
    if (put.at === null || put.at === undefined) {
      warnings.push(`   ⚠️ ${name} never put ${put.object} down: the shot ended first`);
      return `, putting ${put.object} down`;
    }
    if (!put.put) {
      warnings.push(`   ⚠️ ${name} had no ${put.object} to put down at ${secs(put.at)}: it never took it`);
      return `, has no ${put.object} to put down`;
    }
    if (put.gap > slack) warnings.push(`   ⚠️ ${put.object} was left ${cm(put.gap)} from where ${name} was to put it: its ${put.with} does not reach there from where it stands`);
    return `, puts ${put.object} down at ${secs(put.at)}`;
  }
  return "";
}

export function registerStageShotTools(pi: ExtensionAPI): void {
  const LIBRARY_ROOT = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");

  const TURN = {
    turn: Type.Optional(Type.Number({ minimum: -360, maximum: 360, description: "Turn to face, in degrees: 0 the audience, 90 the right of the picture, -90 the left, 180 away" })),
    towards: Type.Optional(Type.String({ description: "Turn to face another player, by name: it keeps facing where that player goes" })),
  };

  const LIMB = StringEnum(STAGE_LIMBS as unknown as [StageLimb, ...StageLimb[]], { description: "What reaches. Only a two-legged body's hands and feet do" });

  pi.registerTool({
    name: STAGE_SHOT_TOOL,
    label: "Film Characters on a Set",
    description:
      "Film several rigged characters in one picture, on a set or on an empty stage: a clip of video in the episode, with no sound. Local (Blender and FFmpeg), free, repeatable. " +
      "Each player is a `role` of the series' cast (its released rig, read back against its record) or a rig of the episode (`rigPath`). It starts `at` a place, turned as its mark is or as `turn`/`towards` say, and `does` one thing after another: " +
      "play a `clip` (once, `loops` times, or for `seconds`); go `to` a place while a clip plays, facing the way; turn; wait `seconds`. The last act may go on for as long as the shot (`loops: 0`). " +
      "A way goes round what stands in it — a thing of the set, a player who goes nowhere in the shot — and steps onto what is no higher than a kerb or a stair; with no way round, the shot is refused and what stands there is named. " +
      "An act may also touch: `reach` brings a hand or a foot to a mark of the set, to the nearest of a thing of the set (an object, by its name) or to a part of another player, and keeps it there while the act lasts, over what the clip does; the same reach in the next act stays on, so two can walk hand in hand. " +
      "`take` brings a hand to a thing of the set, which then goes where the hand goes, through every act that follows; one player takes it from another's hand; `put` puts it down on a mark or on the floor at \"x, y\", where it stays. An arm is as long as it is: stand the player within reach, and read how near the hand came. A hand that stays more than a twentieth of the body's height from a thing does not take it. " +
      "A walk takes as long as its clip's own pace says — the pace is read from the foot that carries the body — unless `seconds` is given; a body moved faster or slower than that slides, and the tool says so. " +
      "A place is a mark of the set by name, or \"x, y\" in metres on the floor as seen from the front: x to the right, y away from the audience. " +
      "`set` is a .blend of the episode (pva_blender_create_scene), in metres, z up, its front towards -y: an object named mark.<name> is a place called <name>, turned the way its -y points; a place in metres stands on the set's floor there. " +
      "`locationSet` names in its place a location's 3D set (pva_location_mesh), of the film, or of a place that the episode's series sees (pva_places): a .glb, as is a `set` ending in .glb. A .glb is only a mesh: the stage lights it, it has no marks, and its size and origin are its maker's — " +
      "`setScale` (metres to one of its units), `setTurn` and `setMove` put it right, and the report says the box it then fills, to choose places in. " +
      "A .blend brings its light and its world; `setCamera: true` films with the set's own camera. Otherwise the camera is asked for in words — `view` front, three-quarter, side or back, seen from the audience; `framing` wide, full, medium or close; `on` the players it is about — and goes with them unless `follow` is false. " +
      "A two-legged character that plays no clip — before its first, between two, after its last — stands with its arms beside it, not in its rig's rest pose. " +
      "It reports for each player the share of the shot it was in the picture and the share the set hid it, pairs that came to stand in one place, a part of a body that went into another of it (a hand into the head) or through a thing of the set, how deep and when, and for each reach, take and put how far the middle of the hand stayed from where it was to be. " +
      "Release each character at its own height first (pva_release_model): two in one picture are in proportion only then. Saves assets/video/<shotId>.mp4 and <shotId>.provenance.json. Look at the result before it is used: pva_inspect_media.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      shotId: Type.String({ description: "Safe name (letters, digits, _ and -) for the clip of video" }),
      set: Type.Optional(Type.String({ description: "The set, episode-relative: a .blend made with pva_blender_create_scene, or a .glb of a place. Without it and locationSet, an empty stage of one colour with a floor" })),
      locationSet: Type.Optional(Type.Object({
        location: Type.String({ description: "The location's slug, or the place's id" }),
        set: Type.String({ description: "The set's name: locations/<location>/sets/<set>/" }),
        mesh: Type.Optional(Type.String({ description: "Which mesh of the set. Default: refined when it has one, else draft" })),
      }, { description: "In place of set: a location's 3D set (pva_location_mesh), of the film that channel is, or of a place of the channel or of the series" })),
      setScale: Type.Optional(Type.Number({ minimum: STAGE_SHOT_LIMITS.setScale[0], maximum: STAGE_SHOT_LIMITS.setScale[1], description: "For a .glb set: metres to one of its units. Default 1" })),
      setTurn: Type.Optional(Type.Number({ minimum: -360, maximum: 360, description: "For a .glb set: degrees about the vertical. Default 0" })),
      setMove: Type.Optional(Type.String({ description: "For a .glb set: where its origin goes on the stage, \"x, y, z\" in metres (z up). Default 0, 0, 0" })),
      players: Type.Array(Type.Object({
        name: Type.Optional(Type.String({ description: "How the player is called in towards, on and the report. Default: its role, or its rig's file name" })),
        role: Type.Optional(Type.String({ description: "A role of the series' cast, or in a film of the scene's and then the film's (pva_cast): the released form the role pins" })),
        rigPath: Type.Optional(Type.String({ description: "In place of role: a rig of the episode, assets/models/<rigId>.glb" })),
        faces: Type.Optional(StringEnum(RIG_FACINGS as unknown as [RigFacing, ...RigFacing[]], { description: "For a rigPath: which way the body faces in its file. Default +z. A released one faces +z" })),
        at: Type.Optional(Type.String({ description: "Where it starts: a mark's name, or \"x, y\" in metres. Default the middle of the stage" })),
        ...TURN,
        face: Type.Optional(Type.String({ description: "For a rigPath: the face made on its rig with pva_make_face, artifacts/face/<name>. A role wears the face released with its rig" })),
        does: Type.Optional(Type.Array(Type.Object({
          clip: Type.Optional(Type.String({ description: "One of the player's clips, by name: an action of the role's form, or the <name> of <rig>.clip.<name>.glb" })),
          loops: Type.Optional(Type.Integer({ minimum: 0, maximum: RIG_SHOT_LIMITS.loops, description: "How many times the clip is played. Default 1. 0, on the last act only: for as long as the shot lasts" })),
          seconds: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: RIG_SHOT_LIMITS.seconds, description: "How long the act takes. Default: the clip times loops; on the way to a place, as long as the clip's pace takes" })),
          to: Type.Optional(Type.String({ description: "Go there while the clip plays, facing the way and round what stands in it: a mark's name, or \"x, y\" in metres" })),
          ...TURN,
          reach: Type.Optional(Type.Object({
            with: LIMB,
            mark: Type.Optional(Type.String({ description: "Reach for a mark of the set, at its own height: an empty named mark.<name> put where the hand goes (a door's handle, a rail)" })),
            object: Type.Optional(Type.String({ description: "Or for a thing of the set, by its object's name: the place on its surface nearest the shoulder" })),
            player: Type.Optional(Type.String({ description: "Or for another player, by name, with `part`" })),
            part: Type.Optional(StringEnum(STAGE_PARTS as unknown as [StagePart, ...StagePart[]], { description: "What of that player: a hand or a foot (two hands that reach for each other meet between the two), a shoulder (the hand lies on top of it), or the nearest of its head, body, an upper arm or a leg" })),
            after: Type.Optional(Type.Number({ minimum: 0, maximum: RIG_SHOT_LIMITS.seconds, description: "Seconds into the act at which it starts. Default 0" })),
            seconds: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: RIG_SHOT_LIMITS.seconds, description: "How long, the coming (0.4 s) and the going among it. Default: until the act ends, and 1.5 s in an act with nothing else" })),
          }, { description: "Bring a hand or a foot to something and keep it there while the act lasts. One of mark, object and player. One of reach, take and put in an act" })),
          take: Type.Optional(Type.Object({
            object: Type.String({ description: "A thing of the set, by its object's name. What hangs from it in the set goes with it" }),
            with: LIMB,
            after: Type.Optional(Type.Number({ minimum: 0, maximum: RIG_SHOT_LIMITS.seconds, description: "Seconds into the act at which the hand starts for it. Default 0. It has it 0.4 s later" })),
          }, { description: "Take a thing of the set in a hand: it goes where the hand goes from then on, until it is put down or another player takes it" })),
          put: Type.Optional(Type.Object({
            object: Type.String({ description: "The thing this player has in a hand" }),
            at: Type.String({ description: "Where it is put, by its lowest point: a mark's name (at the mark's height: a table top), or \"x, y\" on the floor" }),
            after: Type.Optional(Type.Number({ minimum: 0, maximum: RIG_SHOT_LIMITS.seconds, description: "Seconds into the act at which the hand starts for the place. Default 0" })),
          }, { description: "Put down what it has in a hand: it stays where it is put" })),
          says: Type.Optional(Type.String({ description: "A take it says in this act (its id in takes.json, aligned): its face moves with it and the act lasts as long. Needs a face" })),
          feels: Type.Optional(Type.String({ description: "Its feeling from this act on: \"happy\" or \"happy:0.8\"; with `says`, over the line: \"happy@0,asking@1.6\". Needs a face" })),
          looks: Type.Optional(Type.String({ description: "Where its eyes look from this act on: camera, a direction (left, up-left…), or another player by name — the head turns for what the eyes cannot reach. Needs a face" })),
        }), { maxItems: STAGE_SHOT_LIMITS.acts, description: "What it does, one thing after another. Without it, it stands" })),
      }), { minItems: 1, maxItems: STAGE_SHOT_LIMITS.players, description: "Who is in the picture" }),
      setCamera: Type.Optional(Type.Boolean({ default: false, description: "Film with the set's own camera, as the set moves it. Then view, framing, on and follow are not used" })),
      view: Type.Optional(StringEnum(SHOT_CAMERAS as unknown as [ShotCamera, ...ShotCamera[]], { default: RIG_SHOT_DEFAULTS.camera, description: "Where the camera stands, seen from the audience's side of the stage" })),
      framing: Type.Optional(StringEnum(STAGE_FRAMINGS as unknown as [StageFraming, ...StageFraming[]], { description: "wide: everyone with air around them. full, medium (waist up), close (head and shoulders): of the tallest it is on, each head held whole. Default wide, or full for one player" })),
      on: Type.Optional(Type.Array(Type.String(), { description: "The players the camera is about, by name. Default: all of them" })),
      follow: Type.Optional(Type.Boolean({ default: true, description: "The camera goes with the players it is on. false: it stays, and holds everywhere they go" })),
      seconds: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: RIG_SHOT_LIMITS.seconds, description: "How long. Default: until the last player has done all it does" })),
      width: Type.Optional(Type.Integer({ minimum: RIG_SHOT_LIMITS.side[0], maximum: RIG_SHOT_LIMITS.side[1], description: `Even. Default ${RIG_SHOT_DEFAULTS.width}` })),
      height: Type.Optional(Type.Integer({ minimum: RIG_SHOT_LIMITS.side[0], maximum: RIG_SHOT_LIMITS.side[1], description: `Even. Default ${RIG_SHOT_DEFAULTS.height}` })),
      fps: Type.Optional(Type.Integer({ minimum: RIG_SHOT_LIMITS.fps[0], maximum: RIG_SHOT_LIMITS.fps[1], description: "Default: the set's own, or 24 on an empty stage. Use the film's" })),
      background: Type.Optional(Type.String({ description: `An empty stage's colour, as #rrggbb. Default ${RIG_SHOT_DEFAULTS.background}. A set has its own world` })),
      ground: Type.Optional(Type.Boolean({ default: true, description: "On an empty stage, a floor that takes the shadows" })),
      overwrite: Type.Optional(Type.Boolean({ default: false, description: "Replace an existing clip of video of this shotId" })),
      machine: MACHINE_PARAM,
      approvedUsd: APPROVED_USD_PARAM,
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      if (!SAFE_NAME.test(params.shotId)) throw new Error("shotId must contain only letters, numbers, underscores and hyphens (max 64)");
      const dir = episodePath(LIBRARY_ROOT, params.channel, params.series, params.episode);
      let setFull: string | undefined;
      /** The set as it is shown and recorded: episode-relative, or film-relative for a location's. */
      let setShown: string | undefined;
      /** The channel, or the series, whose place it is a set of. */
      let setOf: string | undefined;
      if (params.set !== undefined && params.locationSet !== undefined) throw new Error("give set or locationSet, not both");
      if (params.set !== undefined) {
        const guard = await guardEpisodePath(LIBRARY_ROOT, params.channel, params.series, params.episode, params.set);
        if (!guard.allowed) throw new Error(guard.reason ?? `Set path rejected: ${params.set}`);
        setFull = guard.resolved!;
        setShown = params.set;
        if (!existsSync(setFull) || !statSync(setFull).isFile()) throw new Error(`Set not found: ${params.set}`);
        if (!/\.(blend|glb)$/i.test(setFull)) throw new Error(`a set is a .blend file or a .glb of a place: ${params.set}. Make a .blend with pva_blender_create_scene, or a location's set with pva_location_mesh`);
      }
      if (params.locationSet !== undefined) {
        const { location, set } = params.locationSet;
        if (![location, set, params.locationSet.mesh ?? "draft"].every((name) => SAFE_NAME.test(name))) throw new Error("locationSet: location, set and mesh are names in letters, digits, underscores and hyphens");
      }
      if (params.locationSet !== undefined && projectKind(LIBRARY_ROOT, params.channel) !== "film") {
        // The place the episode sees by that id: its series' own, or its channel's (ADR-0137).
        const { file, shown, of } = await setMesh(LIBRARY_ROOT, params, params.locationSet);
        [setFull, setShown, setOf] = [file, shown, of];
      } else if (params.locationSet !== undefined) {
        const { location, set } = params.locationSet;
        const filmDir = channelPath(LIBRARY_ROOT, params.channel);
        const setDir = join("locations", location, "sets", set);
        const mesh = params.locationSet.mesh ?? (existsSync(join(filmDir, setDir, "refined.glb")) ? "refined" : "draft");
        setShown = join(setDir, `${mesh}.glb`);
        const guard = await guardPath(filmDir, setShown);
        if (!guard.allowed) throw new Error(guard.reason ?? `Set path rejected: ${setShown}`);
        setFull = guard.resolved!;
        if (!existsSync(setFull) || !statSync(setFull).isFile()) throw new Error(`the film has no ${setShown}: make the set's mesh with pva_location_mesh { film: "${params.channel}", location: "${location}", set: "${set}" }`);
      }
      const modelSet = setFull !== undefined && /\.glb$/i.test(setFull);
      if (!modelSet && (params.setScale !== undefined || params.setTurn !== undefined || params.setMove !== undefined)) {
        throw new Error("setScale, setTurn and setMove put a .glb set on the stage: a .blend is placed by whoever made it, and an empty stage has nothing to place");
      }
      let setMove: [number, number, number] | undefined;
      if (params.setMove !== undefined) {
        const parts = params.setMove.split(",").map((part) => Number(part.trim()));
        if (parts.length !== 3 || !parts.every(Number.isFinite)) throw new Error('setMove is "x, y, z" in metres');
        setMove = parts as [number, number, number];
      }
      const setPlacement = modelSet && (params.setScale !== undefined || params.setTurn !== undefined || setMove !== undefined)
        ? { ...(params.setScale !== undefined ? { scale: params.setScale } : {}), ...(params.setTurn !== undefined ? { turn: params.setTurn } : {}), ...(setMove ? { move: setMove } : {}) }
        : undefined;
      if (params.setCamera && (params.view !== undefined || params.framing !== undefined || params.on !== undefined || params.follow !== undefined)) {
        throw new Error("the set's own camera is not asked for in words: leave view, framing, on and follow out, or setCamera");
      }

      // A line is drawn at the shot's frame rate: a .blend set has its own, which only Blender reads.
      const speaking = params.players.some((player) => (player.does ?? []).some((act) => act.says !== undefined));
      if (speaking && params.fps === undefined && setFull !== undefined && /\.blend$/i.test(setFull)) throw new Error("a line on a set is drawn at the film's frame rate: give `fps`");
      const fps = params.fps ?? 24;
      const lines: { player: number; act: number; name: string; line: Line; holdsTo?: number }[] = [];
      // Who is in the picture: each player's body and the clips it is asked for.
      const players: StagePlayer[] = [];
      const staged: StagedPlayer[] = [];
      const kept: Record<string, unknown>[] = [];
      for (const [index, player] of params.players.entries()) {
        const rig = await resolveRig(LIBRARY_ROOT, params, { role: player.role, rigPath: player.rigPath }, { statue: true });
        const name = player.name ?? player.role ?? basename(player.rigPath!).replace(/\.glb$/i, "");
        if (!SAFE_NAME.test(name)) throw new Error(`player ${index + 1}: give it a name in letters, digits, underscores and hyphens (${name} is not one)`);
        if (rig.stood && player.faces !== undefined && player.faces !== "+z") throw new Error(`${name}: a released rig faces +z: leave \`faces\` out`);
        const face = await faceOf(LIBRARY_ROOT, params, dir, rig, player.face);
        if (!face && (player.does ?? []).some((act) => act.says !== undefined || act.feels !== undefined || act.looks !== undefined)) throw noFace(name);
        const clips: Record<string, { file: string; sha256: string }> = {};
        // What the face does in an act: a line (where it looks is the act's, not the line's), a feeling, a look.
        // A feeling holds from its act on: a line with none of its own is said in it, and a line's own last one stays after it.
        let feeling: string | undefined;
        const faceAct = (act: { says?: string; feels?: string; looks?: string }, number: number): Pick<StageAct, "says" | "feels" | "looks"> => {
          if (!face) return {};
          const feels = act.feels ?? (act.says !== undefined ? feeling : undefined);
          const said = act.says !== undefined ? lineOf(dir, act.says, { role: rig.cast?.role ?? name, ...(feels ? { feels } : {}), fps, name: `${params.shotId}.${act.says}` }) : null;
          if (said) lines.push({ player: index, act: number, name, line: said, ...(face.holdsTo !== undefined ? { holdsTo: face.holdsTo } : {}) });
          if (act.feels !== undefined) feeling = said ? feelingAfter(act.feels, said.built.audioSeconds) : act.feels;
          return {
            ...(said ? { says: { frames: said.frames } } : {}),
            ...(act.feels !== undefined ? { feels: restOf(feeling) } : {}),
            ...(act.looks !== undefined ? { looks: act.looks } : {}),
          };
        };
        const does: StageAct[] = (player.does ?? []).map((act, number) => {
          if (act.clip !== undefined && !CLIP_NAME.test(act.clip)) throw new Error(`${name}, act ${number + 1}: clip is the name of one of its clips: letters, digits, dots, underscores and hyphens`);
          const clip = act.clip !== undefined ? rig.clip(act.clip) : null;
          if (clip) clips[act.clip!] = { file: clip.shown, sha256: fileSha(clip.full, clip.shown) };
          return {
            ...(clip ? { clip: clip.full } : {}), ...(act.loops !== undefined ? { loops: act.loops } : {}), ...(act.seconds !== undefined ? { seconds: act.seconds } : {}),
            ...(act.to !== undefined ? { to: placeOf(act.to) } : {}), ...(act.turn !== undefined ? { turn: act.turn } : {}), ...(act.towards !== undefined ? { towards: act.towards } : {}),
            ...(act.reach !== undefined ? { reach: act.reach } : {}), ...(act.take !== undefined ? { take: act.take } : {}), ...(act.put !== undefined ? { put: { ...act.put, at: placeOf(act.put.at) } } : {}),
            ...faceAct(act, number),
          };
        });
        players.push({
          name, path: rig.rigFull, ...(player.faces ? { faces: player.faces } : {}), ...(player.at !== undefined ? { at: placeOf(player.at) } : {}),
          // Each face blinks on its own.
          ...(face ? { face: { files: face.files, rest: restFrame(), seed: 41 + index } } : {}),
          ...(player.turn !== undefined ? { turn: player.turn } : {}), ...(player.towards !== undefined ? { towards: player.towards } : {}), does,
        });
        staged.push({
          name, ...(player.at !== undefined ? { at: player.at } : {}),
          does: (player.does ?? []).map((act) => ({ ...(act.clip ? { clip: act.clip } : {}), ...(act.to ? { to: act.to } : {}), ...(act.towards ? { towards: act.towards } : {}), ...(act.turn !== undefined ? { turn: act.turn } : {}), ...(act.says !== undefined ? { says: act.says } : {}) })),
          who: rig.cast ? playedBy(rig.cast) : rig.rigShown,
        });
        kept.push({ name, ...(rig.cast ? { cast: rig.cast } : {}), rig: rig.rigShown, rigSha256: fileSha(rig.rigFull, rig.rigShown), ...(Object.keys(clips).length ? { clips } : {}), ...(face ? { face: { dir: face.shown, says: [] as unknown[] } } : {}), asked: player });
      }

      const videoDir = join(dir, "assets", "video");
      const videoFull = join(videoDir, `${params.shotId}.mp4`);
      if (existsSync(videoFull) && !params.overwrite) throw new Error(`assets/video/${params.shotId}.mp4 already exists: pick another shotId, or pass overwrite: true`);
      const request: Omit<StageShotRequest, "outputDir"> = {
        ...(setFull ? { set: setFull } : {}), ...(setPlacement ? { setPlacement } : {}), players,
        camera: params.setCamera ? "set" : {
          ...(params.view ? { view: params.view } : {}), ...(params.framing ? { framing: params.framing } : {}), ...(params.on ? { on: params.on } : {}), ...(params.follow !== undefined ? { follow: params.follow } : {}),
        },
        ...(params.seconds !== undefined ? { seconds: params.seconds } : {}), ...(params.width !== undefined ? { width: params.width } : {}), ...(params.height !== undefined ? { height: params.height } : {}),
        ...(params.fps !== undefined ? { fps: params.fps } : {}), ...(params.background ? { background: params.background } : {}), ...(params.ground !== undefined ? { ground: params.ground } : {}),
      };
      // Refused here, before Blender is started and a work folder made.
      stageSettings({ ...request, outputDir: "" });

      const where = await placeBlender(LIBRARY_ROOT, params.machine, signal, { channel: params.channel, series: params.series });
      // on a rented machine, what its estimate counts: the shot's own length; and nothing starts without the operator's cap
      const frames = where.kind === "rented" ? stageShotFrames(request) : undefined;
      // Its speech is laid here, once the machine is paid for.
      if (where.kind === "rented" && lines.length > 0) await needsFfmpeg("a shot's speech is laid");
      const waiting = blenderApprovalAnswer(where, LIBRARY_ROOT, [{ frames: frames ?? 1, engine: "eevee" }], params.approvedUsd);
      if (waiting) return waiting;
      const say = (text: string) => onUpdate?.({ content: [{ type: "text" as const, text }], details: { shotId: params.shotId } });
      say(`Staging ${players.map((player) => player.name).join(", ")}${setShown ? ` on ${setShown}` : ""} in Blender${where.kind !== "local" ? ` on ${where.kind === "rented" ? "the rented " : ""}${where.machine.name}` : ""}…`);
      // In the unit's own staging, which the run has before a machine is started: what is drawn there is owed until it is put in place.
      return withStaging(dir, async (work) => {
        const shot = { ...request, outputDir: join(work, "shot") };
        const { report, mediaPath, machine } = await runBlenderAt(where, "stage-shot", shot, () => stageShot(shot, signal ? { signal } : {}), {
          key: blenderKey(params.channel, params.series, params.episode), allowedRoots: [join(LIBRARY_ROOT, params.channel)], libraryRoot: LIBRARY_ROOT, unit: { channel: params.channel, series: params.series, episode: params.episode }, ...(signal ? { signal } : {}), onLog: say,
          ...(frames !== undefined ? { frames, approvedUsd: params.approvedUsd } : {}),
        });
        const bytes = needHeldSync("media", mediaPath, "the shot as it was drawn");
        const outputs: Output[] = [{ path: videoFull, temporary: mediaPath }];
        const provenancePath = join(videoDir, `${params.shotId}.provenance.json`);
        // Every line on one track as long as the shot, at the moment its act began; each mouth measured against its voice.
        const said = lines.map((entry) => {
          const played = report.players.find((one) => one.name === entry.name)!;
          const from = played.does[entry.act]!.from;
          const sync = played.face ? syncOf(entry.line, played.face.areas, report.fps, from) : null;
          (kept[entry.player]!.face as { says: unknown[] }).says.push({ take: entry.line.take, act: entry.act + 1, from, timeline: entry.line.timeline, timelineSha256: entry.line.timelineSha256, sync });
          return { ...entry, from, sync };
        });
        const speech = said.length ? `${params.shotId}.speech.wav` : null;
        if (speech) {
          await speechTrack(said.map((entry) => ({ audio: entry.line.built.audio, at: entry.from })), report.seconds, join(work, "speech.wav"), signal);
          outputs.push({ path: join(videoDir, speech), temporary: join(work, "speech.wav") });
        }
        // One take said twice has one timeline.
        outputs.push(...new Map(said.map((entry) => [entry.line.built.path, { path: entry.line.built.path, content: entry.line.built.text }])).values());
        const faceLines = [
          ...(speech ? [`   its sound: assets/video/${speech} — ${said.map((entry) => `"${entry.line.take}" at ${entry.from} s`).join(", ")}; as long as the shot: lay it with the clip`] : []),
          ...said.flatMap((entry) => [
            entry.sync ? syncWords(entry.line.take, entry.sync).replace(`the line "${entry.line.take}"`, `the line "${entry.line.take}" (${entry.name}, from ${entry.from} s)`) : `   the line "${entry.line.take}" (${entry.name}): not measured`,
            ...turnedWords(entry.name, entry.line.take, report.players.find((one) => one.name === entry.name)?.face?.turned, report.fps, entry.from, entry.line.built.audioSeconds, entry.holdsTo),
          ]),
          ...report.players.filter((one) => one.face && Math.abs(one.face.head.yaw) >= 5).map((one) => `   ${one.name} turned its head ${Math.round(Math.abs(one.face!.head.yaw))}° to look`),
        ];
        const provenance = {
          version: 1, tool: STAGE_SHOT_TOOL, file: `${params.shotId}.mp4`, sha256: sha256(bytes), bytes: bytes.length,
          // Who played and from which files, as they were asked for; the report below says what each did.
          staged: kept,
          ...report,
          // The place, by its file; null for an empty stage.
          set: setFull ? { file: setShown, sha256: fileSha(setFull, setShown ?? basename(setFull)), ...(params.locationSet ? { locationSet: params.locationSet } : {}), ...(setOf ? { of: setOf } : {}), ...(setPlacement ? { placement: setPlacement } : {}) } : null,
          // The machine Blender ran on, when not this one.
          ...(machine ? { machine } : {}),
          madeAt: new Date().toISOString(),
        };
        await putInUnit(LIBRARY_ROOT, dir, [...outputs, { path: provenancePath, content: jsonText(provenance) }]);
        return {
          content: [{ type: "text" as const, text: [...describeStageShot(report, staged, `assets/video/${params.shotId}.mp4`, bytes.length / 1024 / 1024, setShown ?? null), ...faceLines, ...placeLines(where, machine)].join("\n") }],
          details: { outputPath: videoFull, provenancePath, report } as unknown as Record<string, unknown>,
        };
      });
    },
  });
}
