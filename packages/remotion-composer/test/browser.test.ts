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
import {browserPlaces, whyNotInto} from '../browser/places.mjs';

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
      for (const one of ['render', 'cached', 'sheet']) assert.match(said[one]!, /could not (render|draw)/, one);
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

  it('for an engine whose folder cannot be written, is the one in the person\'s cache', async () => {
    const person = path.join(root, 'person');
    const theirs = browser(path.join(cached(person), 'node_modules', '.remotion'), path.join(root, 'theirs'));
    chmodSync(cached(person), 0o700);
    assert.deepEqual(await asked(closed, person), {found: theirs});
    // the engine's own is first where it has one
    assert.deepEqual(await asked(home, person), {found: own});
  });

  it('in the person\'s cache is used only where it is theirs alone: folder and files', async () => {
    const changes: [string, (folder: string, file: string) => void, RegExp][] = [
      ['others look in the folder', (folder) => chmodSync(folder, 0o755), /it is not the person's alone/],
      ['others write the file', (_, file) => chmodSync(file, 0o775), /headless\S* can be written by others/],
      ['others write a folder in it', (folder) => chmodSync(path.join(folder, 'node_modules'), 0o777), /node_modules can be written by others/],
      ['the file is a link out of it', (_, file) => { rmSync(file); symlinkSync(own, file); }, /headless\S* is a link out of it/],
      ['the folder is a link', (folder) => { renameSync(folder, `${folder}-moved`); symlinkSync(`${folder}-moved`, folder); }, /it is not the person's alone/],
    ];
    if (process.getuid!() === 0) changes.push(['the file is another\'s', (_, file) => chownSync(file, 65534, 65534), /is another's/]);
    for (const [index, [what, change, why]] of changes.entries()) {
      const person = path.join(root, `person-${index}`);
      const file = browser(path.join(cached(person), 'node_modules', '.remotion'), path.join(root, 'theirs'));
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

  it('is where SERGIO_BROWSER_DIR says, and there alone', async () => {
    const person = path.join(root, 'person');
    const named = path.join(root, 'named');
    const there = browser(path.join(named, 'node_modules', '.remotion'), path.join(root, 'there'));
    assert.deepEqual(await asked(home, person, {SERGIO_BROWSER_DIR: named}), {found: there});
    assert.match((await asked(home, person, {SERGIO_BROWSER_DIR: closed}) as {said: string}).said, /none can be kept in \S+closed \(\w+\)\. Set SERGIO_BROWSER_DIR/);
    assert.match((await asked(home, person, {SERGIO_BROWSER_DIR: 'named'}) as {said: string}).said, /^SERGIO_BROWSER_DIR is named: it names a folder by its whole path/);
    assert.throws(() => browserPlaces(home, {SERGIO_BROWSER_DIR: './named'}), /whole path/);
  });

  it('that cannot be fetched, says from where the machine was asked and into which folder, in one sentence', async () => {
    const empty = path.join(root, 'empty-engine');
    mkdirSync(empty);
    // a machine without a network: no name is found
    const offline = `import dns from "node:dns"; dns.lookup = (name, options, done) => (done ?? options)(Object.assign(new Error("getaddrinfo ENOTFOUND " + name), {code: "ENOTFOUND"}));`;
    const {said} = await asked(empty, root, {NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(offline)}`}) as {said: string};
    assert.match(said, /^Fetching the headless Chrome .*empty-engine\nThe headless Chrome videos are drawn with could not be fetched into \S+empty-engine: getaddrinfo ENOTFOUND \S+$/);
  });

  it('that can be kept nowhere, says where it was tried and what to set, in one sentence for a person', async () => {
    const person = path.join(root, 'closed-person');
    mkdirSync(person);
    writeFileSync(path.join(person, '.cache'), '');
    const {said} = await asked(closed, person) as {said: string};
    assert.match(said, /^There is no headless Chrome to draw with yet, and none can be kept in \S+closed \(\w+\) or \S+browser \(\w+\)\. Set SERGIO_BROWSER_DIR, .* by its whole path$/);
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
