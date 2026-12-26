// ---------------------------------------------------------------------------
// pva_report_issue — when Sergio itself fails, a GitHub issue to post
// ---------------------------------------------------------------------------
// Alpha users meet failures the developer never saw. The agent that met one
// is best placed to write it down: what it was doing, the error, the engine
// it ran on. This module drafts that issue; it never posts it. The
// repository is public, so the draft leaves out the operator's paths, keys
// and library, and the operator reads it before it goes anywhere: through
// the pre-filled link, or `gh issue create` with their yes.
// ---------------------------------------------------------------------------

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readEnv, resolveConfig, studioEnvironment } from "./config.js";

/** GitHub refuses longer new-issue links; keep well under it. */
export const MAX_URL_LENGTH = 7500;

export interface IssueInput {
  title: string;
  happened: string;
  doing?: string;
  error?: string;
  expected?: string;
  tool?: string;
}

export interface IssueEnvironment {
  home: string;
  libraryRoot: string;
  version: string;
  commit: string | null;
  /** claude-code, codex, pi (tui, rpc, …) or another MCP client. */
  harness: string;
  platform: string;
  node: string;
  /** e.g. https://github.com/owner/repo/issues */
  issuesUrl: string;
  /** Values known to be secret on this machine, removed wherever they appear. */
  secrets?: string[];
}

export interface IssueDraft {
  title: string;
  body: string;
  /** Opens GitHub's new-issue form with title and body filled in. */
  url: string;
  /** The body in the link was cut to fit; the whole report is in the draft file. */
  truncated: boolean;
  /** A command that posts the draft file, for an operator who uses gh. */
  gh: string;
}

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** Where Sergio's issues go: `bugs.url` in the repository's package.json. */
export function issuesUrl(root = ROOT): string | null {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf-8")) as { bugs?: string | { url?: string } };
  const url = typeof pkg.bugs === "string" ? pkg.bugs : pkg.bugs?.url;
  return typeof url === "string" ? url.replace(/\/+$/, "") : null;
}

