// No test of the gateway starts the Pi of the machine, or the one installed
// with the repository: a gateway on its default backend finds the command named
// here, which is not there. GET /health asks the Pi it finds which models it
// can run (#308), and a real one reads its person's settings and login to
// say. A test that needs a Pi names scripted-pi.mjs itself, and the ones that
// check the installed Pi's own protocol start it in a home of their own.

import { join } from "node:path";
import { tmpdir } from "node:os";

process.env.AVG_PI_COMMAND = join(tmpdir(), "sergio-gateway-tests-have-no-pi", "pi");
