/** The public key of the person who holds `operatorKey`: their id. */
export declare function personKeyOf(operatorKey: string): string;
/** Whether `value` is spelled as a person's key is, and is none that anybody can sign with. */
export declare function isPersonKey(value: unknown): value is string;
/** The signature of `doc` by the person who holds `operatorKey`; `kind` says what sort of thing it is. */
export declare function signAs(operatorKey: string, kind: string, doc: object): string;
/** Whether `signature` is that of `doc` by the holder of `personKey`. Never throws. */
export declare function verifyAs(personKey: unknown, kind: string, doc: unknown, signature: unknown): boolean;
