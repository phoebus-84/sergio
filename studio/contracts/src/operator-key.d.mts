export declare const OPERATOR_KEY_ENV: "AVG_OPERATOR_KEY_FILE";
export declare const HEADLESS_ENV: "AVG_HEADLESS";
export declare function readOperatorKey(file: string): string | null;
/** The file a key was read from in this process, or null. */
export declare function placeOfKey(key: string): string | null;
