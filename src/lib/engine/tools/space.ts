import { emptyBox, growBox, itemBox } from '../bounds';
import { isDark } from '../render';
import { makeSprite, spriteScale, type Sprite } from '../sprite';
import { moveBy, transformItem } from '../transform';
import type { Box, Item } from '../types';
import type { CanvasView } from '../view';
import { ACCENT } from './select';
import type { Sample, Tool } from './tool';

// css pixels the pointer moves before the content starts to follow
const CLICK = 3;

// everything on a page below the line where it was touched follows the pointer up
// or down, to make room for more writing or to close a gap
export class SpaceTool implements Tool {
  private index = -1;
  // the line in page units, and the content under it
  private line = 0;
  private items: Item[] = [];
  private box: Box | null = null;
  private sprite: Sprite | null = null;
  private sy = 0;
  private cy = 0;
  private started = false;
  private on = false;
  // where the pointer hovers, the line it would cut there
  private hoverIndex = -1;
  private hoverLine = 0;

  constructor(private view: CanvasView) {}

  down(s: Sample) {
    this.reset();
    const view = this.view;
    const index = view.pageAtScreen(s.x, s.y);
    if (index < 0) return;
    const page = view.doc.pageAt(index);
    if (!page.ready) return;
    this.on = true;
    this.index = index;
    this.line = this.toPageY(index, s.y);
    this.sy = this.cy = s.y;
    this.hoverIndex = -1;
    const box = emptyBox();
    for (const item of page.items) {
      const b = itemBox(item);
      if (b.minY < this.line) continue;
      this.items.push(item);
      growBox(box, b);
    }
    this.box = this.items.length > 0 ? box : null;
    view.requestLive();
  }

  move(s: Sample) {
    if (!this.on) return;
    this.cy = s.y;
    if (!this.started && Math.abs(s.y - this.sy) >= CLICK) {
      this.started = true;
      if (this.box) {
        const dark = isDark(this.view.doc.pageAt(this.index).meta.paper);
        const scale = spriteScale(this.box, this.view.cam.zoom * this.view.dpr);
        this.sprite = makeSprite(this.items, this.box, dark, scale);
        this.view.hide(this.index, this.items);
      }
    }
    this.view.requestLive();
  }

  up() {
    if (!this.on) return;
    const dy = this.shift();
    const page = this.view.doc.pageAt(this.index);
    const moved = this.started && this.items.length > 0 && dy !== 0;
    if (this.started) this.view.unhide(!moved);
    if (moved) {
      const wanted = new Set(this.items);
      const removed = page.items.map((item, index) => ({ item, index })).filter((p) => wanted.has(p.item));
      const c = moveBy(0, dy);
      const added = removed.map((p) => ({ item: transformItem(p.item, c), index: p.index }));
      this.view.history.run({ type: 'items', pageId: page.meta.id, removed, added });
    }
    this.reset();
    this.view.requestLive();
  }

  cancel() {
    if (this.started) this.view.unhide(true);
    this.reset();
    this.view.requestLive();
  }

  hover(s: Sample | null) {
    if (this.on) return;
    this.hoverIndex = s ? this.view.pageAtScreen(s.x, s.y) : -1;
    if (s && this.hoverIndex >= 0) this.hoverLine = this.toPageY(this.hoverIndex, s.y);
    this.view.requestLive();
  }

  private reset() {
    this.on = false;
    this.started = false;
    this.index = -1;
    this.items = [];
    this.box = null;
    this.sprite = null;
  }

  private toPageY(index: number, y: number): number {
    const cam = this.view.cam;
    return cam.y + y / cam.zoom - this.view.pageY(index);
  }

  // page units the content moves, it can go up as far as the top of the page
  private shift(): number {
    if (!this.started) return 0;
    let dy = (this.cy - this.sy) / this.view.cam.zoom;
    if (this.box && !this.view.isBoard) dy = Math.max(dy, -this.box.minY);
    return dy;
  }

  drawLive(ctx: CanvasRenderingContext2D): Box | null {
    const view = this.view;
    const dpr = view.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const index = this.on ? this.index : this.hoverIndex;
    if (index < 0 || index >= view.doc.pageCount) return null;
    const covered = emptyBox();
    // the width of the page, a board has none and takes the view's
    let left = 0;
    let right = view.width * dpr;
    let clip: Box | null = null;
    if (!view.isBoard) {
      const r = view.rects[index];
      clip = view.toDevice(index, { minX: 0, minY: 0, maxX: r.w, maxY: r.h });
      left = clip.minX;
      right = clip.maxX;
    }

    const dy = this.shift();
    const sprite = this.sprite;
    if (this.on && sprite) {
      const at = view.toDevice(index, { minX: sprite.x, minY: sprite.y + dy, maxX: 0, maxY: 0 });
      const k = (view.cam.zoom * dpr) / sprite.scale;
      const w = sprite.canvas.width * k;
      const h = sprite.canvas.height * k;
      ctx.save();
      if (clip) {
        ctx.beginPath();
        ctx.rect(clip.minX, clip.minY, clip.maxX - clip.minX, clip.maxY - clip.minY);
        ctx.clip();
      }
      ctx.drawImage(sprite.canvas, at.minX, at.minY, w, h);
      ctx.restore();
      growBox(covered, { minX: at.minX, minY: at.minY, maxX: at.minX + w, maxY: at.minY + h });
    }

    const line = this.on ? this.line : this.hoverLine;
    const lines = this.on && dy !== 0 ? [line, line + dy] : [line];
    ctx.lineWidth = Math.max(1, Math.round(dpr * 1.25));
    ctx.strokeStyle = ACCENT;
    ctx.setLineDash([6 * dpr, 4 * dpr]);
    for (const y of lines) {
      const py = Math.round(view.toDevice(index, { minX: 0, minY: y, maxX: 0, maxY: y }).minY) + 0.5;
      ctx.beginPath();
      ctx.moveTo(left, py);
      ctx.lineTo(right, py);
      ctx.stroke();
      growBox(covered, { minX: left - dpr, minY: py - dpr * 3, maxX: right + dpr, maxY: py + dpr * 3 });
    }
    ctx.setLineDash([]);

    // the room made or taken away, tinted between the two lines
    if (lines.length === 2) {
      const a = view.toDevice(index, { minX: 0, minY: Math.min(line, line + dy), maxX: 0, maxY: Math.max(line, line + dy) });
      ctx.fillStyle = dy > 0 ? 'rgba(209, 154, 102, 0.1)' : 'rgba(209, 154, 102, 0.2)';
      ctx.fillRect(left, a.minY, right - left, a.maxY - a.minY);
    }
    return covered.minX <= covered.maxX ? covered : null;
  }
}
