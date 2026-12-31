/** A job noted for a 3D set: `set`, the set's folder as a path of its level; `step`, null when its note cannot be read; `by`, the episode that asked, null for a film's. */
export interface SetJobNoted { set: string; step: string | null; by: string | null }

/** The jobs noted in the folder of a level that are not over. */
export declare function setJobsIn(level: string): Promise<SetJobNoted[]>;

/** The first job noted for a set that is at one of the paths `targets`, or in one; null when none is. */
export declare function setJobAt(root: string, levelDir: string, targets: readonly string[]): Promise<SetJobNoted | null>;
