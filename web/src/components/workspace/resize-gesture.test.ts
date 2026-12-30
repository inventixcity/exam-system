import { describe, expect, it } from "vitest";
import { ResizeGestures, clampWidth, keyboardWidth } from "./resize-gesture";

const bounds = { minWidth: 320, maxWidth: 960 };

function pointer(type: string, pointerId: number, clientX = 0): Event {
  return Object.assign(new Event(type), { pointerId, clientX });
}

function setup() {
  const win = new EventTarget();
  const handle = new EventTarget();
  const widths: number[] = [];
  const gestures = new ResizeGestures(win, (w) => widths.push(w));
  const start = (pointerId = 1) => gestures.begin({ pointerId, startX: 1000, startWidth: 448, bounds, handle });
  const move = (clientX: number, pointerId = 1) => win.dispatchEvent(pointer("pointermove", pointerId, clientX));
  return { win, handle, widths, gestures, start, move };
}

describe("ResizeGestures", () => {
  it("resizes while dragging and stops after pointerup", () => {
    const { win, widths, gestures, start, move } = setup();
    expect(start()).toBe(true);
    move(900); // 100px left: wider
    move(1100); // 100px right of the start: narrower
    expect(widths).toEqual([548, 348]);
    win.dispatchEvent(pointer("pointerup", 1));
    expect(gestures.active).toBe(false);
    move(500);
    expect(widths).toHaveLength(2);
  });

  it("clamps drag widths at both bounds", () => {
    const { widths, start, move } = setup();
    start();
    move(-5000);
    move(5000);
    expect(widths).toEqual([960, 320]);
  });

  it("ignores a second pointer while a drag is active", () => {
    const { win, widths, gestures, start, move } = setup();
    start(1);
    expect(start(2)).toBe(false);
    move(900, 2);
    win.dispatchEvent(pointer("pointerup", 2));
    win.dispatchEvent(pointer("pointercancel", 2));
    expect(widths).toEqual([]);
    expect(gestures.active).toBe(true);
    move(900, 1);
    expect(widths).toEqual([548]);
  });

  it("releases listeners on pointercancel", () => {
    const { win, widths, gestures, start, move } = setup();
    start();
    win.dispatchEvent(pointer("pointercancel", 1));
    expect(gestures.active).toBe(false);
    move(900);
    win.dispatchEvent(pointer("pointerup", 1));
    expect(widths).toEqual([]);
  });

  it("releases listeners when pointer capture is lost", () => {
    const { handle, widths, gestures, start, move } = setup();
    start();
    handle.dispatchEvent(pointer("lostpointercapture", 1));
    expect(gestures.active).toBe(false);
    move(900);
    expect(widths).toEqual([]);
  });

  it("releases listeners when disposed mid-drag, as on unmount", () => {
    const { widths, gestures, start, move } = setup();
    start();
    move(900);
    gestures.dispose();
    move(800);
    move(700);
    expect(widths).toEqual([548]);
    gestures.dispose(); // idempotent
  });

  it("can start a fresh drag after one ends", () => {
    const { win, widths, start, move } = setup();
    start(1);
    win.dispatchEvent(pointer("pointerup", 1));
    expect(start(7)).toBe(true);
    move(900, 7);
    expect(widths).toEqual([548]);
  });
});

describe("keyboardWidth", () => {
  it("steps by 16, or 64 with shift, and clamps at both bounds", () => {
    expect(keyboardWidth("ArrowLeft", false, 448, bounds)).toBe(464);
    expect(keyboardWidth("ArrowRight", false, 448, bounds)).toBe(432);
    expect(keyboardWidth("ArrowLeft", true, 448, bounds)).toBe(512);
    expect(keyboardWidth("ArrowLeft", true, 940, bounds)).toBe(960);
    expect(keyboardWidth("ArrowRight", true, 330, bounds)).toBe(320);
    expect(keyboardWidth("ArrowRight", false, 320, bounds)).toBe(320);
    expect(keyboardWidth("Enter", false, 448, bounds)).toBeNull();
  });

  it("rounds clamped values", () => {
    expect(clampWidth(500.6, bounds)).toBe(501);
  });
});
