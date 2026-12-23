// Type declarations for the guard of the names that address a unit (unit-address.mjs).

/** The code of a name that no folder of the library has. */
export declare const UNIT_NAME: "UNIT_NAME";
/** The code of a name whose folder is, through a link, outside the library. */
export declare const UNIT_OUTSIDE: "UNIT_OUTSIDE";

/** The names of a unit, or of a level above one, as a caller gave them: not yet known to be strings. */
export interface UnitNames {
  channel?: unknown;
  series?: unknown;
  episode?: unknown;
  /** A channel's shared material, beside its series (ADR-0035). */
  source?: unknown;
}

/** Whether `name` is one folder's name: not empty, no separator, no NUL, not `.` nor `..`. */
export declare function isName(name: unknown): name is string;

/** Whether a parameter so called (`channel`, `film`, `scene`…) names a unit, or a level above one. */
export declare function namesUnit(word: string): boolean;

/** Hold the names to the library, by what they are and by where they lead; throws a UnitNameError. */
export declare function guardUnitNames(root: string, unit: UnitNames): Promise<void>;

/** The same of every unit that a request's or a tool's parameters name, by whichever words (`film`, `scene`, `project`…). */
export declare function guardNamedUnits(root: string, params: object): Promise<void>;
