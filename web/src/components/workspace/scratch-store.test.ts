import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Scratch } from "@/lib/exam/types";
import { SCRATCH_AUTOSAVE_MS, SCRATCH_RETRY_MS, type ScratchContent, ScratchStore } from "./scratch-store";

const STORED: Scratch = { text: "Integrate by parts", sketch: "data:image/png;base64,AAAA", updatedAt: null };

type Call = { kind: "GET" } | { kind: "PUT"; body: ScratchContent };

/** A fake server: each GET takes the next queued outcome; every call is logged in order. */
function fakeIO(loads: Array<Scratch | Error>) {
  const calls: Call[] = [];
  const io = {
    load: vi.fn(async () => {
      calls.push({ kind: "GET" });
      const next = loads.shift();
      if (next === undefined) throw new Error("unexpected GET");
      if (next instanceof Error) throw next;
      return next;
    }),
    save: vi.fn(async (body: ScratchContent) => {
      calls.push({ kind: "PUT", body });
    }),
  };
  return { io, calls };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("retries a failed initial load while open and shows the stored content without reopening", async () => {
  const { io, calls } = fakeIO([new Error("offline"), STORED]);
  const store = new ScratchStore(io);
  store.start();
  store.open();

  await vi.advanceTimersByTimeAsync(0);
  expect(store.getState()).toMatchObject({ loaded: false, status: "load-error" });

  // Editing is refused before the stored content arrives, and autosave has nothing to send.
  store.edit({ text: "typed too early" });
  await vi.advanceTimersByTimeAsync(SCRATCH_RETRY_MS);

  expect(store.getState()).toMatchObject({
    loaded: true,
    status: "idle",
    text: STORED.text,
    sketch: STORED.sketch,
    dirty: false,
  });
  expect(calls.map((c) => c.kind)).toEqual(["GET", "GET"]);

  store.edit({ text: "Integrate by parts twice" });
  await vi.advanceTimersByTimeAsync(SCRATCH_AUTOSAVE_MS);
  expect(calls).toEqual([
    { kind: "GET" },
    { kind: "GET" },
    { kind: "PUT", body: { text: "Integrate by parts twice", sketch: STORED.sketch } },
  ]);
  expect(store.getState()).toMatchObject({ status: "saved", dirty: false });
  store.dispose();
});

it("never saves before the first successful load", async () => {
  const { io, calls } = fakeIO([new Error("offline"), new Error("offline"), STORED]);
  const store = new ScratchStore(io);
  store.start();
  store.open();

  await vi.advanceTimersByTimeAsync(SCRATCH_RETRY_MS * 2 + SCRATCH_AUTOSAVE_MS);
  await store.flush();

  expect(io.save).not.toHaveBeenCalled();
  expect(calls.map((c) => c.kind)).toEqual(["GET", "GET", "GET"]);
  expect(store.getState().loaded).toBe(true);
  store.dispose();
});

it("stops retrying when the drawer closes and resumes on reopen", async () => {
  const { io } = fakeIO([new Error("offline"), STORED]);
  const store = new ScratchStore(io);
  store.start();
  store.open();
  await vi.advanceTimersByTimeAsync(0);
  expect(io.load).toHaveBeenCalledTimes(1);

  store.close();
  await vi.advanceTimersByTimeAsync(SCRATCH_RETRY_MS * 5);
  expect(io.load).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(1); // only the autosave interval

  store.open();
  await vi.advanceTimersByTimeAsync(0);
  expect(io.load).toHaveBeenCalledTimes(2);
  expect(store.getState()).toMatchObject({ loaded: true, text: STORED.text });
  store.dispose();
});

it("runs one load at a time", async () => {
  let resolve: (value: Scratch) => void = () => {};
  const io = {
    load: vi.fn(() => new Promise<Scratch>((r) => (resolve = r))),
    save: vi.fn(async () => {}),
  };
  const store = new ScratchStore(io);
  store.open();
  store.close();
  store.open();
  await vi.advanceTimersByTimeAsync(SCRATCH_RETRY_MS * 3);
  expect(io.load).toHaveBeenCalledTimes(1);

  resolve(STORED);
  await vi.advanceTimersByTimeAsync(0);
  expect(store.getState()).toMatchObject({ loaded: true, text: STORED.text });
  store.dispose();
});

it("ignores responses and cancels retries once disposed for a new attempt or device", async () => {
  let reject: (error: Error) => void = () => {};
  const io = {
    load: vi.fn(() => new Promise<Scratch>((_, r) => (reject = r))),
    save: vi.fn(async () => {}),
  };
  const store = new ScratchStore(io);
  const listener = vi.fn();
  store.subscribe(listener);
  store.start();
  store.open();
  listener.mockClear();

  store.dispose();
  reject(new Error("offline"));
  await vi.advanceTimersByTimeAsync(SCRATCH_RETRY_MS * 3);

  expect(io.load).toHaveBeenCalledTimes(1);
  expect(listener).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps an edit made during a save pending for the next autosave", async () => {
  let finish: () => void = () => {};
  const bodies: ScratchContent[] = [];
  const io = {
    load: vi.fn(async () => STORED),
    save: vi.fn((body: ScratchContent) => {
      bodies.push(body);
      return new Promise<void>((r) => (finish = r));
    }),
  };
  const store = new ScratchStore(io);
  store.start();
  store.open();
  await vi.advanceTimersByTimeAsync(0);

  store.edit({ text: "first" });
  await vi.advanceTimersByTimeAsync(SCRATCH_AUTOSAVE_MS);
  store.edit({ text: "second" });
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(store.getState()).toMatchObject({ status: "idle", dirty: true });

  await vi.advanceTimersByTimeAsync(SCRATCH_AUTOSAVE_MS);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(bodies.map((b) => b.text)).toEqual(["first", "second"]);
  expect(store.getState()).toMatchObject({ status: "saved", dirty: false });
  store.dispose();
});
