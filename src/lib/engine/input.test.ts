import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Input } from './input';
import type { PointerKind, Sample, Tool } from './tools/tool';
import type { CanvasView } from './view';

// a tool that writes down what it was given
function recorder() {
  const calls: string[] = [];
  const samples: Sample[] = [];
  const tool: Tool = {
    down: (s) => {
      calls.push('down');
      samples.push(s);
    },
    move: (s) => {
      calls.push('move');
      samples.push(s);
    },
    up: () => calls.push('up'),
    cancel: () => calls.push('cancel')
  };
  return { tool, calls, samples };
}

function setup(button: 'eraser' | 'off' = 'eraser') {
  const live = Object.assign(new EventTarget(), { setPointerCapture: () => {} });
  const view = {
    left: 0,
    top: 0,
    live,
    tool: null as Tool | null,
    settle: () => {},
    liveNow: () => {},
    requestLive: () => {}
  };
  const pen = recorder();
  const eraser = recorder();
  const hand = recorder();
  new Input(
    view as unknown as CanvasView,
    { pick: () => pen.tool, eraser: eraser.tool, button: () => (button === 'eraser' ? eraser.tool : null), hand: hand.tool },
    { fingerDraws: () => false }
  );
  let t = 0;
  const send = (
    type: string,
    x: number,
    pressure: number,
    opts: { buttons?: number; button?: number; kind?: PointerKind } = {}
  ) => {
    const e = Object.assign(new Event(type), {
      pointerId: 1,
      pointerType: opts.kind ?? 'pen',
      clientX: x,
      clientY: 10,
      pressure,
      button: opts.button ?? (type === 'pointermove' ? -1 : 0),
      buttons: opts.buttons ?? (type === 'pointerup' ? 0 : 1),
      shiftKey: false,
      preventDefault: () => {}
    });
    Object.defineProperty(e, 'timeStamp', { value: t++ });
    live.dispatchEvent(e);
  };
  // a line going right, every sample with the given pressures
  const stroke = (pressures: number[], opts: { button?: number; buttons?: number; kind?: PointerKind } = {}) => {
    send('pointerdown', 10, pressures[0], opts);
    for (let i = 1; i < pressures.length; i++) {
      send('pointermove', 10 + i, pressures[i], { buttons: opts.buttons, kind: opts.kind });
    }
    send('pointerup', 10 + pressures.length, 0, { kind: opts.kind });
  };
  return { pen, eraser, stroke, send };
}

