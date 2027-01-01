// A gateway in a process of its own, for a test of what would stop the whole of
// it: whoever asks can end it. Says its address and its two credentials, as JSON.
//   <box> with the library in `library/`

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveToken } from "../src/auth/index.js";
import { loadConfig } from "../src/config/index.js";
import { createGateway } from "../src/server.js";

const box = process.argv[2]!;
delete process.env.AVG_LIBRARY_ROOT;
const config = loadConfig();
config.token.file = join(box, "token");
config.operatorKey.file = join(box, "operator-key");
config.libraryRoots = [join(box, "library")];
config.logging.level = "fatal";
const agent = resolveToken(config.token);
config.host = "127.0.0.1";
config.port = 0;
// As the program itself starts one: with what watches the library, and what reads by itself what changed in it.
const url = await (await createGateway(config, agent)).start();
console.log(JSON.stringify({ url, agent, person: readFileSync(config.operatorKey.file, "utf-8").trim() }));
