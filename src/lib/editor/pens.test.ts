import { describe, expect, it } from 'vitest';
import { HIGHLIGHTER_SIZES, PEN_SIZES, stepSize } from './pens';

describe('stepSize', () => {
  it('moves a pen up and down in quarter steps', () => {
    expect(stepSize(2, 1, PEN_SIZES)).toBe(2.25);
    expect(stepSize(2.25, 1, PEN_SIZES)).toBe(2.5);
    expect(stepSize(2, -1, PEN_SIZES)).toBe(1.75);
    expect(stepSize(1.75, -1, PEN_SIZES)).toBe(1.5);
  });

  it('goes back to where it started after a step up and down', () => {
    let size = 3;
    for (let i = 0; i < 7; i++) size = stepSize(size, 1, PEN_SIZES);
    expect(size).toBe(4.75);
    for (let i = 0; i < 7; i++) size = stepSize(size, -1, PEN_SIZES);
    expect(size).toBe(3);
  });

  it('takes a size between two steps to the next step and not past it', () => {
    expect(stepSize(2.1, 1, PEN_SIZES)).toBe(2.25);
    expect(stepSize(2.1, -1, PEN_SIZES)).toBe(2);
    expect(stepSize(7, 1, HIGHLIGHTER_SIZES)).toBe(8);
    expect(stepSize(7, -1, HIGHLIGHTER_SIZES)).toBe(6);
  });

  it('stays inside the range', () => {
    expect(stepSize(PEN_SIZES.min, -1, PEN_SIZES)).toBe(PEN_SIZES.min);
    expect(stepSize(PEN_SIZES.max, 1, PEN_SIZES)).toBe(PEN_SIZES.max);
    expect(stepSize(0.1, 1, PEN_SIZES)).toBe(PEN_SIZES.min);
    expect(stepSize(50, -1, HIGHLIGHTER_SIZES)).toBe(HIGHLIGHTER_SIZES.max);
  });

  it('moves a highlighter in steps of 2', () => {
    expect(stepSize(18, 1, HIGHLIGHTER_SIZES)).toBe(20);
    expect(stepSize(18, -1, HIGHLIGHTER_SIZES)).toBe(16);
  });
});
