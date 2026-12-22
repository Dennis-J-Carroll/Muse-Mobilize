import test from 'node:test';
import assert from 'node:assert/strict';
import { splitHighlight } from '../src/sourceHighlight';

const marks = (text: string, needle: string) => splitHighlight(text, needle).filter((part) => part.match).map((part) => part.text);
const joined = (text: string, needle: string) => splitHighlight(text, needle).map((part) => part.text).join('');

test('an unaccented search marks the accented spelling, and the reverse', () => {
  assert.deepEqual(marks('Then Søren met Soren.', 'soren'), ['Søren', 'Soren']);
  assert.deepEqual(marks('Then Søren met Soren.', 'Søren'), ['Søren', 'Soren']);
});

test('marks stay aligned when folding changes the text length', () => {
  assert.deepEqual(marks('Æther ß Søren', 'soren'), ['Søren']);
  assert.deepEqual(marks('The Æther rose', 'aether'), ['Æther']);
  assert.deepEqual(marks('Zoe\u0308 left', 'zoe'), ['Zoe\u0308']);
});

test('a match inside one expanded letter marks the whole letter once', () => {
  assert.deepEqual(marks('Straße', 's'), ['S', 'ß']);
  assert.deepEqual(marks('Æon', 'e'), ['Æ']);
});

test('the text is always preserved, and nothing is marked without a match', () => {
  for (const needle of ['soren', 's', 'zzz', '  ', '\u0308']) assert.equal(joined('Æ Søren, Straße.', needle), 'Æ Søren, Straße.');
  assert.deepEqual(marks('Søren', 'zzz'), []);
  assert.deepEqual(marks('Søren', ' '), []);
  assert.deepEqual(marks('Søren', '\u0308'), []);
});
