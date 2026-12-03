// The vector interprete speaking with the face of @av/face: the drawing's mouths
// (lib/interprete@1.1.0) and the kit that reads a face's frames (interprete@1.2.0).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Interprete, REST} from '../src/kits/lib/interprete/1.1.0.js';
import {faceAt, kit} from '../src/kits/interprete/1.2.0.js';

const palette = {ink: '#2e2620', shirt: '#e9edf8', shirtDark: '#c9d0e6', vest: '#3a3f4f', vestLight: '#5a6175', button: '#4f9dff', inner: '#e9edf8', innerDark: '#c9d0e6', skin: '#f6b386', skinDark: '#cf7c4e', trousers: '#22252e', shoe: '#fafaf5', sole: '#dcd8cc'};
const draw = (mouth: Parameters<typeof Interprete>[0]['mouth']) => renderToStaticMarkup(React.createElement(Interprete, {t: 0, palette, pose: REST, x: 0, y: 0, mouth}));
const shape = {open: 0.9, width: 1, round: 0.05, teeth: 0.3, tongue: 0.35};

test('a wide mouth shows its teeth and tongue; a closed one is a line; a number still opens it as before', () => {
  const wide = draw(shape);
  assert.match(wide, /data-mouth="open"/);
  assert.match(wide, /data-teeth/);
  assert.match(wide, /data-tongue/);
  assert.match(draw({...shape, open: 0}), /data-mouth="shut"/);
  assert.match(draw(6), /data-mouth="open"/);
  assert.match(draw(0), /data-mouth="shut"/);
  // A rounder mouth is narrower.
  const rx = (svg: string) => Number(/data-mouth="open"[^>]*rx="([\d.]+)"|rx="([\d.]+)"[^>]*data-mouth="open"/.exec(svg)!.slice(1).find(Boolean));
  assert.ok(rx(draw({...shape, round: 1})) < rx(wide));
});

const frame = (over: Record<string, unknown> = {}) => ({
  v: 'D', mouth: shape, brows: {raise: 0.7, inner: 0.35}, corners: 0.3, lids: {upper: 0, lower: 0}, gaze: {x: 25, y: 0}, look: 'camera', ...over,
});

test("a face's frame becomes the interprete's mouth, brows, smile, look and blink, while its line lasts", () => {
  const face = {fps: 10, from: 1, frames: [frame(), frame({lids: {upper: 1, lower: 0}, v: 'A', mouth: {...shape, open: 0}})]};
  const at = faceAt(face, 1.04)!;
  assert.deepEqual(at.mouth, shape);
  assert.deepEqual(at.ex, {li: 7, lo: 3.15, ri: 7, ro: 3.15, sm: 0.3});
  assert.deepEqual(at.gaze, {x: 4, y: 0, h: 0});
  assert.equal(at.blink, 0);
  assert.equal(faceAt(face, 1.11)!.blink, 1);
  assert.equal(faceAt(face, 0.5), null);
  assert.equal(faceAt(face, 1.3), null);
});

test('the kit takes a face as a prop, and its schema checks it', () => {
  const example = kit.examples.find((e) => e.id === 'speaking')!;
  assert.ok(kit.props.safeParse(example.props).success);
  assert.equal(kit.props.safeParse({...example.props, face: {fps: 0, from: 0, frames: []}}).success, false);
});
