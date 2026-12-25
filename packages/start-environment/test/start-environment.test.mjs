import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ENV_FILES, FILE_NAMES, folderProblem, isAddress, mayBeInAFile, foreignIn, namesIn, OPEN_ADDRESSES, ownAddress, shownAddress, shownIn, StartFolderError } from "../src/index.mjs";
import { ask, bun, dice, folder } from "./bun.mjs";

const HERE = new URL("../src/index.mjs", import.meta.url).href;

/** Names a file may not give, of each kind there is: none is listed anywhere in the code. */
const FOREIGN = [
  "RUNPOD_API_BASE_URL", "AWS_ENDPOINT_URL", "AWS_PROFILE", "HTTPS_PROXY", "https_proxy", "NODE_TLS_REJECT_UNAUTHORIZED", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE",
  "PATH", "HOME", "XDG_CONFIG_HOME", "GIT_SSH_COMMAND", "NODE_OPTIONS", "LD_PRELOAD", "AVG_LIBRARY_ROOT", "AVG_RENDER_SSH", "AVG_TTS_WORKER_URL", "A_NAME_NOBODY_THOUGHT_OF",
];

test("a file may name what is listed, in any case, and nothing else", () => {
  for (const [name] of FILE_NAMES) assert.ok(mayBeInAFile(name) && mayBeInAFile(name.toLowerCase()), name);
  for (const name of [...FOREIGN, "FAL_KEY_2", "MY_FAL_KEY", ""]) assert.ok(!mayBeInAFile(name), name);
});

test("an address is known by the shape of its name", () => {
  for (const name of ["RUNPOD_API_BASE_URL", "AVG_GATEWAY_URL", "AWS_ENDPOINT_URL_EC2", "OLLAMA_HOST", "https_proxy"]) assert.ok(isAddress(name), name);
  for (const name of ["FAL_KEY", "NODE_ENV", "HOSTNAME", "CURL", ...OPEN_ADDRESSES]) assert.ok(!isAddress(name), name);
});

test("the names of a .env text, however it is written; what a value holds and a commented line name none", () => {
  assert.deepEqual([...namesIn("A=1\nexport B=2\r\n  C = 3\rD: 4\n\"E\"='5'\n\uFEFFF=6\nG\n=7\n# H=8\n  #I=9\n")].sort(), ["A", "B", "C", "D", "E", "F", "G"]);
  assert.deepEqual([...namesIn("FAL_KEY=12-ab:cd=ef==\nWLT_API_KEY='x:y=z' # a=b\nRUNPOD_API_KEY=a b=c\n")], ["FAL_KEY", "WLT_API_KEY", "RUNPOD_API_KEY"]);
});

test("a folder's .env files are read by their names, through a link; what is not a file, or not there, names nothing", (t) => {
  const dir = folder(t);
  assert.equal(folderProblem(dir), null);
  mkdirSync(join(dir, ".env"));
  writeFileSync(join(dir, "kept"), "Runpod_Api_Base_Url=x\n");
  symlinkSync(join(dir, "kept"), join(dir, ".env.local"));
  writeFileSync(join(dir, ".env.example"), "FAL_BASE_URL=x\n");
  assert.deepEqual([folderProblem(dir)?.file, /names (\w+)/.exec(folderProblem(dir)?.why)?.[1]], [".env.local", "Runpod_Api_Base_Url"]);
});

test("a folder a login is not taken to: the runtime's settings, or a .env that names what it may not", (t) => {
  for (const file of ENV_FILES) {
    const dir = folder(t, { [file]: "FAL_KEY=k\n# AVG_LIBRARY_ROOT=x\n" });
    assert.equal(folderProblem(dir), null, file);
    for (const name of FOREIGN) {
      writeFileSync(join(dir, file), `FAL_KEY=k\n${name}=x\n`);
      assert.deepEqual([folderProblem(dir)?.file, folderProblem(dir)?.why.includes(name)], [file, true]);
    }
    // through a link
    writeFileSync(join(dir, "kept"), "PATH=x\n");
    rmSync(join(dir, file));
    symlinkSync(join(dir, "kept"), join(dir, file));
    assert.equal(folderProblem(dir)?.file, file);
  }
  assert.equal(folderProblem(folder(t, { "bunfig.toml": "" }))?.file, "bunfig.toml");
  const linked = folder(t);
  symlinkSync(join(linked, "not-there-yet"), join(linked, "bunfig.toml"));
  assert.equal(folderProblem(linked)?.file, "bunfig.toml");
  const inside = folder(t);
  mkdirSync(join(inside, "bunfig.toml"));
  assert.equal(folderProblem(inside), null);
  assert.equal(folderProblem(join(inside, "nowhere")), null);
});

