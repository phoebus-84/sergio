// What turns pictures and words into vectors of one space. The index knows
// nothing else of a model.

export interface EmbedOptions {
  signal?: AbortSignal;
}

export interface Embedder {
  /** Names the model and its weights: vectors of two models are never compared. */
  readonly model: string;
  /** How many numbers a vector has. */
  readonly dimension: number;
  /** One vector per picture file, in their order. They need not be normalised. */
  pictures(files: readonly string[], options?: EmbedOptions): Promise<Float32Array[]>;
  /** One vector per text, in their order. */
  text(texts: readonly string[], options?: EmbedOptions): Promise<Float32Array[]>;
}
