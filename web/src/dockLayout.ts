import type { Pane, Region } from './types';

/**
 * Where a card lands when it is dropped on (or returned to) the desk. Pure geometry: the canvas
 * passes in live DOM rects, so this file can be tested with plain numbers.
 */

export interface Rect { x: number; y: number; width: number; height: number }
export interface DockedCard { id: string; region: Region; rect: Rect; sized: boolean }
export interface DockTarget { region: Region; anchorId: string | null; side: 'before' | 'after'; size?: { width: number; height: number } }
export interface DropScene { docked: DockedCard[]; main: Rect; canvas: Rect; rightEmpty: boolean }

/** Matches `.region { gap: 10px }` and the 320px card minimum used everywhere else. */
export const GAP = 10;
export const MIN_WIDTH = 320;
const MIN_HEIGHT = 200;
const RIGHT_EDGE = 56;
const BOTTOM_EDGE = 48;

const inside = (p: { x: number; y: number }, r: Rect) => p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
const strip = (length: number) => Math.min(140, Math.max(48, length * 0.25));
const sameRow = (a: Rect, b: Rect) => Math.abs(a.y - b.y) < 4;

/** Room a new card may take in the main row of `anchor`: unsized row-mates keep 320px, sized ones keep their width. */
function rowRoom(anchor: DockedCard, docked: DockedCard[], main: Rect): number {
  const row = docked.filter((card) => card.region === 'main' && sameRow(card.rect, anchor.rect));
  const taken = row.reduce((sum, card) => sum + (card.sized ? card.rect.width : MIN_WIDTH), 0);
  return main.width - taken - GAP * row.length;
}

function fitBeside(anchor: DockedCard, scene: DropScene, card: { width: number; height: number }) {
  const room = rowRoom(anchor, scene.docked, scene.main);
  if (room < MIN_WIDTH) return null;
  return { width: Math.min(Math.max(MIN_WIDTH, card.width), room), height: Math.max(MIN_HEIGHT, card.height) };
}

