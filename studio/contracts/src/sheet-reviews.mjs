// ---------------------------------------------------------------------------
// The review of a layout sheet (avg-3th.2)
// ---------------------------------------------------------------------------
// A person read the sheet of the timeline a render would use, frame by frame,
// and approved or rejected it. The record is a gate review signed with the
// operator key (avg-qr4.3), bound to the sheet's inputsHash (its plan) and to
// the sheet.json and grid image it looked at (its outputs), kept beside them
// in artifacts/layout-sheet/review.json — so a new sheet starts unreviewed.
// A series whose operator set `sheet.approval: auto` in its settings.yaml has
// the agent's reading stand for that review: the agent records it, unsigned,
// with origin "policy", approved when it found nothing wrong and rejected
// (with what it found) otherwise. Without that setting it counts for nothing.
// This module builds and judges the record; it writes no file, and reads only
// the settings that say whose reading counts.
// ---------------------------------------------------------------------------

import path from "node:path";
import { buildGateReview } from "./gate-review.mjs";
import { readSettingsSync } from "./budget-said.mjs";
import { byKeyAlone, whoseDecision } from "./by-key.mjs";

/** The stage id every sheet review carries. */
export const SHEET_REVIEW_STAGE = "layout-sheet";
/** The layout sheet's folder in an episode (avg-3th.1), its report, and the review kept beside them. */
export const LAYOUT_SHEET_DIR = "artifacts/layout-sheet";
export const LAYOUT_SHEET_REPORT = `${LAYOUT_SHEET_DIR}/sheet.json`;
export const SHEET_REVIEW_FILE = "review.json";
export const SHEET_REVIEW_PATH = `${LAYOUT_SHEET_DIR}/${SHEET_REVIEW_FILE}`;

