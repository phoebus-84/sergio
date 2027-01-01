// ---------------------------------------------------------------------------
// Who reviews the layout sheet of a series' episodes (ADR-0140)
// ---------------------------------------------------------------------------
//   GET · PUT  /api/channels/:channel/sheet-approval
//   GET · PUT  /api/channels/:channel/series/:series/sheet-approval
//
// It is `sheet.approval` in a level's settings.yaml: `review`, a person's, or
// `auto`, the agent's own reading. It is written as any file of the level is,
// through the history, with what it replaces kept and its undo in the level's
// journal; and the agent is held to one rule, whichever way it writes it
// (runtime pipeline/who-decides.ts). Bodies, answers and refusals are
// series-answers.schema.json's.
// ---------------------------------------------------------------------------

import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { parseDocument } from "yaml";
import { agentMayReadSheet, sheetApprovalIn, SHEET_IS_A_PERSONS } from "@studio/runtime";
import { readSettingsSync, readsSettings } from "@studio/contracts/src/budget-said.mjs";
import { revisionOf, writeFiles } from "@studio/contracts/src/file-history.mjs";
import { channelPath, projectKind, seriesPath } from "@studio/contracts/src/layout.mjs";
import { validateSeriesAnswer } from "@studio/contracts/src/series-answers.mjs";
import type { SheetApproval, SheetApprovalChange } from "@studio/contracts/bindings/ts/series-answers.ts";
import { ErrorCode, refuse } from "../errors/index.js";
import { historyOf, originOf } from "../journal/edits.js";
import { refuseToAgent, refusedToAgent } from "../journal/operator-files.js";
import { missingIn } from "../workspace/filesystem-service.js";
import { withSheetApproval } from "../workspace/sheet-approval-text.js";
import { refuseChange } from "./workspace-files.js";

const CHANNEL = "/api/channels/:channel";
const SETTINGS = "settings.yaml";
/** How many times a change is made again on what another wrote meanwhile. */
const TRIES = 5;

type Ref = { channel: string; series?: string };

/** What is at a level's settings.yaml: its text, "" where there is none; or why nothing is written over it. */
function settingsAt(file: string): { text: string; revision: string | null } | { why: string } {
  let text: string;
  try {
    text = readSettingsSync(file);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { text: "", revision: null } : { why: "cannot be read" };
  }
  let doc: unknown;
  try {
    // By the reader that changes it, and by the one that the policy is read with: they do not take the same texts.
    const document = parseDocument(text);
    doc = document.toJS();
    if (document.errors.length > 0) return { why: "does not parse" };
    if (doc !== null && doc !== undefined) readsSettings()?.(text);
  } catch {
    return { why: "does not parse" };
  }
  const isMapping = (value: unknown): boolean => value === null || value === undefined || (typeof value === "object" && !Array.isArray(value));
  if (!isMapping(doc)) return { why: "is not a mapping" };
  if (!isMapping((doc as { sheet?: unknown } | null)?.sheet)) return { why: "has under `sheet` what is not a mapping" };
  return { text, revision: revisionOf(Buffer.from(text, "utf-8")) };
}

