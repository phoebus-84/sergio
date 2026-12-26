// joinSegments on real one-second files made with FFmpeg: joined in groups
// side by side, the video has the same packets and timestamps as joined in one
// go; and pieces written in different time bases join into even frames (#416).
import {after, before, it} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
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
