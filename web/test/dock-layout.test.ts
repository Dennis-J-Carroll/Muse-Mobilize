import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDock, dropTarget, returnTarget, sharesRow, sideBySide, type DockedCard } from '../src/dockLayout.ts';
import type { Pane } from '../src/types.ts';

const main = { x: 0, y: 100, width: 1200, height: 800 };
const canvas = { x: 0, y: 100, width: 1600, height: 800 };
const card = (id: string, region: DockedCard['region'], x: number, y: number, width: number, height: number, sized = false): DockedCard => ({ id, region, sized, rect: { x, y, width, height } });
const pane = (id: string, over: Partial<Pane> = {}): Pane => ({ id, type: 'editor', title: id, region: 'main', sizeMode: 'normal', ...over });

test('dropping on the right strip of a full-row card docks beside it, leaving that card at least 320px', () => {
  const docked = [card('chapter', 'main', 0, 100, 1200, 800)];
  const target = dropTarget({ x: 1150, y: 300 }, { width: 1000, height: 600 }, { docked, main, canvas, rightEmpty: false });
  assert.deepEqual(target && { anchorId: target.anchorId, side: target.side, region: target.region }, { anchorId: 'chapter', side: 'after', region: 'main' });
  assert.equal(target!.size!.width, 1200 - 320 - 10);
  assert.equal(target!.size!.height, 600);
});

test('the middle of a card is not a zone, so the card keeps floating there', () => {
  const docked = [card('chapter', 'main', 0, 100, 1200, 800)];
  assert.equal(dropTarget({ x: 600, y: 300 }, { width: 400, height: 400 }, { docked, main, canvas, rightEmpty: false }), null);
});

test('beside sized cards the dropped card uses the row free space and is refused below 320px', () => {
  const docked = [card('a', 'main', 0, 100, 500, 600, true), card('b', 'main', 510, 100, 500, 600, true)];
  const fits = dropTarget({ x: 1000, y: 300 }, { width: 400, height: 400 }, { docked, main, canvas, rightEmpty: false });
  assert.equal(fits, null, 'only 180px free in the row');
  const roomy = [card('a', 'main', 0, 100, 500, 600, true)];
  const t = dropTarget({ x: 20, y: 300 }, { width: 900, height: 400 }, { docked: roomy, main, canvas, rightEmpty: false });
  assert.equal(t!.side, 'before');
  assert.equal(t!.size!.width, 1200 - 500 - 10);
});

test('empty main, right edge and bottom edge are zones', () => {
  const empty = dropTarget({ x: 400, y: 400 }, { width: 500, height: 500 }, { docked: [card('muse', 'right', 1250, 100, 350, 800)], main, canvas, rightEmpty: false });
  assert.deepEqual(empty && { region: empty.region, anchorId: empty.anchorId, width: empty.size?.width }, { region: 'main', anchorId: null, width: 500 });
  const right = dropTarget({ x: 1590, y: 400 }, { width: 500, height: 500 }, { docked: [card('a', 'main', 0, 100, 1600, 800)], main: canvas, canvas, rightEmpty: true });
  assert.equal(right?.region, 'right');
  const bottom = dropTarget({ x: 600, y: 890 }, { width: 500, height: 500 }, { docked: [card('a', 'main', 0, 100, 1200, 700)], main, canvas, rightEmpty: false });
  assert.equal(bottom?.region, 'bottom');
});

test('right-column cards take drops above or below', () => {
  const docked = [card('a', 'main', 0, 100, 1200, 800), card('muse', 'right', 1250, 100, 350, 800)];
  const above = dropTarget({ x: 1400, y: 120 }, { width: 400, height: 400 }, { docked, main, canvas, rightEmpty: false });
  assert.deepEqual(above && { region: above.region, side: above.side, anchorId: above.anchorId, size: above.size }, { region: 'right', side: 'before', anchorId: 'muse', size: undefined });
});

test('applyDock moves the pane next to its anchor, clears floating, and sets the size', () => {
  const panes = [pane('a'), pane('b', { floating: { x: 1, y: 1, width: 400, height: 300, layer: 2 } }), pane('c', { region: 'right' })];
  const next = applyDock(panes, 'b', { region: 'main', anchorId: 'a', side: 'before', size: { width: 400, height: 300 } });
  assert.deepEqual(next.map((p) => p.id), ['b', 'a', 'c']);
  assert.equal(next[0].floating, undefined);
  assert.deepEqual(next[0].size, { width: 400, height: 300 });
  const end = applyDock(panes, 'a', { region: 'right', anchorId: null, side: 'after' });
  assert.deepEqual(end.map((p) => p.id), ['b', 'c', 'a']);
  assert.equal(end[2].region, 'right');
  assert.equal(end[2].size, undefined);
});

test('an unsized card shares a row only while a sized card sits next to it', () => {
  assert.deepEqual([...sharesRow([pane('a'), pane('b', { size: { width: 400, height: 300 } })])], ['a']);
  assert.deepEqual([...sharesRow([pane('a'), pane('c')])], []);
  assert.deepEqual([...sharesRow([pane('a'), pane('x', { region: 'right', size: { width: 1, height: 1 } }), pane('b', { size: { width: 400, height: 300 } })])], ['a']);
});

test('return to layout orders by x among main cards and fits the row (screencast case)', () => {
  const t1 = returnTarget({ x: 310, y: 130, width: 420, height: 700 }, [], main, ['sources']);
  assert.deepEqual(t1, { region: 'main', anchorId: null, side: 'after', size: { width: 420, height: 700 } });
  const docked = [card('chapter', 'main', 0, 100, 420, 700, true)];
  const t2 = returnTarget({ x: -400, y: 130, width: 300, height: 700 }, docked, main, ['chapter', 'sources']);
  assert.deepEqual(t2, { region: 'main', anchorId: 'chapter', side: 'before', size: { width: 320, height: 700 } });
});

test('a returning card that overlaps a docked card keeps its pane order (docked cards slid over)', () => {
  // A|B docked; A floated a little, B slid to the row start under it. Centres would say "after".
  const docked = [card('b', 'main', 0, 100, 595, 700, true)];
  const t = returnTarget({ x: 40, y: 140, width: 595, height: 700 }, docked, main, ['a', 'b']);
  assert.equal(t.anchorId, 'b');
  assert.equal(t.side, 'before');
  const later = returnTarget({ x: 40, y: 140, width: 595, height: 700 }, docked, main, ['b', 'a']);
  assert.equal(later.side, 'after');
});

test('a lone card spanning the main area returns unsized, so it keeps filling the desk', () => {
  const t = returnTarget({ x: 0, y: 100, width: 1190, height: 800 }, [], main, ['a']);
  assert.equal(t.size, undefined);
});

test('side by side gives every docked main card an equal share of one row', () => {
  const panes = [pane('a'), pane('b', { size: { width: 900, height: 500 } }), pane('m', { region: 'right' }), pane('f', { floating: { x: 0, y: 0, width: 1, height: 1, layer: 1 } })];
  const next = sideBySide(panes, 1200, new Map([['a', 700], ['b', 500]]));
  assert.deepEqual(next.find((p) => p.id === 'a')!.size, { width: 595, height: 700 });
  assert.deepEqual(next.find((p) => p.id === 'b')!.size, { width: 595, height: 500 });
  assert.equal(next.find((p) => p.id === 'm')!.size, undefined);
  assert.equal(next.find((p) => p.id === 'f')!.size, undefined);
});