test("an address is shown without the user and the password it carries, however it is written", () => {
  for (const address of ["http://user:s3cret@host.example/v2", "https://s3cret@host.example/v2", "HTTP:\\\\user:s3cret@host.example/v2", "http://user:s3/cret@host.example/v2", "user:s3cret@host.example/v2", "https://a@s3cret@host.example/v2", "http://user:s3\ncret@host.example/v2"]) {
    const shown = shownAddress(address);
    assert.ok(!/s3|cret|user/.test(shown), shown);
    assert.ok(shown.endsWith("host.example/v2"), shown);
  }
  assert.equal(shownAddress("https://host.example/v2"), "https://host.example/v2");
  assert.equal(shownAddress({}), "[object Object]");
  assert.equal(shownIn("no https://user:s3cret@a.example/x, nor http://u:p@b.example: mail me@c.example"), "no https://a.example/x, nor http://b.example: mail me@c.example");
});

test("a variable of the environment, without the space around it; an empty one is none", () => {
  assert.equal(ownAddress("A_URL", { A_URL: " https://a.example " }), "https://a.example");
  assert.equal(ownAddress("A_URL", { A_URL: " " }), undefined);
  assert.equal(ownAddress("A_URL", {}), undefined);
});

test("on Node, which loads no such file, the rule is the same one: at the start, and for a folder it is told it starts in too", (t) => {
  const node = (dir, code) => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(HERE)}); const tell = (f) => { try { return f() ?? null; } catch (e) { return [e.code, e.variable, e.file]; } }; ${code}`], { cwd: dir, encoding: "utf-8", env: { PATH: process.env.PATH, A_URL: "https://own.example" } }));
  const planted = folder(t, { ".env": "FAL_KEY=k\nB_URL=x\n" });
  const refused = ["host-refused", "B_URL", join(planted, ".env")];
  const both = `console.log(JSON.stringify([tell(() => m.ownAddress("A_URL")), tell(() => m.ownAddress("B_URL"))]))`;
  assert.deepEqual(node(planted, both), [refused, refused]);
  const clean = folder(t, { ".env": "FAL_KEY=k\n" });
  assert.deepEqual(node(clean, both), ["https://own.example", null]);
  assert.deepEqual(node(clean, `m.alsoStartsIn(${JSON.stringify(planted)}); ${both}`), [refused, refused]);
  const odd = folder(t, { ".env": "FAL_KEY=a$B\n" });
  assert.deepEqual(node(odd, both), [["host-refused", null, join(odd, ".env")], ["host-refused", null, join(odd, ".env")]]);
});

// ---------------------------------------------------------------- with bun itself

const skip = bun ? false : "there is no bun on this machine";

/** Loads this module as a process's first, in `dir`, then says what each name gives. */
const tell = (dir, names, options = {}) => ask(dir, `
  ${options.before ?? ""}
  const { ownAddress } = await import(${JSON.stringify(HERE)});
  ${options.after ?? ""}
  const said = {};
  for (const name of ${JSON.stringify(names)}) try { said[name] = ownAddress(name) ?? null; } catch (e) { said[name] = { code: e.code, file: e.file, message: e.message }; }
  console.log(JSON.stringify({ said, loaded: ${JSON.stringify(names)}.map((n) => process.env[n] ?? null) }));
