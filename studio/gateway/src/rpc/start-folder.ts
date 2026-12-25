// ---------------------------------------------------------------------------
// The folder an agent is started in (ADR-0114)
// ---------------------------------------------------------------------------
// An agent holds the person's login and is handed the person's keys. Its
// runtime may read files of the folder it starts in before any code of ours or
// of the agent's: only who starts it can look first. So the gateway looks, each
// time, whatever the agent runs on, and starts none where such a file is.
// ---------------------------------------------------------------------------

import { basename } from "node:path";
import { EMPTY_WHEN_UNSET, folderProblem } from "@av/start-environment";
import { ErrorCode, GatewayError } from "../errors/index.js";

/** The variables that name an address the engine sends a key to; AVG_GATEWAY_URL is the gateway's own to give. Empty, each is as if it were not set. */
export const ENGINE_ADDRESSES = Object.freeze(["RUNPOD_API_BASE_URL", "WLT_API_BASE_URL", "FAL_BASE_URL", "AWS_ENDPOINT_URL"]);

/** Refuses to start `agent` in `folder` when a file there decides what it runs, or where its login goes. */
export function holdStartFolder(agent: string, folder: string): void {
  const problem = folderProblem(folder);
  if (!problem) return;
  throw new GatewayError({
    code: ErrorCode.AGENT_START_FOLDER, statusCode: 409,
    // no path of the machine: the folder is the unit's, or the library
    message: `${agent} was not started: ${basename(folder)}/${problem.file} is in the folder it starts in, and ${problem.why}. ` +
      (problem.name
        ? `Take ${problem.name} out of that file, then send the message again; if it is yours, \`export ${problem.name}=…\` in the shell you start the gateway from, and start it again`
        : "Move that file out of the library, then send the message again"),
    details: { file: problem.file },
  });
}

/**
 * This process's own word on every name that says where a key goes, what a
 * program loads or whom it believes: as it has them, and empty where it has
 * none. What is in an agent's environment is not replaced by a file's.
 */
export function ownWord(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries([...ENGINE_ADDRESSES, ...EMPTY_WHEN_UNSET].map((name) => [name, env[name] ?? ""]));
}
