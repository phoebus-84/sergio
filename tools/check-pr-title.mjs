// A pull request's title becomes its squash commit on main and the line the
// release pull request writes in CHANGELOG.md, so it must be a conventional
// commit subject: `type(scope): what changed`, with `!` for a change that
// needs action (docs/contributing.md#releases).
//
// Run by .github/workflows/pr-title.yml, from the base branch, with the title
// in PR_TITLE, never interpolated into the script.
import { pathToFileURL } from "node:url";

const TYPES = ["feat", "fix", "perf", "refactor", "docs", "test", "build", "ci", "chore", "revert", "style"];
// A scope holds no parenthesis: release-please cannot read `feat(a(b): x`.
const TITLE = new RegExp(`^(${TYPES.join("|")})(\\([^()\\r\\n]+\\))?!?: \\S`);

/** Null when `title` is a conventional commit subject; otherwise what to tell its author. */
export function checkPrTitle(title) {
  if (TITLE.test(title)) return null;
  return [
    `The title ${JSON.stringify(title)} is not a conventional commit subject.`,
    "It becomes the squash commit on main and the line in the changelog, so it reads",
    "  type(scope): what changed",
    `with a type among ${TYPES.join(", ")}, an optional scope, and "!" before the colon for a change that needs action.`,
    "For example: feat(agent): characters speak in pva_stage_shot",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problem = checkPrTitle(process.env.PR_TITLE ?? "");
  if (problem) {
    process.stderr.write(`${problem}\n`);
    process.exit(1);
  }
}
