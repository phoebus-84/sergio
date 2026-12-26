// The agent's tools in a process of their own, long-lived, as the MCP server's
// is: told by message which to call, it answers how that ended. For the tests
// of two processes of the engine on one library (AVG_LIBRARY_ROOT).

import { agentsProcess } from "@studio/contracts/src/doors.mjs";
import { stepPerCall } from "../../../agent/src/run-context.js";
import { registerFilmTools } from "../../../agent/src/film-tools.js";
import { registerWorkspaceTools } from "../../../agent/src/workspace-tools.js";

type Tool = { name: string; execute: (...asked: unknown[]) => Promise<{ details: unknown; isError?: boolean; content: { text: string }[] }> };
const tools = new Map<string, Tool>();
agentsProcess();
const api = stepPerCall({ registerTool: (tool: Tool) => tools.set(tool.name, tool) } as never, () => process.env.AVG_LIBRARY_ROOT!) as never;
for (const register of [registerWorkspaceTools, registerFilmTools]) register(api);

process.on("message", ({ tool, params }: { tool: string; params: object }) => {
  tools.get(tool)!.execute("1", params, undefined, undefined, {}).then(
    (answer) => process.send!({ failed: Boolean(answer.isError), details: answer.details, text: answer.content[0]!.text }),
    (error: Error & { code?: string }) => process.send!({ failed: true, code: error.code, text: error.message }),
  );
});
process.send!("ready");
