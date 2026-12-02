/** The feelings a face shows, by name. Each form says which of them it can show. */
export const EXPRESSIONS = ["neutral", "happy", "sad", "angry", "surprised", "asking"] as const;
export type ExpressionName = (typeof EXPRESSIONS)[number];

export function isExpression(name: string): name is ExpressionName {
  return (EXPRESSIONS as readonly string[]).includes(name);
}

/** Where the eyes look, as a direction from the target: degrees to the right and up. Anything else is someone to look at. */
export const DIRECTIONS: Record<string, readonly [number, number]> = {
  camera: [0, 0], left: [-25, 0], right: [25, 0], up: [0, 20], down: [0, -20],
  "up-left": [-20, 15], "up-right": [20, 15], "down-left": [-20, -15], "down-right": [20, -15],
};
