/** The public key of the person who holds `operatorKey`: their id. Throws for a key that is not as the gateway makes one. */
export declare function personKeyOf(operatorKey: string): string;
/** Whether `value` is a person's key: spelled as one is, and of the group that keys are in. */
export declare function isPersonKey(value: unknown): value is string;
/** The keys remembered as found to be of the group, the oldest first: for its test. */
export declare function rememberedKeys(): string[];
/** The signature of `doc` by the person who holds `operatorKey`; `kind` says what sort of thing it is. */
export declare function signAs(operatorKey: string, kind: string, doc: object): string;
/** Whether `signature` is that of `doc` by the holder of `personKey`. Never throws. */
export declare function verifyAs(personKey: unknown, kind: string, doc: unknown, signature: unknown): boolean;
