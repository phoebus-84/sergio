// ---------------------------------------------------------------------------
// A production's cast: who plays what, pinned to what it wears
// ---------------------------------------------------------------------------
// `cast.yaml` in a series or a film gives each role a character, the form it
// wears there, and the release it is pinned to. Casting pins the form's
// current release, with its tree; from then on the role keeps that release
// whatever the character gets later, and resolving the cast says of each role
// whether what it pins is still there and still what it was.
//
// What a change of a cast makes of it (`recast`, `withoutRole`) reads no file,
// so that the gateway hands it what it read in its own way; and one function
// writes the file (`writeCast`), as history keeps a change of files, whoever asks.
// ---------------------------------------------------------------------------

import { isUtf8 } from "node:buffer";
import { lstatSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import {
  CAST_MANIFEST, CHARACTER_API_VERSION, cannot, currentReleaseOf, defaultFormOf, parseCharacterRef, validateCast,
  type CastManifest, type CastRole, type CharacterForm, type CharacterManifest, type FormCan, type FormRelease, type RoleStanding,
} from "@studio/contracts/src/character.mjs";
import { whoAsks } from "@studio/contracts/src/doors.mjs";
import { revisionOf, writeFiles, type FileHistory, type FileRefusal } from "@studio/contracts/src/file-history.mjs";
import { SELF, projectKind } from "@studio/contracts/src/layout.mjs";
import { newStepId } from "@studio/contracts/src/step-id.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
import { readCharacter, serializeYaml, type Problem, type StoredCharacter } from "./characters.js";
import { verifyRelease, type ReleaseState } from "./forms.js";
import { LONGEST } from "./record-reader.js";
import { CastError, assertSlug, castingOwners, castsAsked, ownerLabel, productionDir, productionLabel, type Owner, type Production } from "./owners.js";

export const castPath = (root: string, production: Production): string => join(productionDir(root, production), CAST_MANIFEST);

export interface StoredCast {
  cast: CastManifest | null;
  exists: boolean;
  problems: Problem[];
}

/** A cast, and the state its file was read at: null when there is none. */
export interface CastAsRead extends StoredCast {
  revision: string | null;
  /** Whether a byte of it is no text's: it can be read, and written again it would lose it. */
  isDamaged?: boolean;
}

/** What is said of a cast with a byte that is no text's. */
export const DAMAGED = `${CAST_MANIFEST} has a byte that is not UTF-8, which would be lost if it were written again: mend it by hand`;

/**
 * A production's cast as it is on disk. A production with no cast.yaml has an
 * empty cast, not a broken one: that is nothing at that name, and only that.
 * One that is there and out of reach — a link whose target is away, a folder
 * that may not be searched — is a cast that cannot be read, or a scene's roles
 * would be taken from its film. A regular file is read, no longer than a record
 * is anywhere; a link to one is followed, and a pipe is not waited on.
 */
export function readCast(root: string, production: Production): CastAsRead {
  const file = castPath(root, production);
  let link = false;
  let bytes: Buffer;
  try {
    const there = lstatSync(file, { throwIfNoEntry: false });
    if (!there) return { cast: null, exists: false, problems: [], revision: null };
    link = there.isSymbolicLink();
    bytes = readRegularFileSync(file, { maxBytes: LONGEST });
  } catch (error) {
    return { cast: null, exists: true, problems: [{ path: "$", ...notRead(error, link) }], revision: null };
  }
  return { ...castFrom(() => bytes.toString("utf-8")), revision: revisionOf(bytes), isDamaged: !isUtf8(bytes) };
}

/** Why a cast.yaml that is there was not read. What the system says names the machine's own path, so only its code is said. */
function notRead(error: unknown, link: boolean): { code: string; message: string } {
  const code = (error as NodeJS.ErrnoException).code ?? "unknown";
  if (link && code === "ENOENT") return { code: "link", message: `${CAST_MANIFEST} is a link that leads to nothing` };
  if (link && code === "ELOOP") return { code: "link", message: `${CAST_MANIFEST} is a link that leads round to itself` };
  if (code === "FILE_TOO_LARGE") return { code: "too-large", message: `${CAST_MANIFEST} is longer than the ${LONGEST} bytes a record is read to` };
  if (error instanceof Error && error.name === "NotRegularFile") return { code: "not-regular", message: `${CAST_MANIFEST} is not a regular file` };
  return { code: "unreadable", message: `${CAST_MANIFEST} could not be read (${code})` };
}

/** What the text of a cast.yaml says, for whoever read it in its own way; `read`, a reading of YAML that gives what `parse` does. */
export function castFrom(text: () => string, read: (text: string) => unknown = parse): StoredCast {
  let doc: unknown;
  try {
    doc = read(text());
  } catch (error) {
    return { cast: null, exists: true, problems: [{ code: "yaml", path: "$", message: `${CAST_MANIFEST} is not YAML: ${error instanceof Error ? error.message : String(error)}` }] };
  }
  const problems = validateCast(doc);
  return { cast: problems.length === 0 ? (doc as CastManifest) : null, exists: true, problems };
}

const usableCast = (root: string, production: Production): CastManifest => usable(production, readCast(root, production));

/** The cast that was read, an empty one where there is none; throws for one that cannot be read. */
export function usable(production: Production, stored: StoredCast): CastManifest {
  if (stored.exists && !stored.cast) {
    throw new CastError(`the cast of ${productionLabel(production)} cannot be read: ${stored.problems.map((p) => `${p.path} ${p.message}`).slice(0, 4).join("; ")}`, "invalid-cast", stored.problems);
  }
  return stored.cast ?? { apiVersion: CHARACTER_API_VERSION, kind: "Cast", roles: [] };
}

export interface FoundCharacter {
  owner: Owner;
  manifest: CharacterManifest;
  dir: string;
}

/**
 * The character a production names: by id alone in the production's own
 * owners (a series, then its channel; a film), or another owner's as owner/id.
 */
export function findCharacter(root: string, production: Production, ref: string): FoundCharacter | { missing: string } {
  return findCharacterBy(production, ref, (owner, id) => readCharacter(root, owner, id));
}

/** Where a character a production names is looked for, the nearest owner first. */
export function ownersAsked(production: Production, ref: string): { owners: Owner[]; id: string } {
  const { owner, id } = parseCharacterRef(ref);
  return { owners: owner ? [owner as unknown as Owner] : castingOwners(production), id };
}

/** The same choice, among characters that `look` gives as they are on disk. A CastError it throws is an owner that is not there. */
export function findCharacterBy(production: Production, ref: string, look: (owner: Owner, id: string) => StoredCharacter): FoundCharacter | { missing: string } {
  const { owners, id } = ownersAsked(production, ref);
  const owner = ref.includes("/");
  let broken: string | null = null;
  for (const candidate of owners) {
    let stored;
    try {
      stored = look(candidate, id);
    } catch (error) {
      if (error instanceof CastError && owner) return { missing: error.message };
      continue;
    }
    if (!stored.exists) continue;
    if (!stored.manifest || stored.problems.length > 0) {
      broken = `${ownerLabel(candidate)}/${id} cannot be read: ${stored.problems.map((p) => `${p.path} ${p.message}`).slice(0, 3).join("; ")}`;
      continue;
    }
    return { owner: candidate, manifest: stored.manifest, dir: stored.dir };
  }
  return { missing: broken ?? `there is no character "${id}" in ${owners.map(ownerLabel).join(" or ")}` };
}

export interface CastRoleInput {
  role: string;
  /** A character by id, or another owner's as owner/id. */
  character: string;
  /** The form it wears here. The character's default when left out. */
  form?: string;
  /** The release to pin. The form's current one when left out. */
  release?: string;
  name?: string;
  standing?: RoleStanding;
  voice?: string;
  note?: string;
}

/**
 * The cast with a role given to a character, or held by another. The form's release is
 * pinned with its tree as recorded, so the production keeps what it was cast
 * with. A form with nothing released is cast unpinned, and resolving says so.
 *
 * What belongs to the part — its name on screen, its standing, its voice, its
 * note — stays when the role is cast again, unless given anew: casting again
 * is how a role takes a newer release, and that must not cost it its standing.
 * So it does when a scene casts for itself a role that it has of its film's:
 * `above` is that one, and is where a role begins that the cast has not.
 *
 * `stored` is the cast as it was read and `found` the character that `input`
 * names there: nothing is read here, nor written.
 */
export function recast(production: Production, stored: StoredCast, input: CastRoleInput, found: FoundCharacter | { missing: string }, above: CastRole | null = null): { cast: CastManifest; role: CastRole } {
  assertSlug("the role", input.role);
  const cast = structuredClone(usable(production, stored));
  if ("missing" in found) throw new CastError(`the role "${input.role}" was not cast: ${found.missing}`, "no-character");

  let form: CharacterForm | null;
  if (input.form) {
    form = found.manifest.forms?.find((entry) => entry.id === input.form) ?? null;
    if (!form) throw new CastError(`${found.manifest.name} has no form "${input.form}" (it has: ${(found.manifest.forms ?? []).map((f) => f.id).join(", ") || "none"})`, "no-form");
  } else {
    form = defaultFormOf(found.manifest);
    if (!form && (found.manifest.forms?.length ?? 0) > 1) {
      throw new CastError(`${found.manifest.name} has several forms and no default: say which this role wears (${found.manifest.forms!.map((f) => f.id).join(", ")})`, "form-needed");
    }
  }
  let release: FormRelease | null = null;
  if (form) {
    release = input.release ? form.releases?.find((entry) => entry.id === input.release) ?? null : currentReleaseOf(form);
    if (input.release && !release) throw new CastError(`the form "${form.id}" of ${found.manifest.name} has no release "${input.release}"`, "no-release");
  }

  const index = cast.roles.findIndex((entry) => entry.role === input.role);
  const before = index >= 0 ? cast.roles[index] : above;
  const name = input.name ?? before?.name, standing = input.standing ?? before?.standing;
  const voice = input.voice ?? before?.voice, note = input.note ?? before?.note;
  const role: CastRole = {
    role: input.role,
    ...(name ? { name } : {}),
    character: input.character,
    ...(form ? { form: form.id } : {}),
    ...(release ? { release: release.id, treeSha256: release.tree.sha256 } : {}),
    ...(standing ? { standing } : {}),
    ...(voice ? { voice } : {}),
    ...(note ? { note } : {}),
  };
  if (index >= 0) cast.roles[index] = role;
  else cast.roles.push(role);
  const problems = validateCast(cast);
  if (problems.length > 0) throw new CastError(`the cast was not written: ${problems.map((p) => `${p.path} ${p.message}`).slice(0, 5).join("; ")}`, "invalid-cast", problems);
  return { cast, role };
}

/** The cast with a role taken out. Reads nothing, and writes nothing. */
export function withoutRole(production: Production, stored: StoredCast, role: string): CastManifest {
  const cast = structuredClone(usable(production, stored));
  const index = cast.roles.findIndex((entry) => entry.role === role);
  if (index < 0) throw new CastError(`${productionLabel(production)} has no role "${role}"`, "no-role");
  cast.roles.splice(index, 1);
  return cast;
}

// ── A cast, written ─────────────────────────────────────────────────────────

/** Who a cast is changed for: by default whoever what is being served was asked by, else the agent. */
export type CastBy = Partial<Pick<FileHistory, "origin" | "writer" | "correlationId" | "warn">>;

/** A cast was not written, and is as it was. `refusal` is the history's; or `link`, for one asked to go through none. */
export class CastNotWritten extends CastError {
  constructor(production: Production, readonly refusal: FileRefusal | { outcome: "link"; path: string }) {
    super(`the cast of ${productionLabel(production)} was not written: ${whyNot(refusal)}`, CODES[refusal.outcome] ?? "not-written");
    this.name = "CastNotWritten";
  }
}
const CODES: Partial<Record<CastNotWritten["refusal"]["outcome"], string>> = { record: "ENGINE_RECORD", busy: "FILE_BUSY", stale: "stale", outside: "bad-input", link: "link" };
function whyNot(refusal: CastNotWritten["refusal"]): string {
  switch (refusal.outcome) {
    case "stale": return refusal.stale.message;
    case "outside": return `a symbolic link leads ${CAST_MANIFEST} out of it`;
    case "link": return `${refusal.path} is a symbolic link`;
    case "record": return `it is, or leads to, a record only the engine writes (${refusal.hit.record})`;
    case "busy": return refusal.why ?? "another request or process is changing it: try again";
    default: return `no file can be at ${CAST_MANIFEST}`;
  }
}

/** The unit whose journal says a change of a production's cast: a film's or a scene's own; none for a series, whose history is its level's (ADR-0118). */
function unitOf(root: string, production: Production): FileHistory["unit"] {
  if ("film" in production) return { channel: production.film, series: SELF, episode: SELF };
  return projectKind(root, production.channel) === "film" ? { ...production, episode: SELF } : null;
}

/** The text of a cast; null when it, its metadata that is, is nested too deep to be written out. */
export function castText(cast: CastManifest): string | null {
  try {
    return serializeYaml(cast);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

/** The text of a cast that can be read again: refused when it cannot be. */
function heldText(text: string | null): Buffer {
  if (text === null) throw new CastError("the cast was not written: its metadata is nested too deep to be written out. Make it plainer by hand", "too-large");
  const content = Buffer.from(text);
  if (content.length <= LONGEST) return content;
  throw new CastError(`the cast was not written: it would be ${content.length} bytes, over the ${LONGEST} a cast is read to. Shorten the notes of its roles, or take out those that are not used, or its metadata`, "too-large");
}

const isLink = (path: string): Promise<boolean> => lstat(path).then((stat) => stat.isSymbolicLink(), () => false);

/**
 * Write a production's cast over the one that was read, only while the file is
 * as `read` says: what it replaces is kept and the change is said in the
 * history, a film's as a series'. A cast that says the same is left as it is.
 * `throughLinks` false: refused where cast.yaml is a link, looked at again as it is
 * written. `textOf`: who writes the text out, `castText` by default. One that would be longer
 * than a cast that is read is refused. Answers the state the file is in; throws CastNotWritten, and a CastError.
 */
export async function writeCast(root: string, production: Production, read: CastAsRead, cast: CastManifest, by: CastBy = {}, { throughLinks = true, textOf = castText }: { throughLinks?: boolean; textOf?: (cast: CastManifest) => string | null | Promise<string | null> } = {}): Promise<string> {
  // The metadata is nobody's to change here, and with its aliases it may be long to compare.
  if (read.revision !== null && isDeepStrictEqual({ ...read.cast, metadata: null }, { ...cast, metadata: null })) return read.revision;
  const content = heldText(await textOf(cast));
  const asker = whoAsks();
  const file = castPath(root, production);
  const written = await writeFiles({
    root, unit: unitOf(root, production), levelDir: dirname(file),
    origin: by.origin ?? asker.origin, writer: by.writer ?? asker.writer ?? "pi", correlationId: by.correlationId ?? asker.step ?? newStepId(), warn: by.warn ?? ((message) => console.warn(message)),
  }, [{ path: CAST_MANIFEST, content, expected: read.revision, own: "cast" }], {
    allow: throughLinks ? undefined : async () => ((await isLink(file)) ? CAST_MANIFEST : null),
  });
  if (written.outcome === "written") return written.files[0]!.revision;
  if (written.outcome === "refused") throw new CastNotWritten(production, { outcome: "link", path: written.refusal });
  if (written.outcome === "exists" || written.outcome === "too-large") throw new Error(`a cast was refused for ${written.outcome}, which was not asked`);
  throw new CastNotWritten(production, written);
}

/** How many times a change is made again on a cast that moved on: each time, another's change was made. */
const TRIES = 20;

/** Read the cast, make of it what `change` does, and write it: again, on what there is then, when another changed it between. */
async function changeCast<T extends { cast: CastManifest }>(root: string, production: Production, change: (stored: StoredCast) => T, by?: CastBy): Promise<T> {
  for (let left = TRIES; ; left -= 1) {
    const read = readCast(root, production);
    if (read.isDamaged) throw new CastError(`the cast of ${productionLabel(production)} was not written: ${DAMAGED}`, "invalid-cast");
    const made = change(read);
    try {
      await writeCast(root, production, read, made.cast, by);
      return made;
    } catch (error) {
      if (!(error instanceof CastNotWritten) || error.refusal.outcome !== "stale") throw error;
      if (left <= 1) throw new CastNotWritten(production, { outcome: "busy", path: CAST_MANIFEST });
    }
  }
}

/** Give a role to a character, or change who holds it (`recast`), in the history. */
export const castRole = (root: string, production: Production, input: CastRoleInput, by?: CastBy): Promise<{ cast: CastManifest; role: CastRole }> =>
  changeCast(root, production, (stored) => {
    assertSlug("the role", input.role);
    // One above that cannot be read, or that is damaged, gives nothing to begin from: a scene is cast in all the same.
    const above = castsAsked(root, production).slice(1).map((one) => readCast(root, one)).flatMap(({ cast, isDamaged }) => (cast && !isDamaged ? cast.roles : [])).find((one) => one.role === input.role);
    return recast(production, stored, input, findCharacter(root, production, input.character), above);
  }, by);

/** Take a role out of a production's cast (`withoutRole`), in the history. */
export const uncastRole = async (root: string, production: Production, role: string, by?: CastBy): Promise<CastManifest> =>
  (await changeCast(root, production, (stored) => ({ cast: withoutRole(production, stored, role) }), by)).cast;

export type RoleState =
  /** What the role pins is on record and is what it was. */
  | "ready"
  /** As ready, and the character has a newer release than the one pinned. */
  | "behind"
  /** The character has no form, or the form has nothing released: there is nothing to pin. */
  | "on-paper"
  /** A form with releases and no release pinned. */
  | "unpinned"
  /** The character, the form or the pinned release is not there, or is not what was pinned. */
  | "broken";

export interface ResolvedRole {
  role: CastRole;
  state: RoleState;
  /** One sentence a person or the agent can act on. */
  reason: string;
  owner: Owner | null;
  character: CharacterManifest | null;
  /** The character's folder: its documents and its releases are in it. */
  dir: string | null;
  form: CharacterForm | null;
  release: FormRelease | null;
  /** The voice the part speaks with: the role's, or the character's. */
  voice: string | null;
}

export interface ResolveOptions {
  /** Read every pinned file again and compare it with the record. Default false: the records are compared. */
  verify?: boolean;
}

/** Every role of a production's own cast with the character, the form and the release it resolves to. What its shots have is `castSeen`. */
export function resolveCast(root: string, production: Production, options: ResolveOptions = {}): ResolvedRole[] {
  return usableCast(root, production).roles.map((role) => judgeRole(role, findCharacter(root, production, role.character), options.verify ? (dir, release) => verifyRelease(dir, release).state : undefined));
}

/**
 * The roles a production has, each with the production whose cast gives it:
 * its own, and those of the casts above it that no nearer one casts (a film's
 * scene has the film's). `rolesOf` gives a cast's roles; null for one that
 * cannot be read, and then nothing above it is taken, since a role up there
 * may be cast anew in what was not read. Reads no file itself.
 */
export function rolesSeen<T extends { role: CastRole }>(casts: readonly Production[], rolesOf: (production: Production) => readonly T[] | null): (T & { castIn: Production })[] {
  const seen: (T & { castIn: Production })[] = [];
  const taken = new Set<string>();
  for (const castIn of casts) {
    const roles = rolesOf(castIn);
    if (roles === null) break;
    seen.push(...roles.filter(({ role }) => !taken.has(role.role)).map((entry) => ({ ...entry, castIn })));
    for (const { role } of roles) taken.add(role.role);
  }
  return seen;
}

export type SeenRole = ResolvedRole & { castIn: Production };

/**
 * The cast a production's shots are filmed with, resolved: `rolesSeen` of the
 * casts on disk. The production's own cast that cannot be read throws; one
 * above it is `unread`, to be thrown by who asks for a role that is not here.
 */
export function castSeen(root: string, production: Production, options: ResolveOptions = {}): { roles: SeenRole[]; unread: CastError | null } {
  let unread: CastError | null = null;
  const roles = rolesSeen(castsAsked(root, production), (castIn) => {
    try {
      return resolveCast(root, castIn, options);
    } catch (error) {
      if (castIn === production || !(error instanceof CastError)) throw error;
      unread = error;
      return null;
    }
  });
  return { roles, unread };
}

/**
 * What a role resolves to, given the character found for it. `stateOf` says
 * whether a release's files are what was recorded; without it the records
 * alone are compared. Reads no file itself.
 */
export function judgeRole(role: CastRole, found: FoundCharacter | { missing: string }, stateOf?: (dir: string, release: FormRelease) => ReleaseState): ResolvedRole {
  const none = { owner: null, character: null, dir: null, form: null, release: null, voice: role.voice ?? null };
  if ("missing" in found) return { role, state: "broken", reason: found.missing, ...none };
  const { owner, manifest, dir } = found;
  const base = { role, owner, character: manifest, dir, voice: role.voice ?? manifest.voice?.profile ?? null };

  const form = role.form ? manifest.forms?.find((entry) => entry.id === role.form) ?? null : defaultFormOf(manifest);
  if (role.form && !form) return { ...base, state: "broken", reason: `${manifest.name} no longer has the form "${role.form}"`, form: null, release: null };
  if (!form) {
    const many = (manifest.forms?.length ?? 0) > 1;
    return { ...base, state: many ? "unpinned" : "on-paper", reason: many ? `${manifest.name} has several forms: cast the role again and say which it wears` : `${manifest.name} has no form yet`, form: null, release: null };
  }
  const current = currentReleaseOf(form);
  if (!role.release) {
    return (form.releases?.length ?? 0) === 0
      ? { ...base, state: "on-paper", reason: `the form "${form.id}" of ${manifest.name} has nothing released yet`, form, release: null }
      : { ...base, state: "unpinned", reason: `the role pins no release of "${form.id}": cast it again to pin ${current?.id ?? "one"}`, form, release: null };
  }
  const release = form.releases?.find((entry) => entry.id === role.release) ?? null;
  if (!release) return { ...base, state: "broken", reason: `the release "${role.release}" of "${form.id}" is no longer on ${manifest.name}'s record`, form, release: null };
  if (role.treeSha256 && role.treeSha256 !== release.tree.sha256) {
    return { ...base, state: "broken", reason: `the release "${release.id}" of "${form.id}" is not the one this role was cast with: its record changed`, form, release };
  }
  if (stateOf) {
    const state = stateOf(dir, release);
    if (state !== "as-released") {
      return { ...base, state: "broken", reason: `the files of "${form.id}" ${release.id} ${state === "missing" ? "are not there" : "are not what was released"}`, form, release };
    }
  }
  if (current && current.id !== release.id) {
    return { ...base, state: "behind", reason: `pinned to ${release.id}; ${manifest.name} now has ${current.id}. Cast the role again to take it`, form, release };
  }
  return { ...base, state: "ready", reason: `${manifest.name} as "${form.id}" ${release.id}`, form, release };
}

export interface Ask {
  role: string;
  actions?: string[];
  expressions?: string[];
  mouths?: string[];
  views?: string[];
  /** The script has the role look at someone, the camera or a direction. */
  gaze?: boolean;
}

/**
 * What a script asks of its cast that the cast cannot do: a role nobody
 * holds, an action or an expression the form it wears does not have.
 */
export function checkAsks(root: string, production: Production, asks: readonly Ask[]): Problem[] {
  const { roles, unread } = castSeen(root, production);
  const resolved = new Map(roles.map((entry) => [entry.role.role, entry]));
  const problems: Problem[] = [];
  asks.forEach((ask, index) => {
    const at = `$[${index}]`;
    const entry = resolved.get(ask.role);
    if (!entry) {
      if (unread) throw unread;
      problems.push({ code: "no-role", path: `${at}.role`, message: `nobody is cast as "${ask.role}"`, severity: "error" });
      return;
    }
    if (entry.state === "broken") problems.push({ code: "role-broken", path: `${at}.role`, message: `"${ask.role}": ${entry.reason}`, severity: "error" });
    if (!entry.form) return;
    const missing = cannot(entry.form, ask);
    for (const kind of ["actions", "expressions", "mouths", "views"] as const satisfies readonly (keyof FormCan)[]) {
      for (const name of missing[kind]) {
        const has = entry.form.can?.[kind] ?? [];
        problems.push({
          code: `cannot-${kind}`, path: `${at}.${kind}`, severity: "error",
          message: `"${ask.role}" (${entry.character?.name ?? "?"}, form "${entry.form.id}") has no ${kind.slice(0, -1)} "${name}"${has.length ? `: it has ${has.join(", ")}` : `: the form lists no ${kind}`}`,
        });
      }
    }
    if (ask.gaze && !entry.form.can?.gaze) {
      problems.push({
        code: "cannot-gaze", path: `${at}.gaze`, severity: "error",
        message: `"${ask.role}" (${entry.character?.name ?? "?"}, form "${entry.form.id}") cannot look anywhere but ahead: its form does not say it can (can.gaze)`,
      });
    }
  });
  return problems;
}
