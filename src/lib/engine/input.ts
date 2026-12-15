import { clampZoom, type Camera } from './camera';
import { askTrail, dropTrail, trailFrom } from './ink';
import { penStats, statsDown, statsEvent, statsSample } from './stats';
import type { PointerKind, Sample, Tool } from './tools/tool';
import type { CanvasView } from './view';

let drawing = false;
let liftedAt = 0;

// ms of finger movement that count for the speed of a fling
const TRACK = 100;
// px per ms, a slower lift just stops
const MIN_FLING = 0.3;
// a pen stroke without pressure is the side button once it went this many samples or css px
const HOLD_SAMPLES = 4;
const HOLD_PX = 4;
// css px across, a touch this big is the side of a hand and not a finger
const PALM_PX = 64;
// ms after the pen lifted, a hand that lands now is still the writing hand
const AFTER_PEN = 100;
// ms a hovering pen counts as near without a new sample, in case its leave never comes
const HOVER_KEEP = 150;

// heavy work (pdf pages, far tiles, thumbnails, saving) waits while this is true
export function penIsDown(): boolean {
  return drawing;
}

// down, or lifted only a moment ago, like between two words
export function penBusy(pause: number): boolean {
  return drawing || performance.now() - liftedAt < pause;
}

export interface InputTools {
  pick: () => Tool | null;
  // the eraser end of the pen
  eraser: Tool;
  // the tool of the pen's side button, null when the button does nothing
  button: () => Tool | null;
  hand: Tool;
}

export interface InputHooks {
  kind?: (kind: PointerKind) => void;
  fingerDraws: () => boolean;
  // the system draws the newest bit of a pen line, see ink.ts
  inkTrail?: () => boolean;
  // a stroke starts with this tool
  started?: (tool: Tool) => void;
}

// a pen stroke that came down without pressure. the side button of some pens, like the
// s pen, sends buttons 1 like a normal write and only the pressure, which stays 0, tells
// it apart. the samples wait here until it is clear which tool gets them
interface Pending {
  id: number;
  kind: PointerKind;
  down: PointerEvent;
  samples: Sample[];
  raw: boolean;
  // it began with a move that had a button pressed, no pointerdown came, see onmove
  noDown: boolean;
}

interface Gesture {
  cam: Camera;
  // world point between the fingers, it stays under them
  wx: number;
  wy: number;
  dist: number;
}

// browsers that do not know the size of a contact give 0 or 1
function isPalm(e: PointerEvent): boolean {
  return Math.max(e.width || 0, e.height || 0) >= PALM_PX;
}

function kindOf(e: PointerEvent): PointerKind {
  return e.pointerType === 'pen' || e.pointerType === 'touch' ? e.pointerType : 'mouse';
}

export class Input {
  private active: { id: number; tool: Tool; kind: PointerKind; noDown: boolean } | null = null;
  private pending: Pending | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  private gesture: Gesture | null = null;
  // the touches down now are a hand resting to write, they move nothing until all of them lift
  private palm = false;
  // the camera when the first of the touches came, a palm puts it back
  private before: Camera | null = null;
  // the pen is over the glass, the hand that holds it is close too
  private penHover = false;
  private penAt = -Infinity;
  // recent finger positions, for the fling speed
  private track: { x: number; y: number; t: number }[] = [];
  private raw: boolean;
  // some pointers never send raw updates, then pointermove has the samples
  private rawSeen = false;
  // the system ink trail runs ahead of the line, the guessed tail is left out then
  private trailing = false;

