/** The repository root this file belongs to, with symbolic links resolved. */
export declare function engineRoot(): string;

/** The command a harness runs: `bin/sergio` in this checkout. */
export declare function engineCommand(root?: string): string;

/** The release this checkout is, and the commit, when git can say. */
export declare function engineVersion(root?: string): { version: string; commit: string | null };

/** The manifest of the engine package this code is in (`engine.json` beside it), or null in a checkout. */
export declare function enginePackage(root?: string): { name: "sergio-engine"; version: string; commit?: string; contracts?: string } | null;

/**
 * Make the links a package's manifest lists and its archive does not carry
 * (a Windows package's workspaces in node_modules). Returns how many were made.
 */
export declare function ensurePackageLinks(root?: string): number;
