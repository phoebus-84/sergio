// ---------------------------------------------------------------------------
// What a unit's files say of models that nobody follows, said where it is paid (ADR-0096)
// ---------------------------------------------------------------------------
// A name in `models` that is no kind of work is a choice somebody meant to
// make. Whatever is taken in its place is taken all the same, and paid; so
// every tool that asks a model says it, before anything is reserved and in
// its answer, with the model it uses and why, and an estimate of the call
// does too. It is put round every tool where the extension registers them, so
// that no tool can leave it out.
//
// `modelAsked` is told of each model by the one place that chooses it
// (model-choice.ts). This module imports none of this workspace's that asks
// for a model: they import it.
// ---------------------------------------------------------------------------

import { AsyncLocalStorage } from "node:async_hooks";
import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";

interface Answer { isError?: boolean; content?: { type: string; text?: string }[]; details?: unknown }
/** In the answer's own text, where whoever reads only its first part has it. */
function alsoSaying(answer: Answer, text: string): Answer {
  const content = [...(answer.content ?? [])];
  const first = content.findIndex((part) => part.type === "text");
  if (first < 0) return { ...answer, content: [...content, { type: "text", text }] };
  content[first] = { ...content[first]!, text: `${content[first]!.text ?? ""}\n${text}` };
  return { ...answer, content };
}

const listening = new AsyncLocalStorage<(binding: ModelBinding) => void>();

/** A model was chosen: told to the call in progress, where it has something to say of it. */
export function modelAsked(binding: ModelBinding): void {
  listening.getStore()?.(binding);
}

/** Why a model is the one used, in a few words. */
export function whyThis({ rule, from }: Pick<ModelBinding, "rule" | "from">): string {
  switch (rule) {
    case "call": return `the call names it${from ? ` (${from})` : ""}`;
    case "tool": return "the tool is that model's";
    case "unit": return `${from ?? "the unit"} says so`;
    case "pipeline": return `the pipeline ${from ?? ""} says so`.replace("  ", " ");
    case "default": return "the studio's default";
  }
}

/** What a tool is, as far as this turns on it: what it asks a model for, and how it picks one. */
export interface Asking {
  asks: Readonly<Record<string, { role: string }>>;
  picks?: { how: string; by?: string } | undefined;
}

export interface PassedOver {
  /** The tools that ask a model, by name. */
  roles: () => Readonly<Record<string, Asking>>;
  /** What the unit's files hold that no choice follows, each a sentence. */
  passedOver: (params: Readonly<Record<string, unknown>>) => string[];
  /** The tool that says what another would cost. */
  estimate: string;
}

type Params = Readonly<Record<string, unknown>>;
type Execute = (id: string, params: Params, signal: unknown, onUpdate: ((told: unknown) => void) | undefined, ...more: unknown[]) => Promise<Answer>;
interface Tool { name: string; execute: Execute }

/** Whom a call that chooses nothing uses. */
function itsOwn({ picks }: Asking, params: Params, answer?: Answer): string | null {
  if (picks?.how === "call") return `This call uses the one its call names (${picks.by}${typeof params[picks.by!] === "string" ? `: ${params[picks.by!] as string}` : ""})`;
  if (picks !== undefined && picks.how !== "own") return null;
  const calls = ((answer as { details?: { calls?: { model?: string }[] } } | undefined)?.details?.calls ?? []).flatMap(({ model }) => (model ? [model] : []));
  return `This call uses the tool's own model${calls.length > 0 ? ` (${[...new Set(calls)].join(", ")})` : ""}, whatever is chosen`;
}

/** The extension's API, with every tool that asks a model, and the estimate of one, made to say what the unit's files hold that is passed over. */
export function sayingPassedOver<T extends object>(api: T, { roles, passedOver, estimate }: PassedOver): T {
  const registerTool = (tool: Tool) => (api as unknown as { registerTool(tool: Tool): unknown }).registerTool({
    ...tool,
    async execute(id, params, signal, onUpdate, ...more) {
      const call = () => tool.execute(id, params, signal, onUpdate, ...more);
      const estimates = tool.name === estimate;
      const asked = (estimates ? params?.params ?? {} : params) as Params;
      const asking = Object.entries(roles()).find(([name]) => name === (estimates ? params?.tool : tool.name))?.[1];
      const over = asking ? passedOver(asked) : [];
      if (!asking || over.length === 0) return call();
      const warned = over.map((one) => `⚠️ ${one}`);
      const used: string[] = [];
      const tell = (...lines: string[]) => onUpdate?.({ content: [{ type: "text", text: lines.join("\n") }], details: {} });
      const own = itsOwn(asking, asked);
      if (!estimates) tell(...warned, ...(own ? [own] : []));
      const all = (answer?: Answer) => {
        const says = used.length > 0 ? used : [itsOwn(asking, asked, answer)].filter((line): line is string => line !== null);
        return [...warned, ...says].join("\n");
      };
      try {
        const answer = await listening.run((binding) => {
          const line = `This call uses ${binding.model ?? "the voice worker's model"} for ${binding.role}: ${whyThis(binding)}`;
          if (used.includes(line)) return;
          used.push(line);
          if (!estimates) tell(line);
        }, call);
        return alsoSaying(answer, all(answer));
      } catch (error) {
        if (error instanceof Error) error.message += `\n${all()}`;
        throw error;
      }
    },
  });
  return new Proxy(api, {
    get: (target, name) => {
      if (name === "registerTool") return registerTool;
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