/** The zone under the pointer, or null when the card should stay floating. */
export function dropTarget(point: { x: number; y: number }, card: { width: number; height: number }, scene: DropScene): DockTarget | null {
  const { canvas, docked, main } = scene;
  if (inside(point, canvas)) {
    if (scene.rightEmpty && point.x >= canvas.x + canvas.width - RIGHT_EDGE) return { region: 'right', anchorId: null, side: 'after' };
    if (point.y >= canvas.y + canvas.height - BOTTOM_EDGE) return { region: 'bottom', anchorId: null, side: 'after' };
  }
  for (const target of docked) {
    const r = target.rect;
    if (!inside(point, r)) continue;
    if (target.region === 'right') {
      const edge = strip(r.height);
      if (point.y <= r.y + edge) return { region: 'right', anchorId: target.id, side: 'before' };
      if (point.y >= r.y + r.height - edge) return { region: 'right', anchorId: target.id, side: 'after' };
      return null;
    }
    const edge = strip(r.width);
    const side = point.x <= r.x + edge ? 'before' : point.x >= r.x + r.width - edge ? 'after' : null;
    if (!side) return null;
    if (target.region === 'bottom') return { region: 'bottom', anchorId: target.id, side };
    const size = fitBeside(target, scene, card);
    return size ? { region: 'main', anchorId: target.id, side, size } : null;
  }
  if (!docked.some((item) => item.region === 'main') && inside(point, main)) {
    const width = Math.min(Math.max(MIN_WIDTH, card.width), main.width);
    return width >= main.width - 24 ? { region: 'main', anchorId: null, side: 'after' }
      : { region: 'main', anchorId: null, side: 'after', size: { width, height: Math.max(MIN_HEIGHT, card.height) } };
  }
  return null;
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * "Return to layout": dock into main where the card sits. Docked cards slide over while a card floats,
 * so when it overlaps one it keeps its pane order (`order`: the card and the docked main cards, desk order); otherwise
 * it goes by x. A lone card that spans the main area returns unsized, so it keeps filling the desk.
 */
export function returnTarget(rect: Rect, dockedMain: DockedCard[], main: Rect, order: string[]): DockTarget {
  const height = Math.max(MIN_HEIGHT, rect.height);
  const width = Math.max(MIN_WIDTH, rect.width);
  if (!dockedMain.length) {
    return width >= main.width - 24 ? { region: 'main', anchorId: null, side: 'after' } : { region: 'main', anchorId: null, side: 'after', size: { width, height } };
  }
  const ordered = [...dockedMain].sort((a, b) => a.rect.x - b.rect.x);
  let anchor: DockedCard;
  let side: 'before' | 'after';
  if (dockedMain.some((card) => overlaps(card.rect, rect))) {
    const at = (id: string) => order.indexOf(id);
    const mine = order.findIndex((id) => !dockedMain.some((card) => card.id === id));
    const inOrder = [...dockedMain].sort((a, b) => at(a.id) - at(b.id));
    const next = inOrder.find((card) => at(card.id) > mine);
    anchor = next ?? inOrder[inOrder.length - 1];
    side = next ? 'before' : 'after';
  } else {
    const centre = rect.x + rect.width / 2;
    const next = ordered.find((card) => card.rect.x + card.rect.width / 2 > centre);
    anchor = next ?? ordered[ordered.length - 1];
    side = next ? 'before' : 'after';
  }
  const room = rowRoom(anchor, dockedMain, main);
  return { region: 'main', anchorId: anchor.id, side, size: { width: Math.max(MIN_WIDTH, Math.min(width, room)), height } };
}

/** Move a pane next to its anchor (or to the end of the region), docked and at the target size. */
export function applyDock(panes: Pane[], paneId: string, target: DockTarget): Pane[] {
  const moving = panes.find((pane) => pane.id === paneId);
  if (!moving) return panes;
  const { size: _old, floating: _floating, ...rest } = moving;
  const docked: Pane = { ...rest, region: target.region, sizeMode: 'normal', ...(target.size ? { size: target.size } : {}) };
  const others = panes.filter((pane) => pane.id !== paneId);
  let index = target.anchorId ? others.findIndex((pane) => pane.id === target.anchorId) : -1;
  if (index !== -1) index += target.side === 'after' ? 1 : 0;
  else {
    const last = others.map((pane) => pane.region === target.region).lastIndexOf(true);
    index = last === -1 ? others.length : last + 1;
  }
  return [...others.slice(0, index), docked, ...others.slice(index)];
}

const onDeskInMain = (pane: Pane) => pane.region === 'main' && pane.sizeMode === 'normal' && !pane.floating && !pane.sessionOnly;

/** Unsized main cards that share a row because a sized card sits next to them. Derived, never stored. */
export function sharesRow(panes: Pane[]): Set<string> {
  const row = panes.filter(onDeskInMain);
  return new Set(row.filter((pane, i) => !pane.size && (row[i - 1]?.size || row[i + 1]?.size)).map((pane) => pane.id));
}

/** Every docked main card gets an equal share of one row; heights come from what is on screen. */
export function sideBySide(panes: Pane[], mainWidth: number, heights: Map<string, number>): Pane[] {
  const row = panes.filter(onDeskInMain);
  if (!row.length) return panes;
  const width = Math.max(MIN_WIDTH, Math.floor((mainWidth - GAP * (row.length - 1)) / row.length));
  const ids = new Set(row.map((pane) => pane.id));
  return panes.map((pane) => ids.has(pane.id) ? { ...pane, size: { width, height: Math.max(MIN_HEIGHT, heights.get(pane.id) ?? pane.size?.height ?? 480) } } : pane);
}

/** The outline shown while dragging: roughly where and how big the card will be. */
export function previewRect(target: DockTarget, scene: DropScene): Rect {
  const anchor = scene.docked.find((card) => card.id === target.anchorId)?.rect;
  if (anchor && target.region === 'right') {
    const half = Math.max(48, anchor.height / 2);
    return { x: anchor.x, y: target.side === 'before' ? anchor.y : anchor.y + anchor.height - half, width: anchor.width, height: half };
  }
  if (anchor) {
    const width = Math.min(target.size?.width ?? anchor.width / 2, anchor.width);
    return { x: target.side === 'before' ? anchor.x : anchor.x + anchor.width - width, y: anchor.y, width, height: anchor.height };
  }
  const { canvas, main } = scene;
  if (target.region === 'right') return { x: canvas.x + canvas.width - 360, y: canvas.y, width: 360, height: canvas.height };
  if (target.region === 'bottom') return { x: canvas.x, y: canvas.y + canvas.height - 220, width: canvas.width, height: 220 };
  return { x: main.x, y: main.y, width: target.size?.width ?? main.width, height: Math.min(target.size?.height ?? main.height, main.height) };
}
