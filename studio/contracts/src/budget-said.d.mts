// What a settings.yaml says of a budget, and whose that is to change (budget-said.mjs, ADR-0115).

/** What the text of a settings.yaml (null: there is none) says of a budget, in one spelling: null for nothing, `unreadable` when it cannot be told. */
export declare function budgetSaid(text: string | null, parse: (text: string) => unknown): string | null;
/** Whether a text has only blank lines and comments. */
export declare function declaresNothing(text: string): boolean;
/** The reader of YAML that the process has, for `budgetChange`. */
export declare function readsSettingsBy(parse: (text: string) => unknown): void;
/** Why the agent may not have the settings.yaml called `named` say `now` (undefined: not known) where it says `was`; null when its budget stays what it is. */
export declare function budgetChange(named: string, was: string | null, now: string | null | undefined, parse?: (text: string) => unknown): string | null;
/** The text of a settings.yaml as it is now; null when there is none. */
export declare function settingsNow(file: string): string | null;