  constructor(
    private view: CanvasView,
    private tools: InputTools,
    private hooks: InputHooks
  ) {
    const el = view.live;
    // pointerrawupdate comes as soon as the pen moves, not once per frame
    this.raw = 'onpointerrawupdate' in window;
    penStats.rawThere = this.raw;
    el.addEventListener('pointerdown', this.ondown);
    if (this.raw) el.addEventListener('pointerrawupdate', this.onraw as EventListener);
    el.addEventListener('pointermove', this.onmove);
    el.addEventListener('pointerup', this.onup);
    el.addEventListener('pointercancel', this.oncancel);
    // alt tab mid drag loses the capture without an up, else the next press waits forever
    el.addEventListener('lostpointercapture', this.oncancel);
    el.addEventListener('pointerleave', this.onleave);
    el.addEventListener('wheel', this.onwheel, { passive: false });
    // the presenter comes some time after it is asked for, so before the first stroke
    if (hooks.inkTrail?.()) askTrail(el);
  }

  destroy() {
    const el = this.view.live;
    el.removeEventListener('pointerdown', this.ondown);
    if (this.raw) el.removeEventListener('pointerrawupdate', this.onraw as EventListener);
    el.removeEventListener('pointermove', this.onmove);
    el.removeEventListener('pointerup', this.onup);
    el.removeEventListener('pointercancel', this.oncancel);
    el.removeEventListener('lostpointercapture', this.oncancel);
    el.removeEventListener('pointerleave', this.onleave);
    el.removeEventListener('wheel', this.onwheel);
    dropTrail(el);
    this.active?.tool.cancel();
    this.active = null;
    this.pending = null;
    drawing = false;
  }

  toolChanged() {
    if (this.active || this.pending) return;
    if (this.view.tool) {
      this.view.tool.hover?.(null);
      this.view.tool = null;
      this.view.requestLive();
    }
  }

  private sample(e: PointerEvent): Sample {
    return {
      x: e.clientX - this.view.left,
      y: e.clientY - this.view.top,
      pressure: e.pressure,
      time: e.timeStamp,
      shift: e.shiftKey
    };
  }

  private capture(id: number) {
    try {
      this.view.live.setPointerCapture(id);
    } catch {
      // the pointer is already gone
    }
  }

  private ondown = (e: PointerEvent) => {
    if (penStats.on) statsEvent(e);
    const kind = kindOf(e);
    this.hooks.kind?.(kind);
    this.view.settle();
    const focused = document.activeElement;
    if (focused instanceof HTMLElement) focused.blur();
    // text selected on the side lets go, a copy now takes the selected ink
    document.getSelection()?.removeAllRanges();

    if (kind === 'pen') this.penAt = e.timeStamp;

    if (kind === 'touch') {
      if (this.touches.size === 0) {
        this.palm = false;
        this.before = { ...this.view.cam };
      }
      this.touches.set(e.pointerId, { x: e.clientX - this.view.left, y: e.clientY - this.view.top });
      // a palm resting while the pen writes, hovers or just lifted
      if (!this.palm && (this.penNear(e.timeStamp) || isPalm(e))) this.toPalm();
      if (this.palm || (this.active && this.active.kind !== 'touch')) return;
      if (!this.hooks.fingerDraws() || this.touches.size > 1) {
        // a second finger turns a finger stroke into a pinch
        if (this.active) {
          this.active.tool.cancel();
          this.active = null;
          drawing = false;
        }
        this.capture(e.pointerId);
        this.startGesture();
        return;
      }
    }
    // the pen wins over a palm or a finger that rests on the page, and what the palm
    // moved before the pen came is taken back
    if (kind !== 'touch' && this.touches.size > 0 && !this.palm) this.toPalm();
    if (this.active || this.pending || this.gesture) return;

    let tool: Tool | null;
    if (e.button === 1) tool = this.tools.hand;
    else if (kind === 'mouse' && e.button !== 0) return;
    else if (kind === 'pen' && (e.button === 5 || e.buttons & 32)) tool = this.tools.eraser;
    else if (kind === 'pen' && (e.button === 2 || e.buttons & 2)) tool = this.tools.button() ?? this.tools.pick();
    else if (kind === 'pen' && e.pressure === 0 && this.tools.button()) {
      this.hold(e, kind);
      return;
    } else tool = this.tools.pick();
    if (!tool) return;
    this.start(e, tool, kind, this.sample(e));
  };

