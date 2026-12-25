export interface PlaceAnswer {
  file: string;
  kept: "a person" | "the engine";
  by: "agent" | "human";
  /** How it was refused: the error's code, or what it says; null when it was not. */
  code: string | null;
  /** Whether what was there is as it was. */
  whole: boolean;
}
/** Let a writer write in a new library, then again for each place it writes at, kept by a person and by the engine. */
export declare function everyPlace(how: { make: () => string | Promise<string>; project: string; run: (root: string) => unknown; film?: boolean; only?: RegExp }): Promise<PlaceAnswer[]>;
