// What a tool says of its model is what the model's profile says: a price in
// a tool's description, and the values its schema offers, are written by hand
// in the older tools, and each is held here to the profile. One that is made
// from the profile (falWork) has nothing of its own to hold.

import { describe, expect, it } from "vitest";
import { falWork, listProfiles, type EndpointProfile, type PriceRule } from "@av/fal-media";
import type { Integration } from "@av/integration";
import createExtension from "../extensions/index.js";
import { INTEGRATIONS } from "../src/integrations.generated.js";
import { listModels } from "../src/model-profiles.js";
import { TOOL_ROLES } from "../src/tool-roles.js";

interface Schema { description?: string; enum?: readonly unknown[]; properties?: Record<string, Schema> }
interface Tool { name: string; description: string; parameters: Schema }

const tools = new Map<string, Tool>();
createExtension(new Proxy({}, { get: (_t, key) => (key === "registerTool" ? (tool: Tool) => tools.set(tool.name, tool) : () => undefined) }) as never);

/** The profiles each tool written here sends its request to. */
const SENDS: Readonly<Record<string, RegExp>> = {
  pva_generate_minimax_h3_video: /^minimax\/h3(-max-turbo)?\/image-to-video@/,
  pva_generate_flux3_max_video: /^blackforestlabs\/flux-3-max\//,
  pva_generate_avatar_speech: /lip-sync/,
  pva_generate_model: /image-to-3d@/,
  pva_generate_motion: /motion@/,
};
/** Who chooses among several, and says no one model's price. */
const CHOOSES = ["pva_generate_image", "pva_generate_images", "pva_rig_model", "pva_comfyui_run", "pva_synthesize_speech"];

/** An integration's tool is one model's own: the one its price is of. Those of fal. */
const ofIntegrations = new Map((INTEGRATIONS as readonly Integration[]).flatMap((i) => i.tools).flatMap((tool) => {
  const price = tool.modelRoles ? tool.price?.({}) : null;
  return price?.provider === "fal" ? [[tool.name, price.model] as const] : [];
}));
const sentBy = (tool: string): EndpointProfile[] => listProfiles().filter(({ profileId }) => SENDS[tool]?.test(profileId) ?? ofIntegrations.get(tool) === profileId);

const toTheMillionth = (amount: number) => Math.round(amount * 1e6) / 1e6;
/** Every amount a price rule comes to for one of what it counts: each of its own, and one with any of its extras. */
function amountsIn(rule: PriceRule): number[] {
  const own = !("amount" in rule) ? [rule.reserve ?? 0] : typeof rule.amount === "number" ? [rule.amount] : Object.values(rule.amount.amounts);
  const extras = rule.per === "request" ? (rule.extras ?? []).map(({ add }) => add) : rule.per === "second" && rule.beyond ? [rule.beyond.add] : [];
  return [...extras, ...extras.reduce((sums, add) => [...sums, ...sums.map((sum) => toTheMillionth(sum + add))], own)];
}
/** Every amount of money a text says: "$0.05", and each of "$0.05/0.06/0.13". */
const moneyIn = (text: string): number[] => [...text.matchAll(/\$(\d+(?:\.\d+)?(?:[/–]\d+(?:\.\d+)?)*)/g)].flatMap((m) => m[1]!.split(/[/–]/).map(Number));
const camel = (name: string) => name.replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());

/** What a tool says that no profile it sends to does. */
function disagreements(tool: Tool, profiles: readonly EndpointProfile[]): string[] {
  const amounts = new Set(profiles.flatMap(({ pricing }) => amountsIn(pricing.rule)));
  const parameters = Object.entries(tool.parameters.properties ?? {});
  const prices = [tool.description, ...parameters.map(([, one]) => one.description ?? "")].flatMap(moneyIn)
    .filter((amount) => amount !== 0 && !amounts.has(amount)).map((amount) => `${tool.name} says $${amount}, and no price of its model is that`);
  const values = parameters.flatMap(([name, offered]) => {
    const taken = profiles.flatMap(({ parameterSchema }) => parameterSchema.filter((field) => camel(field.name) === name)).flatMap((field) => field.enumValues ?? []);
    return taken.length === 0 ? [] : (offered.enum ?? []).filter((value) => !taken.includes(value as string)).map((value) => `${tool.name} offers ${name} ${String(value)}, and its model does not take it`);
  });
  return [...prices, ...values];
}

describe("what a tool says of its fal model is what the profile says", () => {
  it.each([...Object.keys(SENDS), ...ofIntegrations.keys()])("%s", (name) => {
    expect(sentBy(name).length, `${name} sends to a profile there is`).toBeGreaterThan(0);
    expect(disagreements(tools.get(name)!, sentBy(name))).toEqual([]);
  });

  it("and no tool that could ask a fal model is left out", () => {
    const fal = new Set<string>(listModels("/no-library-here", { provider: "fal" }).models.flatMap(({ roles }) => roles ?? []));
    const asking = Object.entries(TOOL_ROLES).filter(([, { asks }]) => Object.values(asks).some(({ role }) => fal.has(role))).map(([name]) => name);
    const integrated = (INTEGRATIONS as readonly Integration[]).flatMap(({ tools: its }) => its.map(({ name }) => name as string));
    expect(asking.filter((name) => !(name in SENDS) && !integrated.includes(name) && !CHOOSES.includes(name)), "say in SENDS which profiles it sends to").toEqual([]);
  });

  it("so a price or a value that is not the profile's is found", () => {
    const [profile] = sentBy("pva_generate_wan_video");
    const says = (description: string, values: string[]): Tool => ({ name: "t", description, parameters: { properties: { resolution: { enum: values } } } });
    expect(disagreements(says("$0.10 at 720p, $0.05–0.075", ["480p", "720p"]), [profile!])).toEqual([]);
    expect(disagreements(says("$0.11 at 720p", ["480p", "8K"]), [profile!])).toEqual(["t says $0.11, and no price of its model is that", "t offers resolution 8K, and its model does not take it"]);
    const { terms, parameters } = falWork(profile!, { capability: "video.generate", folder: "assets/video/x" });
    expect(disagreements({ name: "t", description: terms, parameters: parameters as Schema }, [profile!])).toEqual([]);
  });
});
