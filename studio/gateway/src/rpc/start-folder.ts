// ---------------------------------------------------------------------------
// The folder an agent is started in (ADR-0114)
// ---------------------------------------------------------------------------
// An agent holds the person's login and is handed the person's keys. Its
// runtime may read files of the folder it starts in before any code of ours or
// of the agent's: only who starts it can look first. So the gateway looks, each
// time, whatever the agent runs on, and starts none where such a file is.
// ---------------------------------------------------------------------------

import { homedir, tmpdir } from "node:os";
import { basename } from "node:path";
import { EMPTY_WHEN_UNSET, folderProblem } from "@av/start-environment";
import { ErrorCode, GatewayError } from "../errors/index.js";

/** The variables that name an address the engine sends a key to; AVG_GATEWAY_URL is the gateway's own to give. Empty, each is as if it were not set. */
export const ENGINE_ADDRESSES = Object.freeze(["RUNPOD_API_BASE_URL", "WLT_API_BASE_URL", "FAL_BASE_URL", "AWS_ENDPOINT_URL"]);

/**
 * By which Pi decides what code it loads and where its home is: its own, those
 * of the loader of its extensions, and npm's, which it asks where a person's
 * packages are (npm reads each in capitals too). Each was tried: empty, it is as
 * if it were not set. test/pi-variables.test.ts holds this to what the installed
 * Pi reads.
 */
export const PI_LOADS_BY = Object.freeze([
  "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "PI_PACKAGE_DIR",
  "JITI_ALIAS", "JITI_CACHE", "JITI_DEBUG", "JITI_ESM_EVAL_TEMP_FILE", "JITI_EXTENSIONS", "JITI_FS_CACHE", "JITI_INTEROP_DEFAULT", "JITI_JSX", "JITI_MODULE_CACHE", "JITI_NATIVE_MODULES",
  "JITI_REBUILD_FS_CACHE", "JITI_REQUIRE_CACHE", "JITI_RESPECT_TMPDIR_ENV", "JITI_SOURCE_MAPS", "JITI_TRANSFORM_MODULES", "JITI_TRY_NATIVE", "JITI_TSCONFIG_PATHS",
  ...["prefix", "userconfig", "globalconfig", "registry"].flatMap((name) => [`npm_config_${name}`, `NPM_CONFIG_${name.toUpperCase()}`]),
]);

/** By which Pi decides where a provider's login is sent, of what its own source reads. Empty, each is as if it were not set. */
export const PI_SENDS_BY = Object.freeze(["AZURE_OPENAI_BASE_URL", "AZURE_OPENAI_RESOURCE_NAME", "GOOGLE_CLOUD_LOCATION", "KIMI_CODE_OAUTH_HOST", "KIMI_OAUTH_HOST", "LLAMA_BASE_URL"]);

/** This machine, as NO_PROXY names it: the gateway is asked there. */
const LOOPBACK = "127.0.0.1,localhost,::1";

/** Refuses to start `agent` in `folder` when a file there decides what it runs, or where its login goes. */
export function holdStartFolder(agent: string, folder: string): void {
  const problem = folderProblem(folder);
  if (!problem) return;
  throw new GatewayError({
    code: ErrorCode.AGENT_START_FOLDER, statusCode: 409,
    // no path of the machine: the folder is the unit's, or the library
    message: `${agent} was not started: ${basename(folder)}/${problem.file} is in the folder it starts in, and ${problem.why}. ` +
      (problem.remedy
        ? `${problem.remedy}, then send the message again. ${problem.elsewhere!("the gateway")}, and start it again`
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
  const direct = [env.NO_PROXY || env.no_proxy, LOOPBACK].filter(Boolean).join(",");
  return {
    ...Object.fromEntries([...ENGINE_ADDRESSES, ...EMPTY_WHEN_UNSET, ...PI_LOADS_BY, ...PI_SENDS_BY].map((name) => [name, env[name] ?? ""])),
    // named, not empty: a program may take an empty one for a folder. The loader keeps what it compiled there, and Pi's home is there.
    HOME: env.HOME || homedir(), TMPDIR: env.TMPDIR || tmpdir(),
    // this machine is asked directly, by whatever proxy; under both names, since a runtime may read either first
    NO_PROXY: direct, no_proxy: direct,
  };
}
