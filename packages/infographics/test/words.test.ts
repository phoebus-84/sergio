import assert from 'node:assert/strict';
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

  for (const template of SceneSchema.shape.template.options) {
    it(`${template}: every word is the spec's, or suits any subject`, () => {
      const drawn = words(template);
      assert.ok(drawn.includes('Lamps'));
      assert.deepEqual(drawn.filter((word) => !GIVEN.has(word) && !OWN.test(word)), []);
    });
  }

  it('comparison heads its columns with the scene\'s words', () => {
    const drawn = words('comparison', {columns: ['OIL', 'GAS']});
    assert.ok(drawn.includes('OIL') && drawn.includes('GAS'));
    assert.ok(!drawn.includes('BEFORE') && !drawn.includes('AFTER'));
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
