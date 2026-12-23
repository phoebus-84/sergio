// One half of SigLIP 2, open: what it is given (squares of RGB, or texts) to
// one vector each. The same in the caller's thread and in one of its own.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { MediaIndexError } from "./errors.js";
import type { Ort, OrtTensor } from "./runtime.js";
import type { InstalledModel } from "./siglip.js";

export type Half = "vision" | "text";

export interface OpenHalf {
  run(given: Uint8Array[] | string[]): Promise<Float32Array[]>;
  release(): Promise<void>;
  /** It ended without being released, and answers no more. */
  readonly gone?: boolean;
}

export async function openHalf(half: Half, dir: string, model: InstalledModel, ort: Ort): Promise<OpenHalf> {
  const encode = half === "text" ? await tokens(dir, model) : null;
  const session = await ort.InferenceSession.create(join(dir, model.files[half].name), { executionProviders: ["cpu"], logSeverityLevel: 3 });

  /** The one vector per row of a run, split. */
  const rows = (results: Record<string, OrtTensor>, count: number): Float32Array[] => {
    const pooled = results.pooler_output ?? results.image_embeds ?? results.text_embeds;
    if (!pooled || pooled.data.length !== count * model.dimension) {
      throw new MediaIndexError(`the model's file does not answer one vector of ${model.dimension} numbers each (it answers ${Object.keys(results).join(", ")})`, "bad-input");
    }
    const data = pooled.data as unknown as Float32Array;
    return Array.from({ length: count }, (_, k) => data.slice(k * model.dimension, (k + 1) * model.dimension));
  };

  return {
    async run(given) {
      const count = given.length;
      if (!encode) {
        const plane = model.side * model.side;
        const input = new Float32Array(count * plane * 3);
        // From red, green, blue in turn to a plane of each, 0..255 to -1..1.
        (given as Uint8Array[]).forEach((rgb, k) => {
          for (let channel = 0; channel < 3; channel++) {
            const start = (k * 3 + channel) * plane;
            for (let i = 0; i < plane; i++) input[start + i] = rgb[i * 3 + channel]! / 127.5 - 1;
          }
        });
        return rows(await session.run({ pixel_values: new ort.Tensor("float32", input, [count, 3, model.side, model.side]) }), count);
      }
      const input = encode(given as string[]);
      const shape = [count, model.tokens];
      const feeds: Record<string, unknown> = { input_ids: new ort.Tensor("int64", input, shape) };
      // The model reads its padding too: it was trained with no mask.
      if (session.inputNames.includes("attention_mask")) feeds.attention_mask = new ort.Tensor("int64", new BigInt64Array(input.length).fill(1n), shape);
      return rows(await session.run(feeds), count);
    },
    release: () => session.release(),
  };
}

/** Texts to the model's tokens: in lower case, closed by the end mark and padded to one length, as it was trained. */
async function tokens(dir: string, model: InstalledModel): Promise<(texts: string[]) => BigInt64Array> {
  const { Tokenizer } = await import("@huggingface/tokenizers");
  const tokenizer = new Tokenizer(JSON.parse(await readFile(join(dir, model.files.tokenizer.name), "utf-8")) as object, {});
  const pad = tokenizer.token_to_id("<pad>") ?? 0;
  const end = tokenizer.token_to_id("<eos>") ?? 1;
  return (texts) => {
    const input = new BigInt64Array(texts.length * model.tokens).fill(BigInt(pad));
    texts.forEach((words, k) => {
      const { ids } = tokenizer.encode(words.toLowerCase().replace(/\s+/g, " ").trim(), { add_special_tokens: false });
      [...ids.slice(0, model.tokens - 1), end].forEach((id, i) => { input[k * model.tokens + i] = BigInt(id); });
    });
    return input;
  };
}
