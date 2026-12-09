import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import { panels, setWorkspace, toggleLeftPanel, workspace } from './app';

describe('panels', () => {
  it('start with the pages panel closed in the notes workspace', () => {
    expect(get(workspace)).toBe('notes');
    expect(get(panels).leftOpen).toBe(false);
    expect(get(panels).rightOpen).toBe(false);
  });

  it('close the pages panel again when the notes workspace is picked', () => {
    toggleLeftPanel();
    expect(get(panels).leftOpen).toBe(true);
    setWorkspace('board');
    setWorkspace('notes');
    expect(get(panels).leftOpen).toBe(false);
  });
});
