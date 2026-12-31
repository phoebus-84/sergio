// A process that asks for a set of a place, for shared-place-sets.test.ts.
// Its Atlas is the one of the test, on this machine: each request is handed to
// the address it is given, and no other is asked.
//   <root> <address> <tool> <params as JSON>

import { AtlasClient, FAKE_API_ROOT, NoopSleeper, type HttpRequest, type HttpResponse } from "@av/worldlabs-atlas";

const [root, address, name, params] = process.argv.slice(2) as [string, string, string, string];
process.env.AVG_LIBRARY_ROOT = root;
const { registerLocationTools } = await import("../src/location-tools.js");

const ask = async <T>(asked: object): Promise<T> => await (await fetch(address, { method: "POST", body: JSON.stringify(asked) })).json() as T;
interface Tool { name: string; execute: (...args: unknown[]) => Promise<{ content: { text: string }[] }> }
const tools = new Map<string, Tool>();
registerLocationTools({ registerTool: (tool: Tool) => tools.set(tool.name, tool) } as never, {
  client: () => new AtlasClient({
    config: { apiKey: "a-key-for-tests", baseUrl: FAKE_API_ROOT, maxRetries: 0 }, sleeper: new NoopSleeper(),
    transport: { request: ({ body, ...request }: HttpRequest) => ask<HttpResponse>({ request, ...(body === undefined ? {} : typeof body === "string" ? { text: body } : { bytes: Buffer.from(body).toString("base64") }) }) },
    fetchBytes: async (url) => new Uint8Array(Buffer.from((await ask<{ bytes: string }>({ url })).bytes, "base64")),
  }),
});
const said = await tools.get(name)!.execute("call", JSON.parse(params), undefined, undefined, {}).then(({ content }) => ({ made: true, text: content[0]!.text }), (error: Error) => ({ made: false, text: error.message }));
process.stdout.write(JSON.stringify(said));
