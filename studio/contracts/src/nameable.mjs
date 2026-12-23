// ---------------------------------------------------------------------------
// Which text read from a file may be said back (ADR-0096)
// ---------------------------------------------------------------------------
// A refusal that quotes a file's text says whatever is there, to whoever reads
// the answer, the record or the journal: a key pasted in the wrong place among
// it. So a value is named only when it has the shape of an id and not of a
// key; any other is told by its line.
// ---------------------------------------------------------------------------

const NAME = /^[a-z0-9][a-z0-9:._/-]{0,80}$/;
/** As a provider names it: capitals, an underscore and a version after an @, which a name of the studio's has not. */
const MODEL = /^(?:fal|codex|elevenlabs|atlas|comfyui|local):[A-Za-z0-9][A-Za-z0-9:._/@-]{0,160}$/;

/** How services begin the keys they give. */
const BEGINS = /(?:^|[^A-Za-z0-9])(?:(?:sk|pk|rk|gh[opusr]|hf|r8|npm|whsec|shpat|dop_v1|xox[a-z]|glpat)[-_]|github_pat_|ya29\.|SG\.|AKIA|ASIA|AIza|eyJ)/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function keyShaped(text) {
  if (BEGINS.test(text) || UUID.test(text)) return true;
  // One long run with digits among its letters, or longer than any word is. One digit alone may join two words (posedImages2Splats).
  return text.split(/[^A-Za-z0-9]+/).some((run) => run.length > 24 || (/[A-Za-z]/.test(run) && run.length >= 16 && (run.match(/[0-9]/g)?.length ?? 0) >= (run.length > 20 ? 1 : 2)));
}

export function nameable(value, as = "name") {
  if (typeof value !== "string" && typeof value !== "number") return false;
  const text = String(value);
  return (NAME.test(text) || (as === "model" && MODEL.test(text))) && !keyShaped(text);
}
