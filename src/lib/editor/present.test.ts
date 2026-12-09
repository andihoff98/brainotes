import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFullscreen } from './present';

// a document that goes fullscreen only when allow says so, like a browser that
// wants a tap or a key first, and a window that hands its listeners to the test
function setup(allow: () => boolean) {
  const listeners = new Map<string, Set<(e: Event) => void>>();
  const root = {};
  const requestFullscreen = vi.fn(() => {
    if (!allow()) return Promise.reject(new TypeError('Permissions check failed'));
    doc.fullscreenElement = root;
    return Promise.resolve();
  });
  const doc: { fullscreenEnabled: boolean; fullscreenElement: object | null; documentElement: object } = {
    fullscreenEnabled: true,
    fullscreenElement: null,
    documentElement: Object.assign(root, { requestFullscreen })
  };
  const win = {
    addEventListener: (type: string, fn: (e: Event) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (e: Event) => void) => listeners.get(type)?.delete(fn)
  };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);

  const fire = (type: string, event: Event = new Event(type)) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
  };
  const count = () => [...listeners.values()].reduce((n, set) => n + set.size, 0);
  return { doc, requestFullscreen, fire, count };
}

// the promise of a request settles on a later tick
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

class FakeKey extends Event {
  constructor(public key: string) {
    super('keydown');
  }
}

describe('startFullscreen', () => {
  beforeEach(() => {
    vi.stubGlobal('KeyboardEvent', FakeKey);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('goes fullscreen at once when the browser allows it', async () => {
    const { doc, requestFullscreen, count } = setup(() => true);
    startFullscreen();
    await settle();
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    expect(doc.fullscreenElement).not.toBeNull();
    expect(count()).toBe(0);
  });

  it('waits for the first tap when the browser wants a gesture', async () => {
    let gesture = false;
    const { doc, requestFullscreen, fire, count } = setup(() => gesture);
    startFullscreen();
    await settle();
    expect(doc.fullscreenElement).toBeNull();
    expect(count()).toBe(2);

    gesture = true;
    fire('pointerup');
    await settle();
    expect(requestFullscreen).toHaveBeenCalledTimes(2);
    expect(doc.fullscreenElement).not.toBeNull();
    expect(count()).toBe(0);
  });

  it('goes fullscreen on a key too, but not on escape', async () => {
    let gesture = false;
    const { doc, requestFullscreen, fire } = setup(() => gesture);
    startFullscreen();
    await settle();

    gesture = true;
    fire('keydown', new FakeKey('Escape'));
    await settle();
    expect(requestFullscreen).toHaveBeenCalledTimes(1);

    fire('keydown', new FakeKey('a'));
    await settle();
    expect(doc.fullscreenElement).not.toBeNull();
  });

  it('keeps listening when a gesture is turned down', async () => {
    let gesture = false;
    const { doc, requestFullscreen, fire, count } = setup(() => gesture);
    startFullscreen();
    await settle();

    fire('pointerup');
    await settle();
    expect(doc.fullscreenElement).toBeNull();
    expect(count()).toBe(2);

    gesture = true;
    fire('pointerup');
    await settle();
    expect(requestFullscreen).toHaveBeenCalledTimes(3);
    expect(doc.fullscreenElement).not.toBeNull();
    expect(count()).toBe(0);
  });

  it('stops without asking when the app is already fullscreen', async () => {
    let gesture = false;
    const { doc, requestFullscreen, fire, count } = setup(() => gesture);
    startFullscreen();
    await settle();

    // the present button got there first
    doc.fullscreenElement = {};
    fire('pointerup');
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    expect(count()).toBe(0);
  });

  it('does nothing where fullscreen is not available', () => {
    const { doc, requestFullscreen } = setup(() => true);
    doc.fullscreenEnabled = false;
    startFullscreen();
    expect(requestFullscreen).not.toHaveBeenCalled();
  });

  it('stops listening once it is cleaned up', async () => {
    const { fire, requestFullscreen, count } = setup(() => false);
    const stop = startFullscreen();
    await settle();
    stop();
    expect(count()).toBe(0);
    fire('pointerup');
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
  });

  it('does not start listening when cleaned up before the first try is turned down', async () => {
    const { count } = setup(() => false);
    const stop = startFullscreen();
    stop();
    await settle();
    expect(count()).toBe(0);
  });
});
