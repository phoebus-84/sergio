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
    // The lesson excerpt (a contracts sketch) uses sala, interprete@1.0.0 and verse-bar@1.0.0: sala does
    // not exist, interprete@1.0.0 is no longer the application's (it moved to its channel's library,
    // ADR-0042; the lesson's is 1.1.0), and the sketch's verse-bar props are not the real kit's.
    const codes = new Set(problems(fixture('lesson-excerpt.json')).map(([code]) => code));
    assert.deepEqual([...codes].sort(), ['bad-props', 'unknown-kit']);
    const doc = clone(fixture('explainer.json'));
    doc.tracks[0].items[0].kit.version = '2.0.0';
    assert.deepEqual(problems(doc), [['unknown-kit', '$.tracks[0].items[0].kit']]);
    const result = validateTimeline(doc);
    assert.match(result.ok ? '' : result.problems[0]!.message, /still@2\.0\.0: available still@1\.0\.0/);
  });

  it('refuses a kit drawn for another output profile', () => {
    const doc = clone(fixture('vertical-short.json'));
    doc.tracks[0].items[0].kit = {name: 'block-title', version: '1.0.0'};
    doc.tracks[0].items[0].props = {look: clone(DEMO_LOOK), kicker: 'CHAPTER I', title: 'THE CONTEXT'};
    assert.deepEqual(problems(doc), [['wrong-profile', '$.tracks[0].items[0].kit']]);
    const result = validateTimeline(doc);
    assert.match(result.ok ? '' : result.problems[0]!.message, /block-title@1\.0\.0 is drawn for youtube-1920x1080, not vertical-1080x1920/);
  });

  it('accepts a channel-neutral lesson kit with a look in 16:9, and refuses a malformed look at its path', () => {
    const doc = clone(fixture('explainer.json'));
    doc.tracks[0].items[0].kit = {name: 'block-title', version: '1.0.0'};
    doc.tracks[0].items[0].props = {look: clone(DEMO_LOOK), kicker: 'CHAPTER I', title: 'THE CONTEXT'};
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
    doc.tracks[0].items[0].kit = {name: 'block-title', version: '1.0.0'};
    doc.tracks[0].items[0].props = {look: clone(DEMO_LOOK), kicker: 'CHAPTER I', title: 'THE CONTEXT'};
    doc.tracks[0].items[0].props.look.fonts.display = 'anton';
    doc.tracks[0].items[0].props.look.fonts.serif = 'Anton';
    assert.deepEqual(problems(doc).sort(), [
      ['bad-props', '$.tracks[0].items[0].props.look.fonts.display'],
      ['bad-props', '$.tracks[0].items[0].props.look.fonts.serif'],
    ]);
  });

  it('refuses panel phases at one instant, and a storm faster than a bolt lasts', () => {
    const doc = clone(fixture('explainer.json'));
    const picture = {kind: 'picture', src: {$asset: 'scene-01-woods'}};
    doc.tracks[0].items[0].kit = {name: 'panel', version: '1.0.0'};
    doc.tracks[0].items[0].props = {look: clone(DEMO_LOOK), phases: [{at: 0, content: picture}, {at: 0, content: picture}]};
    assert.deepEqual(problems(doc), [['bad-props', '$.tracks[0].items[0].props.phases']]);
    doc.tracks[0].items[0].kit = {name: 'room', version: '1.0.0'};
    doc.tracks[0].items[0].props = {look: clone(DEMO_LOOK), room: {image: {$asset: 'scene-01-woods'}, sky: [{poly: [[0, 0], [100, 0], [100, 100]], period: 1}]}};
    assert.deepEqual(problems(doc), [['bad-props', '$.tracks[0].items[0].props.room.sky[0].period']]);
  });

  it('refuses malformed teaching tools at their paths', () => {
    const doc = clone(fixture('explainer.json'));
    const item = doc.tracks[0].items[0];
    const pic = {src: {$asset: 'scene-01-woods'}};
    const look = clone(DEMO_LOOK);
    const refused = (name: string, props: Record<string, unknown>, version = '1.0.0') => {
      item.kit = {name, version};
      item.props = {look, ...props};
      return problems(doc);
    };
    const at = (path: string) => [['bad-props', `$.tracks[0].items[0].props.${path}`]];
    assert.deepEqual(refused('panel', {phases: [{at: 0, layers: [{split: {items: [pic]}}]}]}, '1.1.0'), at('phases[0].layers[0].split.items'));
    assert.deepEqual(refused('text-stack', {x: 0, y: 0, items: [{kind: 'title', text: 'A', at: 0, color: 'red'}]}), at('items[0]'));
    assert.deepEqual(refused('word-tracks', {lines: ['a b.'], read: [2, 1]}), at('read'));
    assert.deepEqual(refused('interlinear', {x: 960, y: 300, width: 900, words: [{text: 'Non', gloss: 'not', at: 0, glossAt: 1}], strike: {indices: [1], at: 2}}), at('strike.indices'));
    assert.deepEqual(refused('monitor-wall', {cells: []}), at('cells'));
    const row = {...pic, keyword: 'K', figure: 'F', at: 0};
    assert.deepEqual(refused('summary', {rows: Array.from({length: 9}, () => row)}), at('rows'));
    const times = {a: 2, b: 1, tear: 3, verb: 4, result: 5, end: 6};
    const labels = {a: 'A', b: 'B', verb: 'V', result: 'R'};
    assert.deepEqual(refused('merge', {picture: pic, times, labels}), at('times'));
    const card = {word: 'W', gloss: 'g', icon: 'bruise', at: 0};
    assert.deepEqual(refused('cards', {picture: pic, cards: [card, card, card, card], times: {human: 1, end: 2}}), at('cards'));
    const step = {word: 'W', gloss: 'g'};
    assert.deepEqual(refused('stack', {picture: pic, steps: [step, step], labels: {weight: 'W'}, times: {w1: 0, w2: 1, w3: 2, stairs: 3, s1: 4, s2: 5, s3: 6, collapse: 7}}), at('steps'));
    const sylTimes = {sample: 0, vowel: 1, breath: 2, figure: 3, metric: 4};
    const sylLabels = {counted: 'C', metric: 'M', rule: 'R', ruleResult: 'RR'};
    assert.deepEqual(refused('syllables', {syllables: ['a', 'b', 'c'], merges: [{a: 0, b: 2, label: 'ac', vowels: 'a', text: 't', at: 1}], metric: 2, times: sylTimes, labels: sylLabels}), at('merges[0].b'));
    assert.deepEqual(refused('rhymes', {ends: ['a', 'b'], scheme: 'AA', pair: [0, 2], title: 'T', label: 'L', times: {rhymes: 0, a: 1, b: 2, close: 3}}), at('pair'));
  });

  it('refuses teaching tools whose times or data contradict themselves', () => {
    const doc = clone(fixture('explainer.json'));
    const item = doc.tracks[0].items[0];
    const pic = {src: {$asset: 'scene-01-woods'}};
    const look = clone(DEMO_LOOK);
    const refused = (name: string, props: Record<string, unknown>) => {
      item.kit = {name, version: '1.0.0'};
      item.props = {look, ...props};
      return problems(doc);
    };
    const at = (path: string) => [['bad-props', `$.tracks[0].items[0].props.${path}`]];
    assert.deepEqual(refused('text-stack', {x: 0, y: 0, items: [{kind: 'title', text: 'A', at: 2, until: 1}]}), at('items[0].until'));
    assert.deepEqual(refused('text-stack', {x: 0, y: 0, items: [{kind: 'title', text: 'A', at: 0, color: 'plate'}]}), at('items[0]'));
    assert.deepEqual(refused('story-fx', {effects: [{lightline: {at: 3, until: 1}}]}), at('effects[0].lightline.until'));
    assert.deepEqual(refused('interlinear', {x: 960, y: 300, width: 900, words: [{text: 'Non', gloss: 'not', at: 2, glossAt: 1}]}), at('words[0].glossAt'));
    assert.deepEqual(refused('timeline', {box: {x: 0, y: 0, w: 900, h: 170}, axis: {from: 1860, to: 1900, marks: [{year: 1890, at: 0}, {year: 1870, at: 1}]}}), at('axis'));
    const labels = {a: 'A', b: 'B', verb: 'V', result: 'R'};
    assert.deepEqual(refused('merge', {picture: pic, times: {a: 1, b: 2, tear: 0.5, verb: 4, result: 5, end: 6}, labels}), at('times'));
    const card = {word: 'W', gloss: 'g', icon: 'bruise', at: 3};
    assert.deepEqual(refused('cards', {picture: pic, cards: [card], times: {human: 4, end: 2}}), at('times'));
    const simTimes = {subject: 0, etym: 1, like: 3, open: 3.2, close: 4, dark: 5};
    assert.deepEqual(refused('simile', {picture: pic, eye: {x: 0.5, y: 0.5}, times: simTimes, labels: {like: 'L', open: 'O', close: 'C'}}), at('times'));
    assert.deepEqual(refused('simile', {picture: pic, eye: {x: 0.5, y: 0.5}, times: {...simTimes, open: 5, close: 6, dark: 7}, labels: {etymOrigin: 'o', like: 'L', open: 'O', close: 'C'}}), at('labels.etymWord'));
    const syl = (extra: Record<string, unknown>) => ({syllables: ['a', 'b', 'c', 'd'], metric: 3, times: {sample: 0, vowel: 1, breath: 2, figure: 3, metric: 4},
      labels: {counted: 'C', metric: 'M', rule: 'R', ruleResult: 'RR'}, merges: [{a: 1, b: 2, label: 'bc', vowels: 'b', text: 't', at: 2.5}], ...extra});
    assert.deepEqual(refused('syllables', syl({metric: 2})), at('metric'));
    assert.deepEqual(refused('syllables', syl({metric: 2, merges: [{a: 1, b: 2, label: 'x', vowels: 'v', text: 't', at: 2.5}, {a: 2, b: 3, label: 'y', vowels: 'v', text: 't', at: 2.6}]})), at('merges[1].a'));
    assert.deepEqual(refused('syllables', syl({times: {sample: 2, vowel: 1, breath: 3, figure: 4, metric: 5}})), at('times'));
  });

  it('refuses a 16:9 lesson kit in a 9:16 timeline', () => {
    const doc = clone(fixture('vertical-short.json'));
    doc.tracks[0].items[0].kit = {name: 'chapter-opener', version: '1.0.0'};
    doc.tracks[0].items[0].props = {look: clone(DEMO_LOOK), kicker: 'CHAPTER I', title: 'THE CONTEXT'};
    assert.deepEqual(problems(doc), [['wrong-profile', '$.tracks[0].items[0].kit']]);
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
      ['block-title', '1.0.0', 'overlay'],
      ['brand-mark', '2.0.0', 'overlay'],
      ['captions', '1.0.0', 'fill'],
      ['captions', '1.1.0', 'overlay'],
      ['cards', '1.0.0', 'fill'],
      ['chapter-opener', '1.0.0', 'fill'],
      ['clip', '1.0.0', 'fill'],
      ['cover', '1.0.0', 'fill'],
      ['figure-title', '1.0.0', 'overlay'],
      ['interlinear', '1.0.0', 'overlay'],
      ['interprete', '1.1.0', 'fill'],
      ['interprete', '1.2.0', 'fill'],
      ['merge', '1.0.0', 'fill'],
      ['monitor-wall', '1.0.0', 'fill'],
      ['oxymoron', '1.0.0', 'fill'],
      ['panel', '1.0.0', 'fill'],
      ['panel', '1.1.0', 'fill'],
      ['progress', '1.0.0', 'overlay'],
      ['rhymes', '1.0.0', 'fill'],
      ['room', '1.0.0', 'fill'],
      ['simile', '1.0.0', 'fill'],
      ['stack', '1.0.0', 'fill'],
      ['still', '1.0.0', 'fill'],
      ['story-fx', '1.0.0', 'fill'],
      ['summary', '1.0.0', 'fill'],
      ['syllables', '1.0.0', 'fill'],
      ['text-stack', '1.0.0', 'overlay'],
      ['timeline', '1.0.0', 'fill'],
      ['verse-bar', '1.0.0', 'overlay'],
      ['warp', '1.0.0', 'fill'],
      ['word-tracks', '1.0.0', 'fill'],
    ]);
    const captions = listKits(ids).find((k) => k.name === 'captions' && k.version === '1.1.0')!;
    assert.deepEqual(captions.examples, ['bottom', 'top', 'center', 'long', 'overflowing']);
    assert.deepEqual(captions.previews, {
      'youtube-1920x1080': 'previews/captions@1.1.0.youtube-1920x1080.png',
      'vertical-1080x1920': 'previews/captions@1.1.0.vertical-1080x1920.png',
    });
    // A format's kit is listed with the profiles it is drawn for, and previews only there.
    const title = listKits(ids).find((k) => k.name === 'block-title')!;
    assert.deepEqual([title.profiles, title.previews], [['youtube-1920x1080'], {'youtube-1920x1080': 'previews/block-title@1.0.0.youtube-1920x1080.png'}]);
    assert.deepEqual(listKits()[1]!.previews, {});
    assert.ok(listKits().every((k) => k.description.length > 0));
  });
});
