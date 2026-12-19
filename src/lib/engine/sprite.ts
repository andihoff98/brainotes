import { drawImageItem, drawItem, HIGHLIGHTER_ALPHA, isMarker } from './render';
import type { Box, Item } from './types';

// the biggest picture of items that is moved around while dragging
const SPRITE_PIXELS = 16_000_000;

export interface Sprite {
  canvas: OffscreenCanvas;
  // device pixels of the sprite per page unit, and the page point at its corner
  scale: number;
  x: number;
  y: number;
}

// device pixels per page unit of the sprite, smaller for a big box
export function spriteScale(box: Box, pixelsPerUnit: number): number {
  const w = Math.max(box.maxX - box.minX, 1);
  const h = Math.max(box.maxY - box.minY, 1);
  let scale = pixelsPerUnit;
  if (w * h * scale * scale > SPRITE_PIXELS) scale = Math.sqrt(SPRITE_PIXELS / (w * h));
  return Math.min(scale, 8192 / Math.max(w, h));
}

// items drawn once into a picture, so a drag only moves that picture
export function makeSprite(items: Item[], box: Box, dark: boolean, scale: number): Sprite | null {
  if (typeof OffscreenCanvas === 'undefined') return null;
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  const canvas = new OffscreenCanvas(Math.max(1, Math.ceil(w * scale) + 2), Math.max(1, Math.ceil(h * scale) + 2));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const x = box.minX - 1 / scale;
  const y = box.minY - 1 / scale;
  ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
  for (const item of items) if (item.type === 'image') drawImageItem(ctx, item, dark);
  const marks = items.filter(isMarker);
  if (marks.length > 0) {
    const layer = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d');
    if (layer) {
      layer.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
      for (const item of marks) drawItem(layer, item, dark, scale);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = HIGHLIGHTER_ALPHA;
      ctx.drawImage(layer.canvas, 0, 0);
      ctx.restore();
    }
  }
  for (const item of items) {
    if (item.type !== 'image' && !isMarker(item)) drawItem(ctx, item, dark, scale);
  }
  return { canvas, scale, x, y };
}
