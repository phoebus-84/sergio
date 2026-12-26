// npm run kits:lock      add new kit versions to kits.lock.json (never rewrites an entry)
// npm run kits:previews  render previews/<name>@<version>.<profile>.png: the first
//                        example in every output profile, at a third of its size

import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {copyFile, mkdir, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {renderStill, selectComposition} from '../src/browser.js';
import {KIT_VERSIONS, drawnFor, previewCompositionId, previewPath} from '../src/kits/index.js';
import {bundlePreviews} from '../src/preview-bundle.js';
import {outputProfiles} from '../test/helpers.js';
import {kitSourceHash} from './kit-source.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lockFile = path.join(root, 'kits.lock.json');
const sourceOf = (name: string, version: string) => path.join(root, 'src/kits', name, `${version}.tsx`);

async function lock() {
  const current: Record<string, string> = existsSync(lockFile) ? JSON.parse(readFileSync(lockFile, 'utf8')) : {};
  const next = {...current};
  for (const kit of KIT_VERSIONS) {
    const id = `${kit.name}@${kit.version}`;
    // The kit's file and the library modules it draws with (ADR-0039).
    const actual = kitSourceHash(sourceOf(kit.name, kit.version));
    if (current[id] && current[id] !== actual) {
      throw new Error(`${id} is released and its file or a library module it uses changed: restore it and add a new version instead`);
    }
    if (!current[id]) {
      next[id] = actual;
      console.log(`locked ${id}`);
    }
  }
  const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(lockFile, JSON.stringify(sorted, null, 2) + '\n');
}

async function previews() {
  const work = await mkdtemp(path.join(tmpdir(), 'kit-previews-'));
  try {
    const serveUrl = await bundlePreviews(path.join(work, 'bundle'));
    // Render all first, then copy: a failure halfway leaves previews/ as it was.
    const rendered: [string, string][] = [];
    for (const profile of outputProfiles()) {
      for (const kit of KIT_VERSIONS.filter((k) => drawnFor(k, profile.id))) {
        const example = kit.examples[0]!;
        const id = previewCompositionId(kit.name, kit.version, example.id);
        const inputProps = {profile};
        const composition = await selectComposition({serveUrl, id, inputProps});
        const file = previewPath(kit.name, kit.version, profile.id);
        const temp = path.join(work, path.basename(file));
        await renderStill({composition, serveUrl, inputProps, output: temp, frame: example.frame, scale: 1 / 3, imageFormat: 'png'});
        rendered.push([temp, path.join(root, file)]);
      }
    }
    await mkdir(path.join(root, 'previews'), {recursive: true});
    for (const [from, to] of rendered) {
      await copyFile(from, to);
      console.log(`rendered ${path.relative(root, to)}`);
    }
  } finally {
    await rm(work, {recursive: true, force: true});
  }
}

const command = process.argv[2];
if (command === 'lock') await lock();
else if (command === 'previews') await previews();
else {
  console.error('Usage: node --import tsx scripts/kits.ts lock|previews');
  process.exit(1);
}
