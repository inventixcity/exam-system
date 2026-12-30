/**
 * One drag of the drawer's resize handle, scoped to the pointer that started it.
 *
 * The window listeners are released on pointerup, pointercancel, lost pointer
 * capture and dispose (unmount), so a gesture that ends any of those ways
 * cannot keep resizing. A second pointer is ignored while a drag is active.
 * Framework-free so it can be tested without a DOM.
 */

type PointerLike = Event & { pointerId: number; clientX: number };

export type ResizeBounds = { minWidth: number; maxWidth: number };

export function clampWidth(value: number, { minWidth, maxWidth }: ResizeBounds): number {
  return Math.round(Math.min(maxWidth, Math.max(minWidth, value)));
}

/** Width after an arrow key on the handle, or null for any other key. The drawer grows leftwards. */
export function keyboardWidth(key: string, shiftKey: boolean, width: number, bounds: ResizeBounds): number | null {
  const step = shiftKey ? 64 : 16;
  if (key === "ArrowLeft") return clampWidth(width + step, bounds);
  if (key === "ArrowRight") return clampWidth(width - step, bounds);
  return null;
}

export type GestureStart = {
  pointerId: number;
  startX: number;
  startWidth: number;
  bounds: ResizeBounds;
  /** Receives `lostpointercapture`; usually the handle itself. */
  handle: EventTarget;
};

export class ResizeGestures {
  private stop: (() => void) | null = null;

  constructor(
    private readonly target: EventTarget,
    private readonly onWidth: (width: number) => void,
  ) {}

  get active(): boolean {
    return this.stop !== null;
  }

  /** Starts a drag; returns false when one is already in progress. */
  begin({ pointerId, startX, startWidth, bounds, handle }: GestureStart): boolean {
    if (this.stop !== null) return false;
    const mine = (event: Event) => (event as PointerLike).pointerId === pointerId;
    const move = (event: Event) => {
      if (!mine(event)) return;
      this.onWidth(clampWidth(startWidth + (startX - (event as PointerLike).clientX), bounds));
    };
    const end = (event: Event) => {
      if (mine(event)) this.end();
    };
    this.target.addEventListener("pointermove", move);
    this.target.addEventListener("pointerup", end);
    this.target.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", end);
    this.stop = () => {
      this.target.removeEventListener("pointermove", move);
      this.target.removeEventListener("pointerup", end);
      this.target.removeEventListener("pointercancel", end);
      handle.removeEventListener("lostpointercapture", end);
    };
    return true;
  }

  /** Ends the current drag, if any. Safe to call repeatedly. */
  end(): void {
    const stop = this.stop;
    this.stop = null;
    stop?.();
  }

  dispose(): void {
    this.end();
  }
}
