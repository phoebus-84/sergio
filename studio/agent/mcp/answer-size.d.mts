export declare const MAX_SIZE: Readonly<{ updateText: number; updateDetails: number; updates: number; content: number; details: number; error: number }>;
export declare function sizeOf(value: unknown): number;
export declare function shortened(text: string, most: number): string;
export declare function boundedUpdate(update: { text: string | null; details?: unknown }): { text: string | null; details?: unknown; cut?: true };
export declare function boundedAnswer(answer: { content: readonly { type: string; [key: string]: unknown }[]; details: unknown }): { content: { type: string; [key: string]: unknown }[]; details: unknown; cut: ("content" | "details")[] };
export declare function withoutLibraryPlace<T>(value: T, root: string): T;
export declare function placeIn(place: string): string;
export declare function asJson(value: unknown): unknown;
export declare function partsOf(content: unknown): { type: string; [key: string]: unknown }[];
