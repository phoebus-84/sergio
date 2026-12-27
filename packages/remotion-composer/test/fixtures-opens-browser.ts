// Run in a folder of the test's (browser.test.ts): each thing here that opens a
// browser is asked for once. argv: the package's build, the folder the engine's
// browser is kept under in this test, the timeline.
import {mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const [src, home, timelineFile] = process.argv.slice(2) as [string, string, string];
const from = (name: string) => import(pathToFileURL(path.join(src, name)).href) as Promise<Record<string, any>>;
const browser = await from('browser.js').catch(() => null);
// None there: what each thing below says of it is what is asked.
await browser?.engineBrowser('headless-shell', home).catch(() => undefined);
const timeline = JSON.parse(readFileSync(timelineFile, 'utf8')) as unknown;
const {renderTimeline} = await from('render.js');
const {renderLayoutSheet} = await from('layout-sheet.js');
const said: Record<string, string> = {};
const attempt = async (name: string, work: () => Promise<unknown>) => { said[name] = await work().then(() => 'done', (e: Error & {code?: string; details?: {why?: string}}) => `${e.code} ${e.details?.why}: ${e.message}`); };
const work = mkdtempSync(path.join(tmpdir(), 'opens-'));
await attempt('render', () => renderTimeline({timeline, assetRoot: work, outputPath: path.join(work, 'out.mp4')}));
await attempt('cached', () => renderTimeline({timeline, assetRoot: work, cacheDir: path.join(work, 'cache'), outputPath: path.join(work, 'out.mp4')}));
await attempt('sheet', () => renderLayoutSheet({timeline, assetRoot: work, picks: [{frame: 0, label: 'first'}], outDir: path.join(work, 'sheet')}));
process.stdout.write(JSON.stringify(said));
process.exit(0);
