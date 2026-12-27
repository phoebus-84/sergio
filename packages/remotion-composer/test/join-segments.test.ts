// joinSegments on real one-second files made with FFmpeg: joined in groups
// side by side, the video has the same packets and timestamps as joined in one
// go; and pieces written in different time bases join into even frames (#416).
import {after, before, it} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {checkJoinable, joinSegments} from '../src/cached-render.js';

let dir: string;
before(() => (dir = mkdtempSync(path.join(tmpdir(), 'join-'))));
after(() => rmSync(dir, {recursive: true, force: true}));

const ffmpeg = (args: string[]) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {maxBuffer: 64 * 1024 * 1024});
  assert.equal(r.status, 0, r.stderr?.toString());
  return r.stdout;
};
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const packets = (file: string) => digest(ffmpeg(['-i', file, '-map', '0:v', '-c', 'copy', '-f', 'h264', '-']));
const timestamps = (file: string) => {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts,dts,duration,flags', '-of', 'csv', file], {maxBuffer: 64 * 1024 * 1024});
  assert.equal(r.status, 0, r.stderr?.toString());
  return digest(r.stdout);
};

it('joins many segments in groups at once into the very video one join makes', async () => {
  const count = 26;
  // One run cut into one-second segments, as the render cache keeps them.
  ffmpeg(['-f', 'lavfi', '-i', `testsrc2=size=160x90:rate=30:duration=${count}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-sc_threshold', '0',
    '-f', 'segment', '-segment_frames', Array.from({length: count - 1}, (_, i) => (i + 1) * 30).join(','), '-reset_timestamps', '1', path.join(dir, 'segment-%d.mp4')]);
  const files = Array.from({length: count}, (_, i) => path.join(dir, `segment-${i}.mp4`));
  await joinSegments(files, path.join(dir, 'one.mp4'), dir, 1);
  await joinSegments(files, path.join(dir, 'grouped.mp4'), dir, 3);
  assert.equal(packets(path.join(dir, 'grouped.mp4')), packets(path.join(dir, 'one.mp4')));
  assert.equal(timestamps(path.join(dir, 'grouped.mp4')), timestamps(path.join(dir, 'one.mp4')));
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith('joined-')), [], 'the groups\' files are removed');
});

// Remotion writes a segment drawn alone at 1/90000; FFmpeg's split writes those of a run at 1/15360.
const FPS = 30;
const encoded = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-sc_threshold', '0'];
const probe = (file: string, entries: string): string[] => {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', entries, '-of', 'csv=p=0', file], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim().split(/\s+/).map((line) => line.replace(/,+$/, ''));
};
/** What each decoded frame shows, in order; anything the decoder or the container says is a failure. */
const frames = (file: string): string[] => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'warning', '-xerror', '-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough', '-f', 'framemd5', '-'], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '', `${path.basename(file)} does not decode cleanly`);
  return r.stdout.split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(',').at(-1)!.trim());
};
/** `lengths` frames of one moving picture as segments: those in `alone` each encoded alone at 1/90000, the others cut from one run. */
function pieces(name: string, lengths: number[], alone: number[]): string[] {
  const starts = lengths.map((_, i) => lengths.slice(0, i).reduce((a, b) => a + b, 0));
  const total = starts.at(-1)! + lengths.at(-1)!;
  const source = ['-f', 'lavfi', '-i', `testsrc2=size=160x90:rate=${FPS}`];
  ffmpeg([...source, '-frames:v', String(total), ...encoded, '-force_key_frames', starts.map((s) => s / FPS).join(','),
    '-f', 'segment', '-segment_frames', starts.slice(1).join(','), '-reset_timestamps', '1', path.join(dir, `${name}-%d.mp4`)]);
  for (const i of alone) {
    ffmpeg([...source, '-vf', `trim=start_frame=${starts[i]}:end_frame=${starts[i]! + lengths[i]!},setpts=PTS-STARTPTS`, ...encoded,
      '-video_track_timescale', '90000', path.join(dir, `${name}-${i}.mp4`)]);
  }
  const files = lengths.map((_, i) => path.join(dir, `${name}-${i}.mp4`));
  files.forEach((file, i) => assert.deepEqual(probe(file, 'stream=time_base'), [alone.includes(i) ? '1/90000' : '1/15360'], 'the pieces are written as the render writes them'));
  return files;
}
/** The joined video holds exactly its pieces' frames, in order, one every 1/30 s from 0. */
function assertJoined(output: string, files: string[]) {
  const expected = files.flatMap(frames);
  const timescale = Number(probe(output, 'stream=time_base')[0]!.split('/')[1]);
  const shown = probe(output, 'packet=pts').map((pts) => (Number(pts) * FPS) / timescale).sort((a, b) => a - b);
  assert.deepEqual(shown, expected.map((_, i) => i), 'frames are shown at even steps from 0');
  assert.deepEqual(frames(output), expected, 'the frames of the pieces, in order');
}

for (const [where, lengths, alone] of [
  ['first', [8, 8, 8], [0]],
  ['between its neighbours', [8, 8, 8], [1]],
  ['last and shorter', [8, 8, 3], [2]],
  ['more often than not', [8, 8, 8], [0, 2]],
] as [string, number[], number[]][]) {
  it(`joins pieces of two time bases into even frames: drawn alone ${where}`, async () => {
    const name = `mixed-${alone.join('')}-${lengths.at(-1)}`;
    const files = pieces(name, lengths, alone);
    const before = files.map((file) => digest(readFileSync(file)));
    const output = path.join(dir, `${name}-joined.mp4`);
    await joinSegments(files, output, dir);
    assertJoined(output, files);
    assert.deepEqual(files.map((file) => digest(readFileSync(file))), before, 'the pieces themselves are left as they were');
    assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith('rebased-')), [], 'the rewritten pieces are removed');
  });
}

it('joins pieces of two time bases in groups side by side', async () => {
  // Not shorter: FFmpeg 9 writes the last frame of a 4-frame encode at 1/90000 a third of a millisecond short (Remotion does not).
  const files = pieces('groups', [8, 8, 8, 8, 8, 8], [0, 1, 4]);
  await joinSegments(files, path.join(dir, 'groups-joined.mp4'), dir, 3);
  assertJoined(path.join(dir, 'groups-joined.mp4'), files);
});

it('refuses a file with no picture, and leaves nothing behind', async () => {
  const [first] = pieces('silent', [8, 8], [0]);
  const sound = path.join(dir, 'sound.mp4');
  ffmpeg(['-f', 'lavfi', '-i', 'sine=duration=0.2', sound]);
  await assert.rejects(joinSegments([first!, sound], path.join(dir, 'never.mp4'), dir), /sound\.mp4 has no video to join/);
  assert.deepEqual(readdirSync(dir).filter((f) => /^(rebased|joined)-|^never/.test(f)), []);
});

it("takes another machine's piece in another time base, which the join evens out, and still refuses another encoding or length", async () => {
  const files = pieces('others', [8, 8, 8], [1]);
  await checkJoinable(files, [1], () => 8);
  await assert.rejects(checkJoinable(files, [1], () => 9), /segment 1.*has 8 frames, not 9/);
  ffmpeg(['-i', files[1]!, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-profile:v', 'baseline', path.join(dir, 'drifted.mp4')]);
  await assert.rejects(checkJoinable([files[0]!, path.join(dir, 'drifted.mp4'), files[2]!], [1], () => 8), /segment 1.*not encoded like this machine's.*profile/);
});

// The time base is read from the file's own boxes; these are files as other writers lay them out.
const mp4Box = (type: string, ...content: Buffer[]) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + content.reduce((sum, c) => sum + c.length, 0));
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, ...content]);
};
const mp4Box64 = (type: string, content: Buffer) => {
  const head = Buffer.alloc(16);
  head.writeUInt32BE(1);
  head.write(type, 4, 'latin1');
  head.writeBigUInt64BE(BigInt(16 + content.length), 8);
  return Buffer.concat([head, content]);
};
const parts = (bytes: Buffer) => {
  const found: {type: string; content: Buffer}[] = [];
  for (let at = 0; at < bytes.length; at += bytes.readUInt32BE(at)) {
    found.push({type: bytes.toString('latin1', at + 4, at + 8), content: bytes.subarray(at + 8, at + bytes.readUInt32BE(at))});
  }
  return found;
};
/** `bytes` with the content of the box at `where` (a path of types) changed, the sizes above it made to fit. */
const changed = (bytes: Buffer, where: string[], change: (content: Buffer) => Buffer): Buffer =>
  Buffer.concat(parts(bytes).map(({type, content}) => mp4Box(type, type !== where[0] ? content : where.length === 1 ? change(content) : changed(content, where.slice(1), change))));
/** mdhd as version 1 writes it: both dates and the duration in 64 bits. */
const version1 = (mdhd: Buffer) => {
  const wide = Buffer.alloc(28);
  wide[0] = 1;
  wide.writeUInt32BE(mdhd.readUInt32BE(12), 20);
  const duration = Buffer.alloc(8);
  duration.writeBigUInt64BE(BigInt(mdhd.readUInt32BE(16)));
  return Buffer.concat([wide.subarray(0, 24), duration, mdhd.subarray(20)]);
};
/** An MP4 whose index says a picture at `timescale` and nothing more: enough to be read, not to be copied. */
const indexOnly = (timescale: number, mdhdLength: number | null = 24) => {
  const hdlr = Buffer.alloc(24), mdhd = Buffer.alloc(24);
  hdlr.write('vide', 8, 'latin1');
  mdhd.writeUInt32BE(timescale, 12);
  return Buffer.concat([mp4Box('ftyp', Buffer.from('isom\0\0\0\0')), mp4Box('moov', mp4Box('trak', mp4Box('mdia', mp4Box('hdlr', hdlr), ...(mdhdLength === null ? [] : [mp4Box('mdhd', mdhd.subarray(0, mdhdLength))]))))]);
};
const left = (at = dir) => readdirSync(at).filter((f) => /^(rebased|joined)-/.test(f));

for (const [what, lay] of [
  ['its dates in 64 bits (mdhd version 1)', (bytes) => changed(bytes, ['moov', 'trak', 'mdia', 'mdhd'], version1)],
  ['a box measured in 64 bits before its index', (bytes) => Buffer.concat(parts(bytes).map(({type, content}) => type === 'moov' ? Buffer.concat([mp4Box64('free', Buffer.alloc(5)), mp4Box64('moov', content)]) : mp4Box(type, content)))],
  ['an index that runs to the end of the file (size 0)', (bytes) => {
    const out = Buffer.from(bytes);
    let at = 0;
    while (out.toString('latin1', at + 4, at + 8) !== 'moov') at += out.readUInt32BE(at);
    assert.equal(at + out.readUInt32BE(at), out.length, 'the index is last');
    out.writeUInt32BE(0, at);
    return out;
  }],
] as [string, (bytes: Buffer) => Buffer][]) {
  it(`joins a piece with ${what}`, async () => {
    const files = pieces('laid', [8, 8, 8], [1]);
    writeFileSync(files[1]!, lay(readFileSync(files[1]!)));
    await joinSegments(files, path.join(dir, 'laid-joined.mp4'), dir);
    assertJoined(path.join(dir, 'laid-joined.mp4'), files);
  });
}

it('reads the time base without the rest of the index, however long the index is', async () => {
  const files = pieces('long', [8, 8], [0]);
  // 3 GB of padding, a hole on the disk: more than one read can take.
  const padding = 3 * 1024 ** 3;
  const bytes = readFileSync(files[0]!);
  let at = 0;
  while (bytes.toString('latin1', at + 4, at + 8) !== 'moov') at += bytes.readUInt32BE(at);
  assert.equal(at + bytes.readUInt32BE(at), bytes.length, 'the index is last');
  bytes.writeUInt32BE(bytes.length - at + padding, at);
  const free = Buffer.alloc(8);
  free.writeUInt32BE(padding);
  free.write('free', 4, 'latin1');
  writeFileSync(files[0]!, Buffer.concat([bytes, free]));
  const fd = openSync(files[0]!, 'r+');
  ftruncateSync(fd, bytes.length + padding);
  closeSync(fd);
  const before = process.memoryUsage().rss;
  await joinSegments(files, path.join(dir, 'long-joined.mp4'), dir);
  assert.ok(process.memoryUsage().rss - before < 512 * 1024 ** 2, 'the index is not held in memory');
  assertJoined(path.join(dir, 'long-joined.mp4'), files);
  rmSync(files[0]!);
});

it('says which file it cannot join, and why', async () => {
  const [good] = pieces('good', [8, 8], [0]);
  const refuses = (name: string, why: RegExp) => assert.rejects(joinSegments([good!, path.join(dir, name)], path.join(dir, 'never.mp4'), dir),
    (error: Error) => error.message.includes(name) && why.test(error.message));
  writeFileSync(path.join(dir, 'cut-short.mp4'), indexOnly(90000, 10));
  await refuses('cut-short.mp4', /time base is cut short/);
  writeFileSync(path.join(dir, 'no-time.mp4'), indexOnly(0));
  await refuses('no-time.mp4', /says no time base/);
  writeFileSync(path.join(dir, 'untimed.mp4'), indexOnly(90000, null));
  await refuses('untimed.mp4', /says no time base/);
  await refuses('missing.mp4', /is not there to join/);
  mkdirSync(path.join(dir, 'folder.mp4'));
  await refuses('folder.mp4', /is not a file/);
  writeFileSync(path.join(dir, 'many-boxes.mp4'), Buffer.concat([...Array.from({length: 2000}, () => mp4Box('free')), indexOnly(90000)]));
  await refuses('many-boxes.mp4', /not within its first 1000 boxes/);
});

if (process.platform !== 'win32') {
  it('refuses a link to nothing, and a pipe without opening it', async () => {
    const [good] = pieces('piped', [8, 8], [0]);
    const pipe = path.join(dir, 'pipe.mp4');
    const made = spawnSync('mkfifo', [pipe], {encoding: 'utf8'});
    assert.ok(!made.error, `this test makes its pipe with mkfifo, which could not be run: ${made.error?.message}`);
    assert.equal(made.status, 0, made.stderr);
    symlinkSync(path.join(dir, 'nowhere.mp4'), path.join(dir, 'dead-link.mp4'));
    await assert.rejects(joinSegments([good!, path.join(dir, 'dead-link.mp4')], path.join(dir, 'never.mp4'), dir), /dead-link\.mp4 is not there to join/);
    // Held open here, so that an opening of it would return rather than wait for a writer.
    const held = openSync(pipe, 'r+');
    try {
      await assert.rejects(joinSegments([good!, pipe], path.join(dir, 'never.mp4'), dir), /pipe\.mp4 is not a file/);
    } finally {
      closeSync(held);
    }
  });

  it('when one piece cannot be rewritten, ends the others first and leaves no copy behind', async () => {
    const work = mkdtempSync(path.join(dir, 'stub-'));
    const files = [15360, 15360, 15360, 90000, 90000].map((timescale, i) => {
      const file = path.join(work, `segment-${i}.mp4`);
      writeFileSync(file, indexOnly(timescale));
      return file;
    });
    // An FFmpeg that fails the first copy asked of it, and writes a later one only when told to go on: one waits
    // only when another has failed. A copy the test does not expect fails at once, and none outlives the folder.
    const at = (name: string) => path.join(work, name);
    writeFileSync(at('ffmpeg'), `#!/bin/sh
for out; do :; done
cd '${work}' || exit 1
: > "asked-$$"
case "$out" in
  '${work}'/rebased-[34].mp4) ;;
  *) echo "$out" >> unexpected; exit 1;;
esac
if mkdir first 2>/dev/null; then echo part > "$out"; echo $$ > failing; mv failing failed; exit 1; fi
until [ -e '${at('go')}' ] || [ ! -d '${work}' ]; do sleep 0.02; done
echo whole > "$out"
`, {mode: 0o755});
    const given = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = at('ffmpeg');
    const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
    const runs = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };
    let ended = false;
    const joining = joinSegments(files, at('never.mp4'), work).then(() => 'joined', () => 'refused').finally(() => (ended = true));
    try {
      while (!existsSync(at('failed')) && !ended) await turn();
      assert.equal(existsSync(at('unexpected')) ? readFileSync(at('unexpected'), 'utf8') : '', '', 'only pieces 3 and 4 are rewritten, as rebased-<index>.mp4 in the work folder');
      assert.ok(existsSync(at('failed')), 'a piece was rewritten');
      const failed = Number(readFileSync(at('failed'), 'utf8'));
      while (runs(failed)) await turn();
      for (let i = 0; i < 200; i++) await turn();
      assert.equal(ended, false, 'it waits for the copy still being written');
      writeFileSync(at('go'), '');
      assert.equal(await joining, 'refused');
      assert.deepEqual(left(work), []);
    } finally {
      // Told to go on, every stub ends; none is left running after the test.
      writeFileSync(at('go'), '');
      await joining;
      for (const asked of readdirSync(work).filter((f) => f.startsWith('asked-'))) while (runs(Number(asked.slice(6)))) await turn();
      if (given === undefined) delete process.env.FFMPEG_PATH; else process.env.FFMPEG_PATH = given;
    }
  });
}

it('rewrites the fewest pieces: the commonest time base wins, the finest of those as common', async () => {
  const joined = async (name: string, alone: number[], count: number) => {
    const files = pieces(name, Array.from({length: count}, () => 8), alone);
    await joinSegments(files, path.join(dir, `${name}-joined.mp4`), dir, 1);
    return probe(path.join(dir, `${name}-joined.mp4`), 'stream=time_base')[0];
  };
  assert.equal(await joined('most-first', [0], 3), '1/15360', 'not the first piece\'s');
  assert.equal(await joined('most-alone', [1, 2], 3), '1/90000', 'not the first piece\'s');
  assert.equal(await joined('tie-first', [0], 2), '1/90000');
  assert.equal(await joined('tie-last', [1], 2), '1/90000', 'whatever the order');
});

it('closes every file it reads, joined or refused', async () => {
  const files = pieces('closed', [8, 8, 8], [1]);
  writeFileSync(path.join(dir, 'not-closed.mp4'), indexOnly(90000, 10));
  // A new file takes the lowest number free: one left open moves it.
  const next = () => { const fd = openSync(files[0]!, 'r'); closeSync(fd); return fd; };
  const before = next();
  await joinSegments(files, path.join(dir, 'closed-joined.mp4'), dir);
  assert.equal(next(), before, 'after a join');
  await assert.rejects(joinSegments([...files, path.join(dir, 'not-closed.mp4')], path.join(dir, 'never.mp4'), dir));
  assert.equal(next(), before, 'after a refusal');
});

it("refuses another machine's piece whose headers or frame rate alone differ", async () => {
  const files = pieces('alike', [8, 8, 8], []);
  const other = path.join(dir, 'other.mp4');
  // The same profile and level: only the PPS says it.
  ffmpeg(['-i', files[1]!, ...encoded, '-x264-params', 'chroma-qp-offset=3', other]);
  await assert.rejects(checkJoinable([files[0]!, other, files[2]!], [1], () => 8), /\(extradata_hash [^,]*\)/);
  // The same packets, shown at half the rate.
  ffmpeg(['-itsscale', '2', '-i', files[1]!, '-c', 'copy', '-video_track_timescale', '15360', other]);
  await assert.rejects(checkJoinable([files[0]!, other, files[2]!], [1], () => 8), /\(r_frame_rate 15\/1 ≠ 30\/1\)/);
});

it("takes another machine's piece in a time base that holds its frames whole, at 1/1000 or finer, and no other", async () => {
  const files = pieces('held', [8, 8, 8], []);
  const at = (timescale: number) => {
    const file = path.join(dir, `held-at-${timescale}.mp4`);
    ffmpeg(['-f', 'lavfi', '-i', `testsrc2=size=160x90:rate=${FPS}`, '-vf', 'trim=start_frame=8:end_frame=16,setpts=PTS-STARTPTS', ...encoded, '-video_track_timescale', String(timescale), file]);
    return file;
  };
  for (const timescale of [1020, 24000, 90000]) {
    const mixed = [files[0]!, at(timescale), files[2]!];
    await checkJoinable(mixed, [1], () => 8);
    await joinSegments(mixed, path.join(dir, 'held-joined.mp4'), dir);
    assertJoined(path.join(dir, 'held-joined.mp4'), mixed);
  }
  for (const timescale of [1000, 1001, 12800]) {
    await assert.rejects(checkJoinable([files[0]!, at(timescale), files[2]!], [1], () => 8), new RegExp(`segment 1.*1/${timescale},.*30 frames a second`));
  }
  await assert.rejects(checkJoinable([files[0]!, at(600), files[2]!], [1], () => 8), /segment 1.*1\/600.*coarser than 1\/1000/);
  // Nothing drawn here to compare with: the first of the others is held to it too.
  await assert.rejects(checkJoinable([at(1000), files[1]!], [0, 1], () => 8), /segment 0.*1\/1000/);
  // All in one time base, none is rewritten: they join as they are.
  await checkJoinable([at(12800), at(12800)], [1], () => 8);
});