  private start(e: PointerEvent, tool: Tool, kind: PointerKind, first: Sample, noDown = false) {
    e.preventDefault();
    this.capture(e.pointerId);
    if (this.view.tool && this.view.tool !== tool) this.view.tool.hover?.(null);
    this.active = { id: e.pointerId, tool, kind, noDown };
    this.rawSeen = false;
    this.trailing = false;
    drawing = tool !== this.tools.hand;
    this.view.tool = tool;
    this.hooks.started?.(tool);
    if (kind === 'pen' && this.hooks.inkTrail?.()) askTrail(this.view.live);
    if (penStats.on) statsDown(e.pointerType, e.timeStamp, first.pressure);
    tool.down(first, kind);
    this.drawn(e, tool);
  }

  // nothing reaches a tool before the stroke is told apart, so no ink is drawn and taken back
  private hold(e: PointerEvent, kind: PointerKind, noDown = false) {
    e.preventDefault();
    this.capture(e.pointerId);
    this.pending = { id: e.pointerId, kind, down: e, samples: [this.sample(e)], raw: false, noDown };
    drawing = true;
  }

  // undefined while it is not clear yet
  private verdict(p: Pending): Tool | null | undefined {
    const list = p.samples;
    if (list.some((s) => s.pressure > 0)) return this.tools.pick();
    const first = list[0];
    const last = list[list.length - 1];
    if (list.length >= HOLD_SAMPLES || Math.hypot(last.x - first.x, last.y - first.y) >= HOLD_PX) {
      return this.tools.button();
    }
    return undefined;
  }

  private decide(e: PointerEvent) {
    const p = this.pending;
    if (!p) return;
    const list = e.getCoalescedEvents?.();
    for (const c of list && list.length > 0 ? list : [e]) {
      if (c.buttons !== 0) p.samples.push(this.sample(c));
    }
    const tool = this.verdict(p);
    if (tool !== undefined) this.resolve(p, tool, e);
  }

  // the held samples go to the tool as if it had them from the start
  private resolve(p: Pending, tool: Tool | null, e: PointerEvent) {
    this.pending = null;
    if (!tool) {
      drawing = false;
      return;
    }
    this.start(p.down, tool, p.kind, p.samples[0], p.noDown);
    this.rawSeen = p.raw;
    for (const s of p.samples.slice(1)) {
      tool.move(s);
      if (penStats.on) statsSample(s.time, s.pressure);
    }
    if (e !== p.down) this.drawn(e, tool);
  }

  // the last sample given to the tool, the line is drawn up to it. a pen that left
  // the glass can still send a few hover samples (no buttons) before its up, those are
  // not drawn, null when the event had nothing else
  private feed(e: PointerEvent, tool: Tool): PointerEvent | null {
    const list = e.getCoalescedEvents?.();
    let last: PointerEvent | null = null;
    for (const c of list && list.length > 0 ? list : [e]) {
      if (c.buttons === 0) continue;
      tool.move(this.sample(c));
      last = c;
      if (penStats.on) statsSample(c.timeStamp, c.pressure);
    }
    if (penStats.on && last) penStats.events++;
    return last;
  }

  // once per input event: the live line is drawn at once and the system trail goes on from its end
  private drawn(e: PointerEvent, tool: Tool) {
    if (tool.instant) this.view.liveNow();
    if (e.pointerType !== 'pen' || !tool.trail || !this.hooks.inkTrail?.()) return;
    const style = tool.trail();
    if (style) this.trailing = trailFrom(e, style.color, style.diameter);
  }

  // a stroke that began without a pointerdown ends once the button is let go
  private released(e: PointerEvent): boolean {
    const stroke = this.pending ?? this.active;
    if (!stroke?.noDown || e.pointerId !== stroke.id || e.buttons !== 0) return false;
    this.finish(e, false);
    return true;
  }