describe('pen side button without pressure', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { activeElement: null, getSelection: () => null });
    vi.stubGlobal('HTMLElement', class {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('erases a stroke whose pressure stays 0', () => {
    const { pen, eraser, stroke } = setup();
    stroke([0, 0, 0, 0, 0, 0]);
    expect(pen.calls).toEqual([]);
    expect(eraser.calls).toEqual(['down', 'move', 'move', 'move', 'move', 'move', 'up']);
    expect(eraser.samples.map((s) => s.x)).toEqual([10, 11, 12, 13, 14, 15]);
  });

  it('keeps erasing when pressure comes once it is decided', () => {
    const { pen, eraser, stroke } = setup();
    stroke([0, 0, 0, 0, 0.5, 0.5]);
    expect(pen.calls).toEqual([]);
    expect(eraser.calls.filter((c) => c === 'move').length).toBe(5);
  });

  it('writes when the pressure comes after a first sample at 0', () => {
    const { pen, eraser, stroke } = setup();
    stroke([0, 0.3, 0.5, 0.5]);
    expect(eraser.calls).toEqual([]);
    expect(pen.calls).toEqual(['down', 'move', 'move', 'move', 'up']);
    expect(pen.samples.map((s) => s.x)).toEqual([10, 11, 12, 13]);
  });

  it('writes at once when the pen starts with pressure', () => {
    const { pen, send } = setup();
    send('pointerdown', 10, 0.4);
    expect(pen.calls).toEqual(['down']);
  });

  it('decides as soon as the pen moved far enough', () => {
    const { eraser, send } = setup();
    send('pointerdown', 10, 0);
    expect(eraser.calls).toEqual([]);
    send('pointermove', 20, 0);
    expect(eraser.calls).toEqual(['down', 'move']);
  });

  it('erases at a tap with the button', () => {
    const { pen, eraser, stroke } = setup();
    stroke([0]);
    expect(pen.calls).toEqual([]);
    expect(eraser.calls).toEqual(['down', 'up']);
  });

  it('drops a stroke cut off before it was decided', () => {
    const { pen, eraser, send } = setup();
    send('pointerdown', 10, 0);
    send('pointercancel', 10, 0, { buttons: 0 });
    expect(pen.calls).toEqual([]);
    expect(eraser.calls).toEqual([]);
  });

  it('erases a stroke that comes as moves with a button and no pointerdown', () => {
    const { pen, eraser, send } = setup();
    send('pointermove', 5, 0, { buttons: 0 });
    for (let i = 0; i < 6; i++) send('pointermove', 10 + i, 0);
    send('pointermove', 20, 0, { buttons: 0 });
    expect(pen.calls).toEqual([]);
    expect(eraser.calls).toEqual(['down', 'move', 'move', 'move', 'move', 'move', 'up']);
    expect(eraser.samples.map((s) => s.x)).toEqual([10, 11, 12, 13, 14, 15]);
    // the next hover starts nothing
    send('pointermove', 30, 0, { buttons: 0 });
    expect(eraser.calls.length).toBe(7);
  });

  it('ends a stroke without a pointerdown when the pen leaves', () => {
    const { eraser, send } = setup();
    for (let i = 0; i < 6; i++) send('pointermove', 10 + i, 0);
    send('pointerleave', 16, 0, { buttons: 0 });
    expect(eraser.calls.at(-1)).toBe('up');
  });

  it('leaves hover moves of the pen alone when the button does nothing', () => {
    const { pen, eraser, send } = setup('off');
    for (let i = 0; i < 6; i++) send('pointermove', 10 + i, 0);
    expect(pen.calls).toEqual([]);
    expect(eraser.calls).toEqual([]);
  });

  it('writes with the pen when the button does nothing', () => {
    const { pen, eraser, stroke } = setup('off');
    stroke([0, 0, 0, 0, 0, 0]);
    expect(eraser.calls).toEqual([]);
    expect(pen.calls[0]).toBe('down');
  });

  it('leaves the mouse alone', () => {
    const { pen, stroke } = setup();
    stroke([0, 0, 0], { kind: 'mouse' });
    expect(pen.calls).toEqual(['down', 'move', 'move', 'up']);
  });

  it('gives the barrel button and the eraser end their tools', () => {
    const barrel = setup('off');
    barrel.stroke([0.5, 0.5], { button: 2, buttons: 3 });
    expect(barrel.pen.calls[0]).toBe('down');
    expect(barrel.eraser.calls).toEqual([]);

    const end = setup('off');
    end.stroke([0.5, 0.5], { button: 5, buttons: 32 });
    expect(end.eraser.calls[0]).toBe('down');

    const held = setup();
    held.stroke([0.5, 0.5], { button: 2, buttons: 3 });
    expect(held.eraser.calls[0]).toBe('down');
  });
});

