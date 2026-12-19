import { afterEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

// the store reads localStorage the moment its module loads, as on a real page
vi.mock('$app/environment', () => ({ browser: true }));

const KEY = 'brainotes-preferences';

function stubStorage(saved: Record<string, string>) {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved[key] ?? null,
    setItem: (key: string, value: string) => {
      saved[key] = value;
    }
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('preferences store', () => {
  it('starts with what was saved before a reload', async () => {
    stubStorage({ [KEY]: JSON.stringify({ railScale: 1.75, optionsScale: 2, workspace: 'board' }) });
    const { preferences } = await import('./preferences');
    const prefs = get(preferences);
    expect(prefs.railScale).toBe(1.75);
    expect(prefs.optionsScale).toBe(2);
    expect(prefs.workspace).toBe('board');
  });

  it('saves a change for the next load', async () => {
    const saved: Record<string, string> = {};
    stubStorage(saved);
    const first = await import('./preferences');
    first.setPreference('railScale', 1.5);
    vi.resetModules();
    const second = await import('./preferences');
    expect(get(second.preferences).railScale).toBe(1.5);
  });

  it('keeps the page margin over a reload, within its range', async () => {
    const saved: Record<string, string> = {};
    stubStorage(saved);
    const first = await import('./preferences');
    first.setPreference('pageMargin', 320);
    expect(JSON.parse(saved[KEY]).pageMargin).toBe(320);
    vi.resetModules();
    const second = await import('./preferences');
    expect(get(second.preferences).pageMargin).toBe(320);

    saved[KEY] = JSON.stringify({ pageMargin: 9000 });
    vi.resetModules();
    const third = await import('./preferences');
    expect(get(third.preferences).pageMargin).toBe(400);
  });
});