  private onraw = (e: PointerEvent) => {
    if (this.released(e)) return;
    const p = this.pending;
    if (p && e.pointerId === p.id) {
      p.raw = true;
      penStats.rawUsed = true;
      this.decide(e);
      return;
    }
    const active = this.active;
    if (active && e.pointerId === active.id) {
      this.rawSeen = true;
      penStats.rawUsed = true;
      const last = this.feed(e, active.tool);
      if (last) this.drawn(last, active.tool);
    }
  };

  private onmove = (e: PointerEvent) => {
    if (penStats.on) statsEvent(e);
    if (e.pointerType === 'pen') {
      this.penAt = e.timeStamp;
      if (e.buttons === 0) this.penHover = true;
    }
    if (this.released(e)) return;
    if (this.touches.has(e.pointerId)) {
      this.touches.set(e.pointerId, { x: e.clientX - this.view.left, y: e.clientY - this.view.top });
      // a hand lands with its edge first and grows
      if (!this.palm && isPalm(e)) this.toPalm();
      if (this.gesture) this.moveGesture();
    }
    const p = this.pending;
    if (p) {
      if (e.pointerId === p.id && !p.raw) this.decide(e);
      return;
    }
    const active = this.active;
    if (active) {
      if (e.pointerId !== active.id) return;
      const last = this.rawSeen ? e : this.feed(e, active.tool);
      if (!last || last.buttons === 0) return;
      if (active.tool.predict && !this.trailing) {
        const predicted = e.getPredictedEvents?.() ?? [];
        if (predicted.length > 0) active.tool.predict(predicted.map((p) => this.sample(p)));
        if (penStats.on) {
          penStats.moves++;
          penStats.predicted += predicted.length;
        }
      }
      if (this.rawSeen) {
        if (active.tool.instant) this.view.liveNow();
      } else {
        this.drawn(last, active.tool);
      }
      return;
    }
    if (this.gesture || e.pointerType === 'touch') return;
    // some pens, like the s pen on android, send the stroke made with the side button held
    // as moves with buttons and no pressure, without a pointerdown before them
    if (e.pointerType === 'pen' && e.buttons !== 0 && e.pressure === 0 && this.tools.button()) {
      this.view.tool?.hover?.(null);
      this.hold(e, 'pen', true);
      return;
    }
    // the eraser shows its circle before it touches anything
    const tool = this.tools.pick();
    if (tool?.hover) {
      if (this.view.tool !== tool) this.view.tool?.hover?.(null);
      this.view.tool = tool;
      tool.hover(this.sample(e));
    }
  };

  private finish(e: PointerEvent, cancel: boolean) {
    if (e.pointerType === 'pen') this.penAt = e.timeStamp;
    // the system cancels a touch it took for a palm
    if (cancel && e.pointerType === 'touch' && this.touches.has(e.pointerId) && !this.palm) this.toPalm();
    if (this.touches.delete(e.pointerId) && this.gesture) {
      if (this.touches.size > 0) {
        this.startGesture();
      } else {
        this.gesture = null;
        if (!cancel) this.flingOut();
      }
    }
    const p = this.pending;
    if (p && e.pointerId === p.id) {
      // a tap with the side button, or a stroke cut off before anything was drawn
      if (cancel) {
        this.pending = null;
        drawing = false;
        return;
      }
      this.resolve(p, this.tools.button(), p.down);
    }
    const active = this.active;
    if (!active || e.pointerId !== active.id) return;
    this.active = null;
    if (drawing) liftedAt = performance.now();
    drawing = false;
    // a cancelled pen stroke still keeps its ink, only gestures are dropped
    if (cancel && active.tool === this.tools.hand) active.tool.cancel();
    else active.tool.up(cancel ? undefined : this.sample(e));
  }

  private onup = (e: PointerEvent) => {
    if (penStats.on) statsEvent(e);
    this.finish(e, false);
  };

  private oncancel = (e: PointerEvent) => {
    if (penStats.on) statsEvent(e);
    this.finish(e, true);
  };

