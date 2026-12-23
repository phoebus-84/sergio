// Type declarations for the guard of the names that address a unit (unit-address.mjs, ADR-0097).

/** The code of a name that is no unit's. */
export declare const UNIT_NAME: "UNIT_NAME";

/** Whether `name` is one folder's name: not empty, no separator, no NUL, not `.` nor `..`. */
export declare function isName(name: unknown): name is string;

/** Whether a parameter so called (`channel`, `film`, `scene`…) names a unit, or a level above one. */
export declare function namesUnit(word: string): boolean;

/** Hold every name of a unit that parameters give, by whichever words; throws a UnitNameError. */
export declare function guardUnitNames(params: object, options?: { sourceIsUnit?: boolean }): void;

/** The same of every value a request or a call carries, at any depth, but in the `free` places (`$.batch[].inputs`). */
export declare function guardUnitNamesWithin(value: unknown, options?: { free?: readonly string[] }): void;
