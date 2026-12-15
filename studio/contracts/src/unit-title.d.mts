// Type declarations for a unit's title and the name a client shows (#207).

/** The title a unit's manifest holds, or null when it holds none. */
export declare function unitTitle(manifest: unknown): string | null;

/** The name a client shows for a unit: its title, else its slug. */
export declare function unitName(unit: { slug: string; title: string | null | undefined }): string;
