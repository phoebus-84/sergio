// Which Chrome everything here is drawn in: the engine's own, whatever is in
// the folder the process starts in or in one above it. The browsers of these
// tests are scripts that say they were started and stop. The renderer is the
// build in dist/, as an install makes it: `npm run build` after a change.
import {after, describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {cacheTimeline} from './cache-fixture.js';
import {browserPlaces, whereBrowserIs, whyNotInto} from '../browser/places.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'composer-browser-')));
after(() => rmSync(root, {recursive: true, force: true}));
const {TESTED_VERSION} = require(path.join(path.dirname(require.resolve('@remotion/renderer/package.json')), 'dist/browser/get-chrome-download-url.js')) as {TESTED_VERSION: string};
const PLATFORM = process.platform === 'darwin' ? (process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64') : process.platform === 'win32' ? 'win64' : process.arch === 'arm64' ? 'linux-arm64' : 'linux64';

/** A browser as Remotion keeps it under `cache`, of the version it expects: a script that writes `mark` and stops. */
function browser(cache: string, mark: string): string {
  const shell = path.join(cache, 'chrome-headless-shell');
  const dir = path.join(shell, PLATFORM, `chrome-headless-shell-${PLATFORM}`);
  mkdirSync(dir, {recursive: true});
  writeFileSync(path.join(shell, 'VERSION'), TESTED_VERSION);
  const file = path.join(dir, process.platform === 'win32' ? 'chrome-headless-shell.exe' : PLATFORM === 'linux-arm64' ? 'headless_shell' : 'chrome-headless-shell');
  writeFileSync(file, `#!/bin/sh\n: > '${mark}'\nexit 1\n`);
  chmodSync(file, 0o755);
  return file;
}

describe('the Chrome everything is drawn in', {skip: process.platform === 'win32' && 'the browsers of these tests are shell scripts'}, () => {
  const home = path.join(root, 'engine');
  mkdirSync(home);
  writeFileSync(path.join(home, 'package.json'), '{}');
  const engines = path.join(root, 'ran-the-engines');
  const own = browser(path.join(home, 'node_modules', '.remotion'), engines);

  // Remotion's two places: node_modules of the nearest folder with a package.json, else the folder itself.
  const places: [string, (dir: string, mark: string) => string][] = [
    ['in the folder, which has a package.json', (dir, mark) => { writeFileSync(path.join(dir, 'package.json'), '{}'); browser(path.join(dir, 'node_modules', '.remotion'), mark); return dir; }],
    ['in the folder, which has none', (dir, mark) => { browser(path.join(dir, '.remotion'), mark); return dir; }],
    ['in a folder above, which has a package.json', (dir, mark) => { writeFileSync(path.join(dir, 'package.json'), '{}'); browser(path.join(dir, 'node_modules', '.remotion'), mark); const below = path.join(dir, 'a', 'b'); mkdirSync(below, {recursive: true}); return below; }],
  ];
  for (const [index, [what, plant]] of places.entries()) {
    it(`a render, a cached render and a layout sheet open the engine's, with another ${what}`, async () => {
      const folder = path.join(root, `folder-${index}`);
      mkdirSync(folder);
      const planted = path.join(root, `ran-planted-${index}`);
      const cwd = plant(folder, planted);
      rmSync(engines, {force: true});
      const timeline = path.join(root, 'timeline.json');
      const whole = cacheTimeline();
      writeFileSync(timeline, JSON.stringify({...whole, assets: {}, tracks: whole.tracks.filter((track) => track.id === 'captions')}));
      const {stdout} = await promisify(execFile)(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, path.join(here, 'fixtures-opens-browser.ts'), path.join(here, '..', 'dist'), home, timeline],
        {cwd, env: {PATH: process.env.PATH, HOME: root, TMPDIR: root}});
      const said = JSON.parse(stdout) as Record<string, string>;
      assert.equal(existsSync(planted), false, 'the browser of the folder was started');
      assert.equal(existsSync(engines), true, `the engine's was not started: ${stdout}`);
      for (const one of ['render', 'cached', 'sheet']) assert.match(said[one]!, /^no-browser does-not-start: the headless Chrome .+ does not start: install [^\n]+ and render again$/, one);
    });
  }

  it('is found where the engine keeps it, asked from any folder', async () => {
    const {stdout} = await promisify(execFile)(process.execPath, [path.join(here, '..', 'browser', 'ensure.mjs'), 'headless-shell', home], {cwd: root});
    assert.equal(stdout, `${own}\n`);
  });

  /** What ensure.mjs says for an engine in `home`, of a person whose home is `person`. Nothing is fetched: there is a browser, or no place for one. */
  const asked = (engine: string, person: string, env: Record<string, string> = {}) =>
    promisify(execFile)(process.execPath, [path.join(here, '..', 'browser', 'ensure.mjs'), 'headless-shell', engine], {cwd: root, env: {PATH: process.env.PATH, HOME: person, ...env}})
      .then(({stdout}) => ({found: stdout.trim()}), (error: {stderr: string}) => ({said: error.stderr.trim()}));
  /** An engine that cannot be written, for whoever runs the test: a file is where the folder would be. */
  const closed = path.join(root, 'closed');
  mkdirSync(closed);
  writeFileSync(path.join(closed, 'node_modules'), '');
  const cached = (person: string) => path.join(person, '.cache', 'sergio', 'browser');
  /** A browser fetched into `folder`, as ensure.mjs leaves it. */
  const fetched = (folder: string, mark: string) => {
    const file = browser(path.join(folder, 'node_modules', '.remotion'), path.join(root, mark));
    writeFileSync(path.join(folder, 'package.json'), '{}');
    return file;
  };

  it('for an engine whose folder cannot be written, is the one in the person\'s cache', async () => {
    const person = path.join(root, 'person');
    const theirs = fetched(cached(person), 'theirs');
    chmodSync(cached(person), 0o700);
    assert.deepEqual(await asked(closed, person), {found: theirs});
    // the engine's own is first where it has one
    assert.deepEqual(await asked(home, person), {found: own});
  });

  it('in the person\'s cache is used only where it is theirs alone: folder and files', async () => {
    const changes: [string, (folder: string, file: string) => void, RegExp][] = [
      ['others look in the folder', (folder) => chmodSync(folder, 0o755), /others can look in it: delete it, or if only you wrote in it, chmod -R go-rwx "\S+browser"/],
      ['others write the file', (_, file) => chmodSync(file, 0o775), /headless\S* can be written by others: delete the folder, or if only you wrote in it, chmod -R go-w "\S+browser"/],
      ['others write a folder in it', (folder) => chmodSync(path.join(folder, 'node_modules'), 0o777), /node_modules can be written by others/],
      ['the file is a link out of it', (_, file) => { rmSync(file); symlinkSync(own, file); }, /headless\S* is a link out of it/],
      ['the folder is a link', (folder) => { renameSync(folder, `${folder}-moved`); symlinkSync(`${folder}-moved`, folder); }, /it is not a folder of the person's own/],
    ];
    if (process.getuid!() === 0) changes.push(['the file is another\'s', (_, file) => chownSync(file, 65534, 65534), /is another's/]);
    for (const [index, [what, change, why]] of changes.entries()) {
      const person = path.join(root, `person-${index}`);
      const file = fetched(cached(person), 'theirs');
      chmodSync(cached(person), 0o700);
      assert.deepEqual(await asked(closed, person), {found: file}, `before: ${what}`);
      change(cached(person), file);
      const {said} = await asked(closed, person) as {said?: string};
      assert.match(said ?? 'it was used', why, what);
    }
  });

  it('is kept in a folder made for the person alone', () => {
    const before = process.env.HOME;
    process.env.HOME = path.join(root, 'new-person');
    try {
      const folder = browserPlaces(closed, {})[1]!;
      assert.equal(whyNotInto(folder), null);
      assert.equal(statSync(folder).mode & 0o777, 0o700);
    } finally {
      process.env.HOME = before;
    }
  });

  /** A machine without a network, as a program loaded first makes it: no name is found. */
  const offline = `import dns from "node:dns"; dns.lookup = (name, options, done) => (done ?? options)(Object.assign(new Error("getaddrinfo ENOTFOUND " + name), {code: "ENOTFOUND"}));`;
  const preload = (code: string) => ({NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(code)}`});

  it('fetched by a person whose account lets their group write, is taken by the next to ask', async () => {
    const person = path.join(root, 'grouped');
    mkdirSync(person);
    // what the account's setting makes of a folder and a file the program makes, and the browser put in it as an archive leaves one
    const before = process.umask(0o002);
    let first: {said?: string};
    try {
      first = await asked(closed, person, preload(offline)) as {said?: string};
    } finally {
      process.umask(before);
    }
    assert.match(first.said ?? '', /could not be fetched into/);
    const theirs = browser(path.join(cached(person), 'node_modules', '.remotion'), path.join(root, 'theirs'));
    assert.deepEqual(await asked(closed, person), {found: theirs});
  });

  it('asked for by many at the same moment, is never said to have no place for what another took away', async () => {
    const person = path.join(root, 'many');
    mkdirSync(person);
    const answers = await Promise.all(Array.from({length: 24}, () => asked(closed, person, preload(offline)))) as {said: string}[];
    assert.deepEqual(answers.filter(({said}) => !/could not be fetched into \S+browser: getaddrinfo ENOTFOUND/.test(said)).map(({said}) => said), []);
  });

  it('that cannot be had is one code to whatever draws, with why, what to do and no place of the machine', async () => {
    const nowhere = path.join(root, 'nowhere');
    mkdirSync(nowhere);
    const timeline = path.join(root, 'timeline-none.json');
    const whole = cacheTimeline();
    writeFileSync(timeline, JSON.stringify({...whole, assets: {}, tracks: whole.tracks.filter((track) => track.id === 'captions')}));
    const cases: [string, string, RegExp][] = [
      ['not-fetched', nowhere, /could not be downloaded: connect the machine to the internet and render again, or set SERGIO_BROWSER_DIR/],
      ['not-writable', closed, /no folder it can be kept in: set SERGIO_BROWSER_DIR/],
    ];
    for (const [why, folder, words] of cases) {
      const {stdout} = await promisify(execFile)(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, path.join(here, 'fixtures-opens-browser.ts'), path.join(here, '..', 'dist'), folder, timeline],
        {cwd: root, env: {PATH: process.env.PATH, HOME: root, TMPDIR: root, SERGIO_BROWSER_DIR: folder, ...preload(offline)}});
      const said = JSON.parse(stdout) as Record<string, string>;
      for (const one of ['render', 'cached', 'sheet']) {
        assert.ok(said[one]!.startsWith(`no-browser ${why}: `), `${one}: ${said[one]}`);
        assert.match(said[one]!, words);
        assert.equal(said[one]!.includes(root), false, said[one]);
      }
    }
  });

  it('in a folder without the package.json it is found by, is given one, or that is said; one that is a folder is refused', async () => {
    const person = path.join(root, 'person');
    const bare = path.join(root, 'bare');
    const kept = browser(path.join(bare, 'node_modules', '.remotion'), path.join(root, 'bare-ran'));
    assert.equal(whereBrowserIs('headless-shell', home, {SERGIO_BROWSER_DIR: bare}), null);
    assert.deepEqual(await asked(home, person, {SERGIO_BROWSER_DIR: bare}), {found: kept});
    assert.equal(whereBrowserIs('headless-shell', home, {SERGIO_BROWSER_DIR: bare}), bare);
    // a folder above has one too, which is never the answer
    const below = path.join(home, 'below');
    fetched(below, 'below');
    rmSync(path.join(below, 'package.json'));
    mkdirSync(path.join(below, 'package.json'));
    assert.equal(whereBrowserIs('headless-shell', home, {SERGIO_BROWSER_DIR: below}), null);
    assert.match((await asked(home, person, {SERGIO_BROWSER_DIR: below}) as {said: string}).said, /below \(its package\.json is no plain file\)/);
  });

  it('in a folder that cannot be written, without its package.json, is said in words', {skip: process.getuid!() === 0 && !existsSync('/usr/bin/setpriv') && 'root writes everywhere'}, async () => {
    const shut = path.join(root, 'shut');
    browser(path.join(shut, 'node_modules', '.remotion'), path.join(root, 'shut-ran'));
    chmodSync(shut, 0o555);
    chmodSync(path.join(shut, 'node_modules', '.remotion'), 0o555);
    chmodSync(root, 0o755);
    const ensure = path.join(here, '..', 'browser', 'ensure.mjs');
    const [command, args] = process.getuid!() === 0 ? ['setpriv', ['--reuid=65534', '--regid=65534', '--clear-groups', process.execPath, ensure]] : [process.execPath, [ensure]];
    const {stderr} = await promisify(execFile)(command as string, args as string[], {cwd: root, env: {PATH: process.env.PATH, HOME: root, SERGIO_BROWSER_DIR: shut}}).then(() => ({stderr: 'it was taken'}), (error: {stderr: string}) => error);
    chmodSync(shut, 0o755);
    chmodSync(path.join(shut, 'node_modules', '.remotion'), 0o755);
    assert.match(stderr, /shut \(it holds one, but not the package\.json it is found by, and it cannot be written: EACCES\)/);
  });

  it('is where SERGIO_BROWSER_DIR says, and there alone', async () => {
    const person = path.join(root, 'person');
    const named = path.join(root, 'named');
    const there = fetched(named, 'there');
    assert.deepEqual(await asked(home, person, {SERGIO_BROWSER_DIR: named}), {found: there});
    assert.match((await asked(home, person, {SERGIO_BROWSER_DIR: closed}) as {said: string}).said, /none can be kept in \S+closed \(it cannot be written: \w+\)\. Set SERGIO_BROWSER_DIR/);
    assert.match((await asked(home, person, {SERGIO_BROWSER_DIR: 'named'}) as {said: string}).said, /^SERGIO_BROWSER_DIR is named: it names a folder by its whole path/);
    assert.throws(() => browserPlaces(home, {SERGIO_BROWSER_DIR: './named'}), /whole path/);
  });

  it('that cannot be fetched, says from where the machine was asked and into which folder, in one sentence', async () => {
    const empty = path.join(root, 'empty-engine');
    mkdirSync(empty);
    const {said} = await asked(empty, root, preload(offline)) as {said: string};
    assert.match(said, /^Fetching the headless Chrome .*empty-engine\nThe headless Chrome videos are drawn with could not be fetched into \S+empty-engine: getaddrinfo ENOTFOUND \S+$/);
  });

  it('that can be kept nowhere, says where it was tried and what to set, in one sentence for a person', async () => {
    const person = path.join(root, 'closed-person');
    mkdirSync(person);
    writeFileSync(path.join(person, '.cache'), '');
    const {said} = await asked(closed, person) as {said: string};
    assert.match(said, /^There is no headless Chrome to draw with yet, and none can be kept in \S+closed \(it cannot be written: \w+\) or \S+browser \(it cannot be written: \w+\)\. Set SERGIO_BROWSER_DIR, .* by its whole path$/);
    assert.deepEqual(readdirSync(person), ['.cache']);
  });
});

/** The code files of the repository that may open one of Remotion's browsers. */
function code(dir: string): string[] {
  return readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return ['node_modules', 'dist'].includes(entry.name) ? [] : code(file);
    return /\.(ts|tsx|js|mjs|cjs)$/.test(entry.name) ? [file] : [];
  });
}

it('only browser.ts and the program it starts take from Remotion what opens a browser', () => {
  const repository = path.join(here, '..', '..', '..');
  const opens = /\b(openBrowser|ensureBrowser|renderMedia|renderStill|renderFrames|selectComposition|getCompositions)\b/;
  const taken = ['packages', 'studio', 'integrations', 'tools'].flatMap((dir) => code(path.join(repository, dir))).filter((file) => {
    const text = readFileSync(file, 'utf8');
    const from = [...text.matchAll(/import\s+(?!type\b)([^;]*?)\s+from\s+['"]@remotion\/renderer['"]/g)].map((m) => m[1]!);
    const loaded = /(?:import|require)\(\s*['"]@remotion\/renderer['"]\s*\)/.test(text) || from.some((names) => names.includes('*'));
    return loaded ? opens.test(text) : from.some((names) => opens.test(names));
  });
  assert.deepEqual(taken.map((file) => path.relative(repository, file).split(path.sep).join('/')).sort(),
    ['packages/remotion-composer/browser/ensure.mjs', 'packages/remotion-composer/src/browser.ts']);
});
