import { addToast } from '$lib/stores/app';
import { preferences, type PenPreset, type PenType } from '$lib/stores/preferences';
import { sameColor } from './colors';

type Pen = Omit<PenPreset, 'id'>;

export const PEN_TYPE_OPTIONS: { value: PenType; label: string }[] = [
  { value: 'ballpoint', label: 'Ballpoint' },
  { value: 'fountain', label: 'Fountain' },
  { value: 'marker', label: 'Marker' },
  { value: 'pencil', label: 'Pencil' },
  { value: 'highlighter', label: 'Highlighter' }
];

export interface SizeRange {
  min: number;
  max: number;
  step: number;
  // the decimals the size is shown with
  precision: number;
}

// a highlighter is much wider than a pen, so it moves in bigger steps
export const PEN_SIZES: SizeRange = { min: 0.5, max: 12, step: 0.25, precision: 2 };
export const HIGHLIGHTER_SIZES: SizeRange = { min: 6, max: 40, step: 2, precision: 0 };

// the next size up or down on the grid of steps, a size between two steps goes to
// the next step and not past it, and the size stays inside the range
export function stepSize(size: number, direction: 1 | -1, range: SizeRange): number {
  const { min, max, step } = range;
  const steps = direction > 0 ? Math.floor(size / step + 1e-6) + 1 : Math.ceil(size / step - 1e-6) - 1;
  return Math.max(min, Math.min(max, Number((steps * step).toFixed(6))));
}

export function samePen(a: Pen, b: Pen): boolean {
  return a.type === b.type && sameColor(a.color, b.color) && a.size === b.size;
}

export function newPenId(): string {
  return `pen-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`;
}

export function addFavourite(pen: Pen) {
  let added = false;
  preferences.update((p) => {
    if (p.pens.some((x) => samePen(x, pen))) return p;
    added = true;
    return { ...p, pens: [...p.pens, { id: newPenId(), ...pen }] };
  });
  addToast(added ? 'Added to your favourite pens' : 'That pen is already a favourite', added ? 'success' : 'info');
}

// the default pen has to be a favourite, so it becomes one on the way
export function makeDefaultPen(pen: Pen) {
  preferences.update((p) => {
    const match = p.pens.find((x) => samePen(x, pen));
    if (match) return { ...p, defaultPen: match.id };
    const fresh = { id: newPenId(), ...pen };
    return { ...p, pens: [...p.pens, fresh], defaultPen: fresh.id };
  });
  addToast('This pen is ready every time the app opens', 'success');
}