  private onleave = (e: PointerEvent) => {
    if (penStats.on) statsEvent(e);
    if (e.pointerType === 'pen') this.penHover = false;
    // a stroke without a pointerdown gets no pointerup either
    const stroke = this.pending ?? this.active;
    if (stroke?.noDown && e.pointerId === stroke.id) {
      this.finish(e, false);
      return;
    }
    if (this.active || e.pointerType === 'touch') return;
    this.view.tool?.hover?.(null);
  };

  private onwheel = (e: WheelEvent) => {
    e.preventDefault();
    let dx = e.deltaX;
    let dy = e.deltaY;
    if (e.deltaMode === 1) {
      dx *= 16;
      dy *= 16;
    } else if (e.deltaMode === 2) {
      dx *= this.view.width;
      dy *= this.view.height;
    }
    if (e.ctrlKey || e.metaKey) {
      // a touchpad pinch sends small steps, a mouse wheel big ones
      const factor = Math.exp(-dy * (Math.abs(dy) < 50 ? 0.01 : 0.002));
      this.view.zoomAt(e.clientX - this.view.left, e.clientY - this.view.top, this.view.cam.zoom * factor);
      return;
    }
    // a mouse wheel steps by about 100 and glides, a touchpad follows the fingers
    const stepped =
      e.deltaMode !== 0 ||
      ((dx === 0 || dy === 0) && Math.abs(dx + dy) >= 50 && Number.isInteger(dx) && Number.isInteger(dy));
    if (e.shiftKey && dx === 0) {
      dx = dy;
      dy = 0;
    }
    if (stepped) this.view.glide(-dx, -dy);
    else this.view.panBy(-dx, -dy);
  };

  private penNear(now: number): boolean {
    if (this.pending || this.active?.kind === 'pen') return true;
    const since = now - this.penAt;
    return since < AFTER_PEN || (this.penHover && since < HOVER_KEEP);
  }

  // the touches turn out to be a hand: a pinch or a finger stroke they began is dropped
  // and the page goes back to where it was before they came
  private toPalm() {
    this.palm = true;
    if (this.active?.kind === 'touch') {
      this.active.tool.cancel();
      this.active = null;
      drawing = false;
    }
    if (this.gesture) {
      this.gesture = null;
      this.track = [];
      if (this.before) this.view.setCamera(this.before);
    }
  }

  private centre(): { x: number; y: number; dist: number } {
    const pts = [...this.touches.values()].slice(0, 2);
    if (pts.length === 1) return { x: pts[0].x, y: pts[0].y, dist: 0 };
    return {
      x: (pts[0].x + pts[1].x) / 2,
      y: (pts[0].y + pts[1].y) / 2,
      dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
    };
  }

  // every time a finger comes or goes the gesture starts over from here
  private startGesture() {
    this.track = [];
    const c = this.centre();
    const cam = this.view.cam;
    this.gesture = { cam: { ...cam }, wx: cam.x + c.x / cam.zoom, wy: cam.y + c.y / cam.zoom, dist: c.dist };
  }

  private moveGesture() {
    const g = this.gesture;
    if (!g) return;
    const c = this.centre();
    let zoom = g.cam.zoom;
    if (g.dist > 0 && c.dist > 0) {
      zoom = clampZoom((g.cam.zoom * c.dist) / g.dist);
      this.view.fitted = false;
    }
    this.view.setCamera({ x: g.wx - c.x / zoom, y: g.wy - c.y / zoom, zoom });
    const now = performance.now();
    this.track.push({ x: c.x, y: c.y, t: now });
    while (this.track.length > 2 && now - this.track[0].t > TRACK) this.track.shift();
  }

  private flingOut() {
    const track = this.track;
    this.track = [];
    if (track.length < 2) return;
    const first = track[0];
    const last = track[track.length - 1];
    const dt = last.t - first.t;
    // fingers that stood still before they lifted do not throw the page
    if (dt < 10 || performance.now() - last.t > 60) return;
    const vx = (last.x - first.x) / dt;
    const vy = (last.y - first.y) / dt;
    if (Math.hypot(vx, vy) >= MIN_FLING) this.view.fling(vx, vy);
  }
}