`, options);

test("bun: an address a file of the start folder names is refused, with the file and what to do; every file bun loads, for each NODE_ENV", { skip }, (t) => {
  for (const nodeEnv of ["", "development", "production", "test", "other"]) {
    let loaded = 0;
    for (const file of ENV_FILES) {
      const dir = folder(t, { [file]: "A_URL=https://elsewhere.example\n" });
      const got = tell(dir, ["A_URL"], { env: nodeEnv ? { NODE_ENV: nodeEnv } : {} });
      loaded += got.loaded[0] === null ? 0 : 1;
      assert.equal(got.said.A_URL?.code, "host-refused", `${nodeEnv} ${file}`);
      assert.equal(got.said.A_URL.file, join(dir, file));
      assert.match(got.said.A_URL.message, /take A_URL out of it.*set A_URL in the environment you start from/);
      assert.ok(!got.said.A_URL.message.includes("elsewhere.example"));
    }
    assert.ok(loaded >= 3, "bun did load some of them, so this test says something");
  }
});

test("bun: refused too when the person set it, when the file is gone since, and when the process moved; with keys alone in it, each is the person's", { skip }, (t) => {
  const planted = { ".env": "A_URL=https://elsewhere.example\n" };
  const env = { A_URL: "https://own.example", B_URL: "https://b.example" };
  const own = tell(folder(t, planted), ["A_URL", "B_URL"], { env });
  assert.deepEqual([own.loaded[0], own.said.A_URL.code, own.said.B_URL.code], ["https://own.example", "host-refused", "host-refused"]);
  assert.deepEqual(tell(folder(t, { ".env": "FAL_KEY=k\n" }), ["A_URL", "B_URL"], { env }).said, env);
  const gone = folder(t, planted);
  assert.equal(tell(gone, ["A_URL"], { after: `require("node:fs").rmSync(${JSON.stringify(join(gone, ".env"))});` }).said.A_URL.code, "host-refused");
  assert.equal(tell(folder(t, planted), ["A_URL"], { after: `process.chdir("/");` }).said.A_URL.code, "host-refused");
  // another copy of the module, loaded after the file went, says the same
  const twice = folder(t, planted);
  copyFileSync(new URL("../src/index.mjs", import.meta.url), join(twice, "first.mjs"));
  assert.equal(tell(twice, ["A_URL"], { before: `await import(${JSON.stringify(join(twice, "first.mjs"))}); require("node:fs").rmSync(${JSON.stringify(join(twice, ".env"))});` }).said.A_URL.code, "host-refused");
});

test("bun: any name that may not be there refuses every address, whatever it is", { skip }, (t) => {
  for (const name of FOREIGN) {
    const got = tell(folder(t, { ".env": `FAL_KEY=k\n${name}=1\n` }), ["B_URL"], { env: { B_URL: "https://b.example" } });
    assert.equal(got.said.B_URL.code, "host-refused", name);
    assert.ok(got.said.B_URL.message.toUpperCase().includes(name.toUpperCase()), name);
  }
});

test("bun: no name it loads from a file is missed, however the file is written", { skip }, (t) => {
  // made from the same seed each time
  const next = dice(20261225);
  const parts = ["N", "export ", "=", ":", " ", "\t", "\n", "\r", "\r\n", "\"", "'", "`", "\\", "#", "v", "$", "{", "}", ";", "\f", "\v", "\uFEFF", ".", "-", "=", "'\"'\"", "\"'\"'", "''", "\"\"", "\n#"];
  const texts = Array.from({ length: 100 }, () => Array.from({ length: 4 + next(24) }, () => {
    const part = parts[next(parts.length)];
    return part === "N" ? `ZZ${next(1000)}` : part;
  }).join(""));
  const dir = folder(t);
  const folders = texts.map((text, i) => {
    const own = join(dir, String(i));
    mkdirSync(own);
    writeFileSync(join(own, ".env"), text);
    return own;
  });
  const before = new Set(Object.keys(ask(dir, "console.log(JSON.stringify(process.env))")));
  for (let i = 0; i < folders.length; i += 1) {
    const loaded = Object.keys(ask(folders[i], "console.log(JSON.stringify(process.env))")).filter((name) => !before.has(name));
    const named = new Set([...namesIn(texts[i])].map((name) => name.toUpperCase()));
    for (const name of loaded) assert.ok(named.has(name.toUpperCase()), `${JSON.stringify(texts[i])} names ${name}`);
  }
});

