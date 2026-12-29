// A gateway a test starts on its default backend finds a stand-in, never the
// Pi of the machine or the one installed with the repository. Two files start
// the installed Pi on purpose, to hold its own protocol and variables
// (pi-rpc-installed.test.ts, pi-variables.test.ts): offline, with no prompt, in
// homes of their own.

import { fileURLToPath } from "node:url";

process.env.AVG_PI_COMMAND = fileURLToPath(new URL("./stand-in-pi.mjs", import.meta.url));
