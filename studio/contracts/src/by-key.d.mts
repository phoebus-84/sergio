// Type declarations for by-key.mjs.
import type { Judge, Standing } from "./people.mjs";

/** The judge of a channel that is not shared: by the operator key, and not at all with none. */
export declare function byKeyAlone(key: string | null | undefined): Judge;
/** Whose a decision is, for a sentence. */
export declare function whoseDecision(standing: Standing): string;
/** That a person took a stage for the agent, as the record it is judged by. */
export declare function leaseDecision(lease: Record<string, unknown>, episode: string): Record<string, unknown>;
