import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {describe, it} from 'node:test';
import {parseInfographicSpec, SceneSchema} from '../src/schema.js';
import {markupAt} from './frame.js';

const palette = {ink: '#0D0B16', paper: '#FEFBF6', primary: '#423E8E', secondary: '#211F47', accent: '#D77733', muted: '#8A879B'};
const items = [{label: 'Light', detail: 'the wick', tag: 'T-1'}, {label: 'Trim', detail: 'the flame', tag: 'T-2'}];
const specOf = (template: string, more: object = {}) =>
  parseInfographicSpec({version: 1, name: 'n', palette, scenes: [{id: 's', template, durationInFrames: 200, title: 'Lamps', items, ...more}]});
/** The words on screen, each element's text apart. */
const words = (template: string, more: object = {}, frame = 60) =>
  markupAt(specOf(template, more), frame).split(/<[^>]*>/).map((text) => text.trim()).filter(Boolean);

describe('the words of a scene', () => {
  // What a template draws of its own: numbers, marks, and headings that suit any subject.
  const OWN = /^(\d\d|\d\d — \d\d|λ|▋|→|BEFORE|AFTER|COMMANDS)$/;
  const GIVEN = new Set(['Lamps', ...items.flatMap((item) => [item.label, item.label.toLowerCase(), item.detail, item.tag, `→ ${item.tag}`])]);

  const untagged = items.map(({label, detail}) => ({label, detail}));
  for (const [items, more] of [['', {}], [', its items without tags', {items: untagged}], [', without items', {items: []}]] as const) for (const template of SceneSchema.shape.template.options) {
    it(`${template}${items}: every word is the spec's, or suits any subject`, () => {
      const drawn = words(template, more);
      assert.ok(drawn.includes('Lamps'));
      assert.deepEqual(drawn.filter((word) => !GIVEN.has(word) && !OWN.test(word)), []);
    });
  }

  it('comparison heads its columns with the scene\'s words', () => {
    const drawn = words('comparison', {columns: ['OIL', 'GAS']});
    assert.ok(drawn.includes('OIL') && drawn.includes('GAS'));
    assert.ok(!drawn.includes('BEFORE') && !drawn.includes('AFTER'));
  });

  it('comparison marks its corners with the scene\'s words, else with its first items\' tags', () => {
    const marks = (more: object) => words('comparison', more).filter((word) => ['HERS', 'HIS', 'T-1', 'T-2'].includes(word));
    assert.deepEqual(marks({badges: ['HERS', 'HIS'], items: untagged}), ['HERS', 'HIS']);
    assert.deepEqual(marks({}), ['T-1', 'T-1', 'T-2', 'T-2'], 'the corner and the item');
    assert.deepEqual(marks({items: untagged}), []);
  });

  it('orbit draws the card at its centre when the scene names one', () => {
    const drawn = words('orbit', {center: {title: 'lantern', subtitle: 'a small sun'}});
    assert.deepEqual(drawn.filter((word) => ['lantern', 'a small sun'].includes(word)), ['lantern', 'a small sun']);
  });

  it('commands types the scene\'s program before each label', () => {
    const command = {name: 'lantern', args: '--help', usage: 'usage: lantern <command>', window: '~/harbour', heading: 'WHAT IT DOES'};
    const drawn = words('commands', {command});
    for (const word of ['~/harbour', 'lantern', '--help', 'usage: lantern <command>'.replace('<', '&lt;').replace('>', '&gt;'), 'WHAT IT DOES', 'lantern Light', 'lantern Trim']) assert.ok(drawn.includes(word), word);
    assert.ok(words('commands', {command: {name: 'lantern'}}).filter((word) => word === 'lantern').length === 2, 'the window is titled with the name');
  });

  it('timeline types the program before the step it is at', () => {
    const command = {name: 'lantern'};
    assert.ok(words('timeline', {command}, 10).includes('lantern light'));
    assert.ok(words('timeline', {command}, 150).includes('lantern trim'));
  });
});

/**
 * Each template with its words given, beside what the code of 0.11.0 drew when it had those same
 * words fixed: the markup of these frames, hashed. A change of a template's look changes them; a
 * change of where its words come from does not.
 */
const AS_BEFORE: Record<string, {given: object; markup: string}> = {
  title: {given: {eyebrow: 'Keeping a light'}, markup: '3e4ea59d0902b5680116d0f8fab66681c660567fd1c7a39857231706f74d24be'},
  comparison: {given: {columns: ['BEFORE / OIL', 'AFTER / GAS']}, markup: '42f665e04e22cfa466ed63d1317d5a3314d64f21aa18ab10759366634b9255f3'},
  'comparison, no tags': {given: {template: 'comparison', columns: ['BEFORE / OIL', 'AFTER / GAS'], badges: ['THEIRS', 'OURS'], items: items.map(({label, detail}) => ({label, detail}))}, markup: 'ea3ba35a57dbaf26f51da08fb5dfc4668f576deaf6f6ccdfa84217baea003529'},
  orbit: {given: {center: {title: 'lantern', subtitle: 'a small sun'}}, markup: '3907897f009aebe70e9a5463b17c91b9abb7abe2553d16b8b7bd5803d5f3e5d3'},
  commands: {given: {command: {name: 'lantern', args: '-z', usage: 'usage: lantern [-w wick] [-o oil]', window: '~/harbour — lantern', heading: 'WHAT IT DOES'}}, markup: '23ee70e8a59798b0d573d277dade98d47c1cd4fde4cba62238d2cda002d094ff'},
  timeline: {given: {command: {name: 'lantern'}}, markup: 'f776ae772eaa92588254334c8147363a8df728cf01618fde5704b662c649ff15'},
};
const FRAMES = [0, 15, 60, 120, 199];

describe('a spec that says the words is drawn as before, byte for byte', () => {
  for (const [template, {given, markup}] of Object.entries(AS_BEFORE)) {
    it(template, () => {
      const frames = FRAMES.map((frame) => markupAt(specOf(template, given), frame));
      assert.equal(new Set(frames).size, FRAMES.length, 'the frames differ from one another');
      assert.equal(createHash('sha256').update(frames.join('\n')).digest('hex'), markup);
    });
  }
});
