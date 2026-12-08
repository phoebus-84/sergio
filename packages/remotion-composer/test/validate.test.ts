import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {listKits} from '../src/kits/index.js';
import {DEMO_LOOK} from '../src/kits/lib/look/1.0.0.js';
import {validateTimeline} from '../src/validate.js';
import {clone, fixture, outputProfiles} from './helpers.js';

const problems = (doc: unknown) => {
  const result = validateTimeline(doc);
  return result.ok ? [] : result.problems.map((p) => [p.code, p.path]);
};

describe('validateTimeline', () => {
  it('accepts the migrated explainer, which uses only still and captions', () => {
    assert.deepEqual(problems(fixture('explainer.json')), []);
  });

  it('accepts the 9:16 fixture, which uses captions@1.1.0', () => {
    assert.deepEqual(problems(fixture('vertical-short.json')), []);
  });

  it('refuses a resolution that is not its profile\'s', () => {
    const doc = clone(fixture('explainer.json'));
    doc.resolution = {width: 1080, height: 1920};
    assert.deepEqual(problems(doc), [['invalid-timeline', '$.profile']]);
    const result = validateTimeline(doc);
    assert.match(result.ok ? '' : result.problems[0]!.message, /resolution 1080x1920 is not profile "youtube-1920x1080" \(1920x1080\)/);
  });

  it('refuses a safe zone that leaves nothing to draw in, as the contracts do', () => {
    const doc = clone(fixture('vertical-short.json'));
    doc.profile.safeZone.left = 1000;
    doc.profile.safeZone.top = 1600;
    assert.deepEqual(problems(doc), [['invalid-timeline', '$.profile.safeZone'], ['invalid-timeline', '$.profile.safeZone']]);
    const result = validateTimeline(doc);
    assert.deepEqual(result.ok ? [] : result.problems.map((p) => p.message), [
      'profile "vertical-1080x1920": safe zone top 1600 + bottom 380 leaves nothing of height 1920',
      'profile "vertical-1080x1920": safe zone left 1000 + right 140 leaves nothing of width 1080',
    ]);
  });

  it('refuses a timeline without a profile', () => {
    const doc = clone(fixture('explainer.json'));
    delete doc.profile;
    assert.deepEqual(problems(doc), [['invalid-timeline', '$.profile']]);
  });

  it('refuses kits it does not have, by name or by version', () => {
    // The lesson excerpt (a contracts sketch) uses sala, interprete@1.0.0 and verse-bar@1.0.0: none is the
    // application's (sala never was; interprete@1.0.0 moved to its channel's library, ADR-0042;
    // verse-bar@1.0.0 was retired with its format, ADR-0061).
    const codes = new Set(problems(fixture('lesson-excerpt.json')).map(([code]) => code));
    assert.deepEqual([...codes].sort(), ['unknown-kit']);
    const doc = clone(fixture('explainer.json'));
    doc.tracks[0].items[0].kit.version = '2.0.0';
    assert.deepEqual(problems(doc), [['unknown-kit', '$.tracks[0].items[0].kit']]);
    const result = validateTimeline(doc);
    assert.match(result.ok ? '' : result.problems[0]!.message, /still@2\.0\.0: available still@1\.0\.0/);
  });

  it('tells a timeline naming a retired kit that it was retired, where it last shipped, and what a channel does', () => {
    const doc = clone(fixture('explainer.json'));
    doc.tracks[0].items[0].kit = {name: 'room', version: '1.0.0'};
    const result = validateTimeline(doc);
    assert.deepEqual(result.ok ? [] : result.problems, [{
      code: 'unknown-kit',
      message: 'room@1.0.0: retired from the application (ADR-0061); v0.4.2 is the last release that carries it, and a channel that still needs it seals its own copy in its library (ADR-0042)',
      path: '$.tracks[0].items[0].kit',
    }]);
  });

  it('refuses a kit drawn for another output profile', () => {
    const doc = clone(fixture('vertical-short.json'));
    doc.tracks[0].items[0].kit = {name: 'brand-mark', version: '2.0.0'};
    doc.tracks[0].items[0].props = {look: clone(DEMO_LOOK), text: 'DEMO', icon: 'none'};
    assert.deepEqual(problems(doc), [['wrong-profile', '$.tracks[0].items[0].kit']]);
    const result = validateTimeline(doc);
    assert.match(result.ok ? '' : result.problems[0]!.message, /brand-mark@2\.0\.0 is drawn for youtube-1920x1080, not vertical-1080x1920/);
  });

  it('accepts a channel-neutral kit with a look in 16:9, and refuses a malformed look at its path', () => {
    const doc = clone(fixture('explainer.json'));
    doc.tracks[0].items[0].kit = {name: 'brand-mark', version: '2.0.0'};
    doc.tracks[0].items[0].props = {look: clone(DEMO_LOOK), text: 'DEMO', icon: 'none'};
    assert.deepEqual(problems(doc), []);
    doc.tracks[0].items[0].props.look.colors.accent = 'cyan';
    delete doc.tracks[0].items[0].props.look.fonts.serif;
    assert.deepEqual(problems(doc).sort(), [
      ['bad-props', '$.tracks[0].items[0].props.look.colors.accent'],
      ['bad-props', '$.tracks[0].items[0].props.look.fonts.serif'],
    ]);
  });

  it('refuses a look whose fonts the composer cannot draw: an unbundled family, or one without a role\'s faces', () => {
    const doc = clone(fixture('explainer.json'));
    doc.tracks[0].items[0].kit = {name: 'brand-mark', version: '2.0.0'};
    doc.tracks[0].items[0].props = {look: clone(DEMO_LOOK), text: 'DEMO', icon: 'none'};
    doc.tracks[0].items[0].props.look.fonts.display = 'anton';
    doc.tracks[0].items[0].props.look.fonts.serif = 'Anton';
    assert.deepEqual(problems(doc).sort(), [
      ['bad-props', '$.tracks[0].items[0].props.look.fonts.display'],
      ['bad-props', '$.tracks[0].items[0].props.look.fonts.serif'],
    ]);
  });

  it('refuses props a kit does not accept, at the offending field', () => {
    const doc = clone(fixture('explainer.json'));
    doc.tracks[0].items[1].props.fit = 'stretch';
    assert.deepEqual(problems(doc), [['bad-props', '$.tracks[0].items[1].props.fit']]);
    const unknown = clone(fixture('explainer.json'));
    unknown.tracks[1].items[0].props.colour = 'red';
    assert.deepEqual(problems(unknown).map(([code]) => code), ['bad-props']);
  });

  it('reports a malformed timeline as invalid-timeline', () => {
    assert.deepEqual(problems({kind: 'EditTimeline'}).map(([code]) => code)[0], 'invalid-timeline');
  });

  it('lists every kit version with what the catalog needs', () => {
    const ids = outputProfiles().map((p) => p.id);
    assert.deepEqual(listKits(ids).map((k) => [k.name, k.version, k.layer]), [
      ['brand-mark', '2.0.0', 'overlay'],
      ['captions', '1.0.0', 'fill'],
      ['captions', '1.1.0', 'overlay'],
      ['clip', '1.0.0', 'fill'],
      ['still', '1.0.0', 'fill'],
    ]);
    const captions = listKits(ids).find((k) => k.name === 'captions' && k.version === '1.1.0')!;
    assert.deepEqual(captions.examples, ['bottom', 'top', 'center', 'long', 'overflowing']);
    assert.deepEqual(captions.previews, {
      'youtube-1920x1080': 'previews/captions@1.1.0.youtube-1920x1080.png',
      'vertical-1080x1920': 'previews/captions@1.1.0.vertical-1080x1920.png',
    });
    // A kit drawn for some profiles is listed with them, and previews only there.
    const mark = listKits(ids).find((k) => k.name === 'brand-mark')!;
    assert.deepEqual([mark.profiles, mark.previews], [['youtube-1920x1080'], {'youtube-1920x1080': 'previews/brand-mark@2.0.0.youtube-1920x1080.png'}]);
    assert.deepEqual(listKits()[1]!.previews, {});
    assert.ok(listKits().every((k) => k.description.length > 0));
  });
});
