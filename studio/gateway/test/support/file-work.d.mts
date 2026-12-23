export type FileWork = ["write", string, string] | ["rm", string] | ["mv", string, string];
export declare function workOn(operations: readonly FileWork[]): void;