describe('a palm resting to write', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { activeElement: null, getSelection: () => null });
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('performance', { now: () => 0 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function board() {
    const live = Object.assign(new EventTarget(), { setPointerCapture: () => {} });
    const view = {
      left: 0,
      top: 0,
      live,
      tool: null as Tool | null,
      cam: { x: 0, y: 0, zoom: 1 },
      fitted: true,
      settle: () => {},
      liveNow: () => {},
      requestLive: () => {},
      fling: () => {},
      setCamera(c: { x: number; y: number; zoom: number }) {
        view.cam = { ...c };
      }
    };
    const pen = recorder();
    new Input(
      view as unknown as CanvasView,
      { pick: () => pen.tool, eraser: recorder().tool, button: () => null, hand: recorder().tool },
      { fingerDraws: () => false }
    );
    const send = (
      type: string,
      id: number,
      kind: PointerKind,
      x: number,
      t: number,
      opts: { size?: number; buttons?: number } = {}
    ) => {
      const e = Object.assign(new Event(type), {
        pointerId: id,
        pointerType: kind,
        clientX: x,
        clientY: 10,
        pressure: 0.5,
        button: type === 'pointermove' ? -1 : 0,
        buttons: opts.buttons ?? (type === 'pointerup' || type === 'pointerleave' ? 0 : 1),
        width: opts.size ?? 20,
        height: opts.size ?? 20,
        shiftKey: false,
        preventDefault: () => {}
      });
      Object.defineProperty(e, 'timeStamp', { value: t });
      live.dispatchEvent(e);
    };
    return { view, pen, send };
  }

  it('pans with a finger when no pen is near', () => {
    const { view, send } = board();
    send('pointerdown', 2, 'touch', 100, 0);
    send('pointermove', 2, 'touch', 50, 10);
    expect(view.cam.x).toBe(50);
  });

  it('puts the page back when the pen lands while the palm still moves it', () => {
    const { view, pen, send } = board();
    send('pointerdown', 2, 'touch', 100, 0);
    send('pointermove', 2, 'touch', 80, 10);
    expect(view.cam.x).toBe(20);
    send('pointerdown', 1, 'pen', 200, 20);
    expect(view.cam.x).toBe(0);
    expect(pen.calls).toEqual(['down']);
    // the palm moving on moves nothing
    send('pointermove', 2, 'touch', 40, 30);
    expect(view.cam.x).toBe(0);
  });

  it('moves nothing for a touch while the pen hovers', () => {
    const { view, send } = board();
    send('pointermove', 1, 'pen', 200, 0, { buttons: 0 });
    send('pointerdown', 2, 'touch', 100, 100);
    send('pointerdown', 3, 'touch', 150, 110);
    send('pointermove', 2, 'touch', 50, 120);
    expect(view.cam).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it('pans again once the pen left', () => {
    const { view, send } = board();
    send('pointermove', 1, 'pen', 200, 0, { buttons: 0 });
    send('pointerleave', 1, 'pen', 200, 10);
    send('pointerdown', 2, 'touch', 100, 1000);
    send('pointermove', 2, 'touch', 50, 1010);
    expect(view.cam.x).toBe(50);
  });

  it('takes back what a touch moved once it grows to the size of a hand', () => {
    const { view, send } = board();
    send('pointerdown', 2, 'touch', 100, 0);
    send('pointermove', 2, 'touch', 80, 10);
    send('pointermove', 2, 'touch', 60, 20, { size: 120 });
    expect(view.cam.x).toBe(0);
  });

  it('moves nothing for a touch right after the pen lifted', () => {
    const { view, send } = board();
    send('pointerdown', 1, 'pen', 200, 0);
    send('pointerup', 1, 'pen', 210, 100);
    send('pointerleave', 1, 'pen', 210, 101);
    send('pointerdown', 2, 'touch', 100, 150);
    send('pointermove', 2, 'touch', 50, 160);
    expect(view.cam.x).toBe(0);
  });

  it('pans again a moment after the pen lifted', () => {
    const { view, send } = board();
    send('pointerdown', 1, 'pen', 200, 0);
    send('pointerup', 1, 'pen', 210, 100);
    send('pointerleave', 1, 'pen', 210, 101);
    send('pointerdown', 2, 'touch', 100, 400);
    send('pointermove', 2, 'touch', 50, 410);
    expect(view.cam.x).toBe(50);
  });
});
