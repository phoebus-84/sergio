/** Whether a text has the shape of a key or a password a service gives, in any of its parts. */
export declare function keyShaped(text: string): boolean;
/** Whether a value read from a file may be named in an answer: it has the shape of an id (`model`: of a provider's model) and not a key's. */
export declare function nameable(value: unknown, as?: "name" | "model"): boolean;