const bare = (hash) => String(hash).replace(/^sha256:/, "");
/** Only blank lines and `#` comments (a BOM and CRLF allowed): a settings.yaml that declares nothing. */
const declaresNothing = (text) => text.replace(/^﻿/, "").split(/\r?\n/).every((line) => /^\s*(#.*)?$/.test(line));

/**
 * The operator's `sheet.approval` for an episode (library/<channel>/series/
 * <series>/episodes/<episode>): the series' settings.yaml, else the channel's;
 * "review" when neither sets it. Never the episode's own settings, which the
 * agent writes. Only an absent declaration inherits: an unreadable or
 * malformed file, or an invalid sheet policy, requires human review rather
 * than inheriting a possibly more permissive channel policy. `parse` turns
 * YAML into an object (contracts carries no parser). Reads only.
 */
export function sheetApprovalPolicy(episodeDir, parse) {
  const seriesDir = path.dirname(path.dirname(episodeDir));
  const { approval, from } = sheetApprovalOfFiles([seriesDir, path.dirname(path.dirname(seriesDir))].map((dir) => path.join(dir, "settings.yaml")), parse);
  return { approval, from };
}

/** The same by the settings `files`, nearest first, with `read` in place of the disk: how one about to change one of them asks what it would be after (an absent file throws an error whose `code` is "ENOENT"). `why`: what is wrong with the one that says it, where a person reviews for that. */
export function sheetApprovalOfFiles(files, parse, read = readSettingsSync) {
  for (const file of files) {
    const review = (why) => ({ approval: "review", from: file, why });
    let text;
    try {
      text = read(file); // a pipe there holds nobody: it is an unreadable file
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      return review("cannot be read");
    }
    // A file of blank lines and comments declares nothing — the one `vpr`/pva_create_series writes — so it inherits too.
    if (declaresNothing(text)) continue;
    let doc;
    try {
      doc = parse(text);
    } catch {
      return review("does not parse");
    }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return review("is not a mapping");
    if (!Object.hasOwn(doc, "sheet")) continue;
    const sheet = doc.sheet;
    if (!sheet || typeof sheet !== "object" || Array.isArray(sheet)) return review("has under `sheet` what is not a mapping");
    if (!Object.hasOwn(sheet, "approval")) continue;
    if (sheet.approval === "auto" || sheet.approval === "review") return { approval: sheet.approval, from: file, why: null };
    return review("says a `sheet.approval` that is neither review nor auto");
  }
  return { approval: "review", from: null, why: null };
}

/**
 * The review, unsigned: a human `decision` ("approved" or "rejected", which
 * needs a note) about the sheet whose inputs hash to `inputsHash`, its grid
 * `sheet` and its `report` (sheet.json), by path and hash. The caller signs it.
 * With `origin: "policy"` it is the agent's reading under `sheet.approval:
 * auto`, and stays unsigned.
 */
export function buildSheetReview({ episode, inputsHash, sheet, report, decision, note, at, origin = "human" }) {
  if (origin !== "human" && origin !== "policy") throw new Error(`a sheet review's origin is "human" or "policy", not "${origin}"`);
  return buildGateReview({
    stageId: SHEET_REVIEW_STAGE,
    decision,
    origin,
    actor: origin === "human" ? "human" : "pi",
    binding: {
      planHash: bare(inputsHash),
      inputs: [],
      outputs: [
        { path: report.path, sha256: bare(report.hash) },
        { path: sheet.path, sha256: bare(sheet.hash) },
      ],
    },
    episode,
    ...(note !== undefined ? { note } : {}),
    ...(at !== undefined ? { at } : {}),
  });
}

/**
 * What a review says about the sheet a render would use now. `people` tells
 * whose it is (people.mjs), or `key`, the
 * operator key, alone, or null: without it the signature cannot be checked
 * (`verified: null`), and the review is judged by its binding alone.
 * `policy` is the series' `sheet.approval`: only "auto" lets the agent's
 * reading (origin "policy", never signed: `verified: null`) count.
 *
 * - `approved` / `rejected`: a well-formed human review of exactly this sheet;
 * - `stale`: it reviewed another sheet (another inputs hash, sheet or report);
 * - `invalid`: malformed, another stage or episode, or a signature that does not verify.
 */
export function verifySheetReview({ review, key, people = byKeyAlone(key), episode, inputsHash, sheetHash, reportHash, policy = "review" }) {
  const invalid = (code, message) => ({ state: "invalid", verified: key || people.shared ? false : null, problem: { code, message } });
  if (!review || typeof review !== "object" || Array.isArray(review)) return invalid("malformed", "the review is not an object");
  if (review.stageId !== SHEET_REVIEW_STAGE) return invalid("wrong-stage", `the review is of stage "${review.stageId}", not "${SHEET_REVIEW_STAGE}"`);
  const byPolicy = review.origin === "policy";
  if (byPolicy && policy !== "auto") {
    return invalid("not-allowed", "the review is the agent's reading, which stands for a person's only where the series sets sheet.approval: auto");
  }
  if (review.origin !== "human" && !byPolicy) return invalid("not-human", `the review's origin is "${review.origin}", not a person`);
  if (review.decision !== "approved" && review.decision !== "rejected") return invalid("malformed", `"${review.decision}" is not a decision about a sheet`);
  if (review.episode !== episode) return invalid("wrong-episode", `the review is of ${review.episode}, not ${episode}`);
  if (review.decision === "rejected" && !review.note) return invalid("malformed", "a rejection without a note");
  let verified = null;
  const who = byPolicy ? null : people.standingOf(review);
  if (who && who.permits !== null) {
    verified = who.permits;
    // What sends a sheet back holds in a shared channel, whoever's it is.
    if (!verified && !(people.shared && review.decision === "rejected")) {
      return invalid("bad-signature", people.shared ? `the review is ${whoseDecision(who)}, so it does not count here` : "the review's signature does not verify with the operator key");
    }
  }
  const told = people.shared && who ? { who } : {};
  const binding = review.binding ?? {};
  const outputs = Array.isArray(binding.outputs) ? binding.outputs.map((o) => o?.sha256) : [];
  if (binding.planHash !== bare(inputsHash) || !outputs.includes(bare(sheetHash)) || !outputs.includes(bare(reportHash))) {
    return { state: "stale", verified, ...told, problem: { code: "stale", message: "the review is of another sheet" } };
  }
  return { state: review.decision, verified, ...told };
}