export function registerSheetApprovalRoutes(app: FastifyInstance, options: { root: string }): void {
  const { root } = options;

  /** What is in force, by the settings alone. */
  const saidOf = (ref: Ref) => ({ unit: { channel: ref.channel, series: ref.series ?? null }, ...sheetApprovalIn(root, ref) });
  /** The same with whether the agent may change it, which the journals of the episodes tell: a GET alone asks them. */
  const viewOf = (ref: Ref): SheetApproval => {
    const said = saidOf(ref);
    return { ...said, agent: agentMayReadSheet(root, ref, said) };
  };
  /** What a PUT answers, at no reading of journals: to the agent, what its own change was judged by, where that tells it. */
  const changedTo = (request: FastifyRequest, said: ReturnType<typeof saidOf>): SheetApproval =>
    (originOf(request) === "human" || said.approval !== "auto" ? said : { ...said, agent: { auto: true, why: null } });

  /** Whether the level is there, and a channel's: refused as its other routes refuse it. */
  const isThere = async (ref: Ref, reply: FastifyReply): Promise<boolean> => {
    if (projectKind(root, ref.channel) === "film") {
      refuse(reply, 404, ErrorCode.CHANNEL_NOT_FOUND, `${ref.channel} is a film, not a channel: it has no layout sheet`, { level: "channel", unit: ref.channel });
      return false;
    }
    const missing = await missingIn([root], ref);
    if (missing) refuse(reply, missing.statusCode, missing.code, missing.message, missing.details);
    return missing === null;
  };

  const change = async (request: FastifyRequest<{ Params: Ref }>, reply: FastifyReply) => {
    const ref = request.params;
    if (!(await isThere(ref, reply))) return reply;
    const body = request.body ?? {};
    const problems = validateSeriesAnswer("SheetApprovalChange", body).slice(0, 5).map((one) => ({ path: one.path, message: one.message }));
    if (problems.length > 0) return refuse(reply, 400, "bad-input", `the change's body is not one it takes: ${problems.map((one) => `${one.path} ${one.message}`).join("; ")}`, { problems });
    const { approval, expected } = body as SheetApprovalChange;
    const levelDir = ref.series === undefined ? channelPath(root, ref.channel) : seriesPath(root, ref.channel, ref.series);
    const absolute = path.join(levelDir, SETTINGS);
    const named = path.relative(root, absolute).split(path.sep).join("/");
    for (let left = TRIES; ; left -= 1) {
      // The file first: one written since is found when it is written over, and one above it by `expected`.
      const at = settingsAt(absolute);
      const now = saidOf(ref);
      if (expected !== undefined && expected !== now.revision) return refuse(reply, 409, "revision-conflict", "who reviews the layout sheet here changed since it was read: look at it again, and repeat the change on it. Nothing was written", { sheetApproval: changedTo(request, now) });
      if ("why" in at) return refuse(reply, 409, "unreadable", `${named} ${at.why}: it is not written over. Mend it, or take it away, first. Nothing was written`);
      const text = withSheetApproval(at.text, approval);
      if (text === null) return refuse(reply, 409, "value-in-use", `another value of ${named} is said by \`sheet.approval\`, and would go or change with it: say that one by itself in the file first. Nothing was written`);
      if (text === at.text) return changedTo(request, now);
      const content = Buffer.from(text, "utf-8");
      const result = await writeFiles(historyOf(root, levelDir, null, request), [{ path: absolute, named: SETTINGS, content, ...(at.revision === null ? { create: true } : { expected: at.revision }) }], {
        allow: ({ looks, files }) => refusedToAgent(root, request, [absolute, files[0]!.real].map((one) => ({ absolute: one, after: content, named })), looks),
      });
      if (result.outcome === "refused") return refuseToAgent(reply, result.refusal.decides !== true ? result.refusal : { path: named, message: `${SHEET_IS_A_PERSONS}. Propose it, and they make the change. Nothing was written` });
      if (result.outcome === "written") return changedTo(request, saidOf(ref));
      // Another's change came between: it is read again, and this one made on it.
      if (result.outcome === "stale" || result.outcome === "exists") {
        if (left > 1) continue;
        return refuseChange(reply, { outcome: "busy", path: SETTINGS });
      }
      // A file this short is over no limit.
      if (result.outcome === "too-large") throw new Error(`${SETTINGS} was refused for its length`);
      return refuseChange(reply, result);
    }
  };

  for (const level of [CHANNEL, `${CHANNEL}/series/:series`]) {
    const of = level === CHANNEL ? "a channel's series that say nothing of their own" : "a series' episodes";
    app.get<{ Params: Ref }>(`${level}/sheet-approval`, {
      schema: {
        description: `Who reviews the layout sheet in ${of}: a person (\`review\`) or the agent's own reading (\`auto\`), with the level and the file that say it, and whether the agent may change it to \`auto\` now and why not (ADR-0140). SheetApproval in series-answers.schema.json.`,
        tags: ["library"],
      } as never,
    }, async (request, reply) => ((await isThere(request.params, reply)) ? viewOf(request.params) : reply));
    app.put<{ Params: Ref }>(`${level}/sheet-approval`, {
      schema: {
        description: `Say who reviews the layout sheet in ${of}, in this level's settings.yaml: SheetApprovalChange in series-answers.schema.json, { approval: "review" | "auto" | null, expected? }, null taking it away. The rest of the file stays. With \`expected\`, the \`revision\` last read, only when nothing moved since, else 409 revision-conflict with \`details.sheetApproval\`. A person may at any time; the agent's credential is refused 403 operator what has a person asked less with an episode under way (ADR-0140). What it replaces is kept, and the change is a line of the level's own journal with its undo. Answers SheetApproval, without \`agent\` but to the agent where \`auto\` is in force: GET says it.`,
        tags: ["library"],
      } as never,
    }, change);
  }
}
