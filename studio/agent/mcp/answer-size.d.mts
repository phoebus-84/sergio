export declare const MAX_SIZE: Readonly<{ updateText: number; updateDetails: number; updates: number; content: number; details: number; error: number }>;
export declare function sizeOf(value: unknown): number;
export declare function shortened(text: string, most: number, places?: readonly string[]): string;
export declare function boundedUpdate(update: { text: string | null; details?: unknown }, places?: readonly string[]): { text: string | null; details?: unknown; cut?: true };
export declare function boundedAnswer(answer: { content: readonly { type: string; [key: string]: unknown }[]; details: unknown }, places?: readonly string[]): { content: { type: string; [key: string]: unknown }[]; details: unknown; cut: ("content" | "details")[] };
