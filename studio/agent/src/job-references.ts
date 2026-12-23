// ---------------------------------------------------------------------------
// A declared job is held to the files it will read (ADR-0095)
// ---------------------------------------------------------------------------
// A job is given names: a folder, a glob, a list, a word its declaration puts
// in a path. How a call spells them says little. So the door for a
// reference-only picture stands where they have become files: prepareBatch
// has found every file each unit is sent, and nothing has run nor been
// reserved. Each of those files is tried, by its real path and its bytes,
// however many they are, and each file a list among them names.
//
// On another machine a unit has those files and no other. Here it has the
// disk besides, and two things say that its files are not all it may read: a
// text the call gives it that is none of its inputs, and a declaration with
// no input at all. What such a job reads cannot be said before it runs, so it
// does not run here while the project keeps a reference-only picture. There
// is no list of jobs let through: a declaration says it by naming its inputs.
//
// A command that opens a path written in its own declaration, or in the
// kit's script, is not seen: a command run here is a shell, and no shell is
// held. approvedLocalShell is the agent's word that it asked the operator;
// nothing checks it.
// ---------------------------------------------------------------------------

import { existsSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { placeholdersIn, type JobDeclaration, type PreparedBatch } from "@av/jobs";
import { referenceLook, type ReferenceLook } from "@studio/contracts/src/research.mjs";
import { projectAt, refusalInFolder, refusalOfFile } from "./reference-door.js";

/** What the refusal of a job whose files are not all known says of it. */
export const UNRESOLVED = "cannot be said before it runs";

const AFTER = "Nothing was started";

/** Two places in one input ("{a.png,/elsewhere/b.png}"): the second is not in the unit's folder, whatever the first is. */
const LEAVES = /[{,](\/|\.\.(\/|$|[,}]))/;

/** The texts of a job that are not among its inputs, for these values: what it does with them is its own. */
function undeclared(job: JobDeclaration, params: Record<string, string>): string[] {
  const inputs = new Set(job.inputs.filter((input) => !input.startsWith("!")).flatMap((input) => placeholdersIn(input)));
  return Object.entries(params).filter(([name, value]) => value !== "" && job.params[name]?.type === "string" && (!inputs.has(name) || LEAVES.test(value))).map(([name]) => name);
}

/** The door of one call: its projects' records are read once. */
export function jobReferences(root: string, { job, kit, units }: PreparedBatch, channel?: string): {
  /** Throw when a file the job will read is a reference-only picture. */
  refuseFiles(): void;
  /** Throw when it runs `here`, wholly or in its final step, and what it reads cannot be said. */
  refuseUnresolved(here: "all" | "final" | "none"): void;
} {
  const looks = new Map<string | undefined, ReferenceLook>();
  const lookOf = (project: string | undefined): ReferenceLook => {
    if (!looks.has(project)) looks.set(project, referenceLook(root, project));
    return looks.get(project)!;
  };
  const real = realpathSync(root);
  /** The projects a path is in, by how it is written and by where it is. */
  const projectsAt = (path: string): (string | undefined)[] => [projectAt(root, path), ...(existsSync(path) ? [projectAt(real, realpathSync(path))] : [])];
  const projects = [...new Set([channel, ...units.flatMap(({ dir }) => projectsAt(dir))])].filter((one): one is string => one !== undefined);
  const refusal = (file: string, named: string): string | null => {
    for (const project of new Set([...projects, ...projectsAt(file), undefined])) {
      const kept = lookOf(project).refusal(file, named);
      if (kept) return kept;
    }
    return null;
  };
  const keeps = (): boolean => projects.some((project) => lookOf(project).keeps());
  return {
    refuseFiles() {
      // With no such picture in the project, a list that cannot be read hides none of it.
      const reach = { unsure: keeps() ? "refuse" : "leave" } as const;
      const tried = new Set<string>();
      for (const { of, files } of [{ of: "the kit", files: kit }, ...units.map(({ id, files }) => ({ of: `unit ${id}`, files }))]) {
        for (const { rel, local } of files) {
          if (tried.has(local)) continue;
          tried.add(local);
          const kept = refusalOfFile(refusal, local, rel, reach);
          if (kept) throw new Error(`${job.name}, ${of}: ${kept}. ${AFTER}`);
        }
      }
    },
    refuseUnresolved(here) {
      if (here === "none" || !keeps()) return;
      const why = (unit: PreparedBatch["units"][number]): string | null => {
        const texts = undeclared(job, unit.params).filter((name) => here === "all" || placeholdersIn(job.final!.command).includes(name));
        if (texts.length > 0) return `is given ${texts.join(", ")}, which ${texts.length > 1 ? "are" : "is"} not one of its declared inputs`;
        return here === "all" && job.inputs.length === 0 ? "declares no inputs" : null;
      };
      for (const unit of units) {
        const said = why(unit);
        if (said) {
          throw new Error(`${job.name}, unit ${unit.id}: it runs on this machine and ${said}, so what it reads ${UNRESOLVED}, and ${projects.join(", ")} keeps pictures as references only. ` +
            `Name what it reads in the declaration's \`inputs\`; for a text that is no file, a title, put it in a file of the unit and name that file in the declaration's \`inputs\` (or make it an enum or a number). Or run it on another machine, which has only the files it is sent. ${AFTER}`);
        }
        // The final step reads the folder its results land in, when it says so.
        if (job.final && placeholdersIn(job.final.command).includes("output") && existsSync(unit.outputDir)) {
          const kept = refusalInFolder({ refusal: (file, named) => refusal(file, named ?? basename(file)) }, unit.outputDir, basename(unit.outputDir), { most: Infinity });
          if (kept) throw new Error(`${job.name}, unit ${unit.id}: its final step reads the folder its results land in, and ${kept}. ${AFTER}`);
        }
      }
    },
  };
}
