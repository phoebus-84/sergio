export interface SchemaProblem {
  code: string;
  path: string;
  message: string;
}

/** Problems of `value` under `schema` (a part of draft 2020-12; `$ref`s resolve in `root`). */
export declare function check(root: object, schema: object | true, value: unknown, path?: string): SchemaProblem[];
/** The same, each problem given to `out.push`. */
export declare function checkInto<Out extends { push(problem: SchemaProblem): unknown }>(out: Out, root: object, schema: object | true, value: unknown, path?: string): Out;
/** Whether `value` holds: asked up to the first problem. */
export declare function holds(root: object, schema: object | true, value: unknown): boolean;
