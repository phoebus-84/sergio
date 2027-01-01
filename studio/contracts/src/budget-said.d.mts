// What a settings.yaml says of a budget, and whose that is to change (budget-said.mjs, ADR-0115).

/** What the text of a settings.yaml (null: there is none) says of a budget, in one spelling: null for nothing, `unreadable` when it cannot be told. */
export declare function budgetSaid(text: string | null, parse: (text: string) => unknown): string | null;
/** Whether a text has only blank lines and comments. */
export declare function declaresNothing(text: string): boolean;
/** The reader of YAML that the process has, for `budgetChange`: with none, no settings that say anything are the agent's to write. */
export declare function readsSettingsBy(parse: (text: string) => unknown): void;
/** The one that was said; undefined when none was. */
export declare function readsSettings(): ((text: string) => unknown) | undefined;
/** The text of what is to be written, of bytes as of a string. */
export declare function textHeld(content: string | ArrayBufferView): string;
/** Why the agent may not have the settings.yaml called `named` say `now` (undefined: not known) where it says `was`; null when its budget stays what it is. */
export declare function budgetChange(named: string, was: string | null, now: string | null | undefined, parse?: (text: string) => unknown): string | null;
/** The text of a settings.yaml as it is now; null when there is none. */
export declare function settingsNow(file: string): string | null;
/** The text of a settings.yaml, of a regular file no longer than one is: throws for any other. */
export declare function readSettingsSync(file: string): string;
/** Whether what is at the place of a settings.yaml is there and is not one: no regular file, or longer than any. */
export declare function isNoSettings(file: string): boolean;
/** What is said of it to who may not change it. */
export declare const NO_SETTINGS: string;