function engine(root = ROOT): { version: string; commit: string | null } {
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf-8")) as { version: string };
  let commit: string | null = null;
  try {
    commit = execFileSync("git", ["-C", root, "rev-parse", "--short=12", "HEAD"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // An archive rather than a checkout: the version has to do.
  }
  return { version, commit };
}

const SHAPED_LIKE_SECRETS: Array<[RegExp, string]> = [
  // A password in a URL, before anything reads its host as an address.
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]+@/gi, "$1***@"],
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/g, "Bearer ***"],
  [/\b(Basic|Token)\s+[A-Za-z0-9+/._~-]{8,}=*/g, "$1 ***"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "***"],
  [/\b[rs]k_(?:live|test)_[A-Za-z0-9]{10,}/g, "***"],
  [/\bsk_[A-Za-z0-9]{20,}/g, "***"],
  [/\bhf_[A-Za-z0-9]{20,}/g, "***"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "***"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "***"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "***"],
  [/\bAIza[0-9A-Za-z_-]{35}/g, "***"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "***"],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, "***"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{32}\b/gi, "***"],
  // name=value, name: value, and JSON's "name": "value".
  [/\b([A-Za-z0-9_-]*(?:api[_-]?key|token|secret|password)[A-Za-z0-9_-]*)(["']?\s*[=:]\s*)["']?[^\s"',}]+["']?/gi, "$1$2***"],
  // --api-key VALUE, --token VALUE.
  [/(--?[A-Za-z0-9-]*(?:api[_-]?key|token|secret|password)[A-Za-z0-9-]*)(\s+|=)(?!\*\*\*)[^\s"']+/gi, "$1$2***"],
];

/** What says who or where the operator is, as distinct from a secret. */
const PERSONAL: Array<[RegExp, string]> = [
  // An e-mail address; git@host is a repository's address, not a person's.
  [/\b(?!git@)[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "<email>"],
  // Private and carrier-grade (Tailscale) networks: the operator's machines.
  [/\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}\b/g, "<private-address>"],
  // A disk's name says whose it is.
  [/\/Volumes\/[^/\n]+/g, "/Volumes/<disk>"],
  [/\/mnt\/[^/\s]+/g, "/mnt/<disk>"],
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function variants(path: string): string[] {
  const out = new Set([path.replace(/\/+$/, "")]);
  try {
    out.add(realpathSync(path).replace(/\/+$/, ""));
  } catch {
    // A path that does not exist has only the one spelling.
  }
  return [...out].filter((p) => p.length > 1).sort((a, b) => b.length - a.length);
}

/** The text with the library, the home folder, anything secret and what says who or where the operator is taken out. */
export function redact(text: string, env: Pick<IssueEnvironment, "home" | "libraryRoot" | "secrets">): string {
  let out = text;
  for (const secret of env.secrets ?? []) {
    if (secret.length >= 8) out = out.split(secret).join("***");
  }
  for (const [pattern, replacement] of SHAPED_LIKE_SECRETS) out = out.replace(pattern, replacement);
  for (const [pattern, replacement] of PERSONAL) out = out.replace(pattern, replacement);
  for (const library of variants(env.libraryRoot)) {
    out = out.replace(new RegExp(escapeRegExp(library) + "(?=/|\\b|$)", "g"), "<library>");
  }
  for (const home of variants(env.home)) {
    out = out.replace(new RegExp(escapeRegExp(home) + "(?=/|\\b|$)", "g"), "~");
  }
  return out;
}

function repositorySlug(url: string): string | null {
  const match = /github\.com\/([^/]+\/[^/]+?)(?:\.git)?(?:\/issues)?$/.exec(url);
  return match ? match[1]! : null;
}

function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function bodyOf(input: IssueInput, env: IssueEnvironment): string {
  const sections = [input.happened.trim()];
  if (input.doing?.trim()) sections.push(`**What Sergio was doing**\n\n${input.doing.trim()}`);
  if (input.error?.trim()) sections.push(`**Error**\n\n\`\`\`text\n${input.error.trim()}\n\`\`\``);
  if (input.expected?.trim()) sections.push(`**Expected**\n\n${input.expected.trim()}`);
  const where = [
    ...(input.tool ? [`- Tool: \`${input.tool}\``] : []),
    `- Sergio ${env.version}${env.commit ? ` (${env.commit})` : ""} · ${env.platform} · Node ${env.node} · ${env.harness}`,
  ];
  sections.push(`**Where**\n\n${where.join("\n")}`);
  sections.push(
    "_Drafted by Sergio (`pva_report_issue`) and read by its operator before posting. " +
      "Paths and keys are removed; the library's content is left out unless the operator added it._",
  );
  return sections.join("\n\n");
}

function linkFor(base: string, title: string, body: string): string {
  return `${base}/new?${new URLSearchParams({ title, body }).toString()}`;
}

/** A draft issue for a failure of Sergio, redacted, with a link that opens it on GitHub. */
export function draftIssue(input: IssueInput, env: IssueEnvironment, options: { file?: string } = {}): IssueDraft {
  const title = redact(input.title.trim(), env).slice(0, 200);
  const body = redact(bodyOf(input, env), env);
  const slug = repositorySlug(env.issuesUrl);
  const gh = `gh issue create${slug ? ` --repo ${slug}` : ""} --title ${shellQuote(title)} --body-file ${shellQuote(options.file ?? "<draft file>")}`;

  let url = linkFor(env.issuesUrl, title, body);
  if (url.length <= MAX_URL_LENGTH) return { title, body, url, truncated: false, gh };

  const note = `\n\n_(Cut to fit a link: the whole report is in ${options.file ?? "the draft"} on the reporter's machine.)_`;
  let low = 0;
  let high = body.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (linkFor(env.issuesUrl, title, body.slice(0, mid) + note).length <= MAX_URL_LENGTH) low = mid;
    else high = mid - 1;
  }
  url = linkFor(env.issuesUrl, title, body.slice(0, low) + note);
  return { title, body, url, truncated: true, gh };
}

function harnessName(mode: string): string {
  if (process.env.CLAUDECODE) return "claude-code";
  if (Object.keys(process.env).some((key) => key.startsWith("CODEX_"))) return "codex";
  return mode === "mcp" ? "an MCP client" : `pi (${mode})`;
}

async function secretsOnThisMachine(): Promise<string[]> {
  const values = new Set<string>();
  // with the keys of the .env the studio reads
  for (const [key, value] of Object.entries(await studioEnvironment())) {
    if (value && /KEY|TOKEN|SECRET|PASSWORD/i.test(key)) values.add(value);
  }
  const env = await readEnv();
  for (const value of Object.values(env)) {
    if (typeof value === "string") values.add(value);
  }
  const config = await resolveConfig().catch(() => null);
  if (config?.gatewayToken) values.add(config.gatewayToken);
  // The library path is redacted as <library>, not as a secret.
  if (config) values.delete(config.libraryRoot);
  return [...values].filter((v) => v.length >= 8);
}

function stamp(date = new Date()): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").replace("T", "-");
}

export function registerIssueTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "pva_report_issue",
    label: "Report an issue",
    description:
      "Draft a GitHub issue for a failure of Sergio itself: a pva_* tool that errors or does the wrong thing, a " +
      "capability that should be ready and is not, a skill or document that says something false. Not for a " +
      "creative problem, a missing credential or a budget the operator can settle. Removes home paths, the " +
      "library's path and anything shaped like a key, saves the draft in <library>/.reports/, and returns it " +
      "with a link that opens GitHub's form pre-filled and a `gh issue create` command. It never posts: the " +
      "repository is public, so show the operator the draft and post only with their yes.",
    parameters: Type.Object({
      title: Type.String({ description: "One line naming what fails, e.g. 'pva_render_cut fails on a cut with no audio track'." }),
      happened: Type.String({ description: "What went wrong, in plain words." }),
      doing: Type.Optional(
        Type.String({
          description:
            "What you were doing: the stage, the steps that lead to it. Leave out channel, film or episode names and the operator's text unless they agree.",
        }),
      ),
      error: Type.Optional(Type.String({ description: "The error or the tool's output, verbatim." })),
      expected: Type.Optional(Type.String({ description: "What should have happened." })),
      tool: Type.Optional(Type.String({ description: "The pva_* tool that failed, if one did." })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const input = params as IssueInput;
      const config = await resolveConfig();
      const url = issuesUrl();
      if (!url) throw new Error("This checkout's package.json names no bugs.url: there is nowhere to report to.");
      const env: IssueEnvironment = {
        home: homedir(),
        libraryRoot: config.libraryRoot,
        ...engine(),
        harness: harnessName(ctx.mode),
        platform: `${process.platform} ${process.arch}`,
        node: process.version,
        issuesUrl: url,
        secrets: await secretsOnThisMachine(),
      };

      let file: string | undefined;
      let shown: string | undefined;
      if (existsSync(config.libraryRoot)) {
        const dir = join(config.libraryRoot, ".reports");
        mkdirSync(dir, { recursive: true });
        file = join(dir, `issue-${stamp()}.md`);
        shown = redact(file, env);
      }
      const draft = draftIssue(input, env, shown ? { file: shown } : {});
      if (file) writeFileSync(file, `# ${draft.title}\n\n${draft.body}\n`);

      const text = [
        `Draft issue for ${url}${file ? `, saved in ${shown}` : ""}.`,
        "",
        `Title: ${draft.title}`,
        "",
        draft.body,
        "",
        "Show this to the operator. The repository is public: post only with their yes, either by opening",
        `the link (GitHub's form, filled in${draft.truncated ? "; the body was cut to fit, the file has all of it" : ""}):`,
        draft.url,
        ...(file ? ["or, if they use gh, with:", draft.gh.replace(shellQuote(shown ?? ""), shellQuote(file))] : []),
      ].join("\n");

      return {
        content: [{ type: "text", text }],
        details: { draft, file: file ?? null },
      };
    },
  });
}
