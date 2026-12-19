import { describe, expect, it } from 'vitest';
import type { Op } from '../history';
import type { Item, Shape, TextItem } from '../types';
import type { CanvasView } from '../view';
import { SpaceTool } from './space';

function shape(id: string, y1: number, y2: number): Shape {
  return { id, type: 'shape', kind: 'rect', x1: 10, y1, x2: 50, y2, color: '#000', size: 2 };
}

function text(id: string, y: number): TextItem {
  return { id, type: 'text', x: 10, y, w: 100, text: 'hi', size: 16, color: '#000' };
}

// what the tool asks of the view: one ready page at the top left, the zoom given
function setup(items: Item[], zoom = 1) {
  const ops: Op[] = [];
  const hidden: Item[][] = [];
  const page = { meta: { id: 'p', w: 600, h: 800, paper: { style: 'blank', spacing: 24, color: 'white' } }, items, ready: true };
  const view = {
    cam: { x: 0, y: 0, zoom },
    dpr: 1,
    width: 600,
    isBoard: false,
    rects: [{ x: 0, y: 0, w: 600, h: 800 }],
    doc: { pageCount: 1, pageAt: () => page },
    history: { run: (op: Op) => ops.push(op) },
    pageAtScreen: () => 0,
    pageY: () => 0,
    requestLive: () => {},
    hide: (_: number, list: Item[]) => hidden.push(list),
    unhide: () => {},
    toDevice: (_: number, box: unknown) => box
  };
  return { tool: new SpaceTool(view as unknown as CanvasView), ops, hidden };
}

function drag(tool: SpaceTool, from: number, to: number) {
  tool.down({ x: 100, y: from, pressure: 0.5, time: 0 });
  tool.move({ x: 100, y: (from + to) / 2, pressure: 0.5, time: 8 });
  tool.move({ x: 100, y: to, pressure: 0.5, time: 16 });
  tool.up();
}

describe('space tool', () => {
  it('moves what starts below the touch down by the drag, in one undo step', () => {
    const above = shape('a', 20, 80);
    const across = shape('b', 90, 150);
    const below = shape('c', 200, 260);
    const { tool, ops, hidden } = setup([above, across, below]);
    drag(tool, 100, 160);
    expect(hidden).toEqual([[below]]);
    expect(ops).toHaveLength(1);
    const op = ops[0];
    if (op.type !== 'items') throw new Error('not an items op');
    expect(op.removed).toEqual([{ item: below, index: 2 }]);
    expect(op.added).toHaveLength(1);
    expect(op.added[0].index).toBe(2);
    expect(op.added[0].item).toMatchObject({ id: 'c', y1: 260, y2: 320 });
  });

  it('counts the drag in page units', () => {
    const t = text('t', 300);
    const { tool, ops } = setup([t], 2);
    drag(tool, 100, 140);
    const op = ops[0];
    if (op.type !== 'items') throw new Error('not an items op');
    expect(op.added[0].item).toMatchObject({ y: 320 });
  });

  it('closes a gap upwards, no further than the top of the page', () => {
    const { tool, ops } = setup([shape('c', 200, 260)]);
    drag(tool, 150, -400);
    const op = ops[0];
    if (op.type !== 'items') throw new Error('not an items op');
    // the box of the shape reaches a little past its line, that box lands on the top
    const y1 = (op.added[0].item as Shape).y1;
    expect(y1).toBeGreaterThan(0);
    expect(y1).toBeLessThan(5);
  });

  it('keeps the page as it is for a tap or when nothing is below', () => {
    const { tool, ops } = setup([shape('a', 20, 80)]);
    drag(tool, 100, 101);
    drag(tool, 100, 200);
    expect(ops).toHaveLength(0);
  });
});