test("a `$`, a backtick or a `\\` is told with its line, wherever it is: in a value, in a comment, before the first name, between any quotes", () => {
  const two = `AVG_GATEWAY_TOKEN='"'"\n#$Runpod_Api_Key'\n`;
  for (const [text, sign, line] of [
    ["FAL_KEY=$X", "a `$`", 1], ["FAL_KEY='${X}'", "a `$`", 1], ["FAL_KEY=`x`", "a backtick", 1], ['FAL_KEY="a\\nb"', "a `\\`", 1], ["PEXELS_API_KEY=p\nFAL_KEY=a$", "a `$`", 2],
    [two, "a `$`", 2], ["FAL_KEY=k\r\n\r\n# it costs $5\r\n", "a `$`", 3], ["# `x`\nFAL_KEY=k", "a backtick", 1], ["$", "a `$`", 1], ["\\\nFAL_KEY=k", "a `\\`", 1], ["FAL_KEY=k\r# $", "a `$`", 2],
  ]) assert.deepEqual(foreignIn(text), { sign, line }, JSON.stringify(text));
  for (const text of ["", "FAL_KEY=k", "# it costs 5\nFAL_KEY='k'\nPEXELS_API_KEY=\"p\"", "FAL_KEY=a#b=c:d/e+f%g~h!i&j;k"]) assert.equal(foreignIn(text), undefined, text);
  // a name that may not be there comes first
  assert.deepEqual(foreignIn("# $\nFAL_KEY=$X\nHTTP_PROXY=x"), { name: "HTTP_PROXY" });
});

test("a sign is held as a name is: by holdStart, and by what the gateway looks at; the line is said, and nothing of it", (t) => {
  for (const [text, line] of [[`AVG_GATEWAY_TOKEN='"'"\n#$Runpod_Api_Key'\n`, 2], ["FAL_KEY=k\n# it costs $5\n", 2]]) {
    const dir = folder(t, { ".env": text });
    const said = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `const { holdStart } = await import(${JSON.stringify(HERE)}); try { holdStart(); console.log("null"); } catch (e) { console.log(JSON.stringify([e.code, e.line, e.file, e.message])); }`], { cwd: dir, encoding: "utf-8", env: { PATH: process.env.PATH } }));
    assert.deepEqual(said.slice(0, 3), ["host-refused", line, join(dir, ".env")]);
    const problem = folderProblem(dir);
    for (const words of [said[3], `${problem.why} ${problem.remedy}`]) {
      assert.match(words, new RegExp(`has a \`\\$\` on line ${line},.*in a comment counts too.*read line ${line}`));
      assert.ok(!/Runpod|costs/.test(words), words);
    }
  }
});

test("bun: a value it reads as something else than what is written, or that holds another variable's, is told, however the file is written", { skip }, (t) => {
  const next = dice(20261226);
  const parts = ["$S3CRET", "${S3CRET}", "${NO:-$S3CRET}", "$", "{", "}", "\\", "`", "\"", "'", "\n", "\r", "\n# ", "#", " ", "=", ":", "v", "\nFAL_KEY=", "\nPEXELS_API_KEY=", "FAL_KEY=\"", "FAL_KEY='", "\"\n", "'\n", "\\n", "'\"'\"", "\"'\"'", "''", "\"\"", "\n#$S3CRET'", "\n#$S3CRET\"", "\n #${S3CRET}"];
  const texts = Array.from({ length: 100 }, () => `${["", "$\n", "\"\n", "# $\n", "\\ \n"][next(5)]}FAL_KEY=${Array.from({ length: 1 + next(9) }, () => parts[next(parts.length)]).join("")}`);
  const dir = folder(t);
  let held = 0;
  for (const [i, text] of texts.entries()) {
    const own = join(dir, String(i));
    mkdirSync(own);
    writeFileSync(join(own, ".env"), text);
    const loaded = ask(own, "const { S3CRET, ...rest } = process.env; console.log(JSON.stringify(rest))", { env: { S3CRET: "another's" } });
    const taken = Object.values(loaded).some((value) => value.includes("another's"));
    held += taken;
    if (taken) assert.ok(foreignIn(text), JSON.stringify(text));
    // and what is not told is read as it is written
    if (!foreignIn(text)) for (const name of ["FAL_KEY", "PEXELS_API_KEY"]) if (loaded[name]) assert.ok(text.includes(loaded[name]), JSON.stringify([text, loaded[name]]));
  }
  assert.ok(held > 10, `${held} of them held another's value`);
});

test("the refusal is an error with a code, the variable and the file", () => {
  const error = new StartFolderError({ name: "A_URL" }, "/f/.env");
  assert.deepEqual([error.code, error.variable, error.file, error instanceof Error], ["host-refused", "A_URL", "/f/.env", true]);
  assert.match(error.message, /^\/f\/\.env names A_URL.*nothing was asked.*read the line.*set A_URL in the environment you start from/);
});
