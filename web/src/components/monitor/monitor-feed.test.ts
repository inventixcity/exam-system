import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExamMonitor } from "@/lib/exam/types";
import { type FeedEnv, type FeedState, INITIAL_FEED_STATE, POLL_MS, type StreamLike, startMonitorFeed } from "./monitor-feed";
import { feedStateFor } from "./use-live-monitor";

vi.mock("@/lib/api/client", () => ({ api: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

function snapshot(serverNow: string, name: string): ExamMonitor {
  return {
    serverNow, phase: "live" as ExamMonitor["phase"], enrolled: 1, notStarted: 0, inProgress: 1, submitted: 0,
    rows: [{ name } as unknown as ExamMonitor["rows"][number]], announcements: [],
  };
}

const rowName = (state: FeedState) => (state.data?.rows[0] as unknown as { name: string } | undefined)?.name;

class FakeStream implements StreamLike {
  readyState = 1;
  onerror: ((event: Event) => void) | null = null;
  closed = false;
  private listeners: ((event: MessageEvent<string>) => void)[] = [];
  addEventListener(_type: "snapshot", listener: (event: MessageEvent<string>) => void) { this.listeners.push(listener); }
  close() { this.closed = true; this.readyState = 2; }
  emit(value: ExamMonitor) { for (const listener of this.listeners) listener({ data: JSON.stringify(value) } as MessageEvent<string>); }
  fail(closed = false) { if (closed) this.readyState = 2; this.onerror?.(new Event("error")); }
}

/** One fake browser: every GET is a deferred the test settles, and state lives in one store like the hook's. */
function harness({ stream = true } = {}) {
  const loads: { path: string; reply: ReturnType<typeof deferred<ExamMonitor>> }[] = [];
  const streams: FakeStream[] = [];
  let clock = 1_000;
  const env: FeedEnv = {
    load: (path) => { const reply = deferred<ExamMonitor>(); loads.push({ path, reply }); return reply.promise; },
    openStream: () => { if (!stream) return null; const next = new FakeStream(); streams.push(next); return next; },
    isVisible: () => true,
    onVisibilityChange: () => () => {},
    now: () => (clock += 1_000),
  };
  let state: FeedState = INITIAL_FEED_STATE;
  const update = (change: (previous: FeedState) => FeedState) => { state = change(state); };
  return { env, loads, streams, update, state: () => state };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("monitor feed ordering", () => {
  it("keeps a live snapshot when the older initial GET answers after it", async () => {
    const h = harness();
    startMonitorFeed("exam-1", h.env, h.update);
    expect(h.loads).toHaveLength(1);

    h.streams[0].emit(snapshot("2026-01-01T10:00:05Z", "live"));
    expect(rowName(h.state())).toBe("live");
    expect(h.state().mode).toBe("live");
    const liveAt = h.state().updatedAt;

    h.loads[0].reply.resolve(snapshot("2026-01-01T10:00:00Z", "initial"));
    await vi.runAllTimersAsync();
    expect(rowName(h.state())).toBe("live");
    expect(h.state().updatedAt).toBe(liveAt);
    expect(h.state().error).toBeNull();
  });

  it("ignores the older of two polls when they answer in reverse order", async () => {
    const h = harness({ stream: false });
    startMonitorFeed("exam-1", h.env, h.update);
    expect(h.state().mode).toBe("polling");
    // The startup GET, the first poll, and one interval poll.
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(h.loads).toHaveLength(3);

    h.loads[2].reply.resolve(snapshot("2026-01-01T10:00:05Z", "second"));
    await vi.advanceTimersByTimeAsync(0);
    const secondAt = h.state().updatedAt;
    h.loads[1].reply.resolve(snapshot("2026-01-01T10:00:00Z", "first"));
    await vi.advanceTimersByTimeAsync(0);

    expect(rowName(h.state())).toBe("second");
    expect(h.state().updatedAt).toBe(secondAt);
  });

  it("ignores an older poll even when its server time is newer", async () => {
    const h = harness({ stream: false });
    startMonitorFeed("exam-1", h.env, h.update);
    await vi.advanceTimersByTimeAsync(POLL_MS);

    h.loads[1].reply.resolve(snapshot("2026-01-01T10:00:05Z", "second"));
    await vi.advanceTimersByTimeAsync(0);
    h.loads[0].reply.resolve(snapshot("2026-01-01T10:00:06Z", "first"));
    await vi.advanceTimersByTimeAsync(0);
    expect(rowName(h.state())).toBe("second");
  });

  it("ignores the failure of a GET that newer data already answered", async () => {
    const h = harness({ stream: false });
    startMonitorFeed("exam-1", h.env, h.update);
    await vi.advanceTimersByTimeAsync(POLL_MS);

    h.loads[1].reply.resolve(snapshot("2026-01-01T10:00:05Z", "second"));
    await vi.advanceTimersByTimeAsync(0);
    h.loads[0].reply.reject(new Error("slow and failed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.state().error).toBeNull();
    expect(rowName(h.state())).toBe("second");
  });

  it("still reports the failure of the newest GET and clears it on the next success", async () => {
    const h = harness({ stream: false });
    startMonitorFeed("exam-1", h.env, h.update);
    h.loads[0].reply.resolve(snapshot("2026-01-01T10:00:00Z", "first"));
    await vi.advanceTimersByTimeAsync(POLL_MS);

    const failure = new Error("offline");
    h.loads[1].reply.reject(failure);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.state().error).toBe(failure);
    expect(rowName(h.state())).toBe("first");

    await vi.advanceTimersByTimeAsync(POLL_MS);
    h.loads[2].reply.resolve(snapshot("2026-01-01T10:00:10Z", "third"));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.state().error).toBeNull();
    expect(rowName(h.state())).toBe("third");
  });

  it("drops a stream snapshot older than the one on screen", () => {
    const h = harness();
    startMonitorFeed("exam-1", h.env, h.update);
    h.streams[0].emit(snapshot("2026-01-01T10:00:05Z", "newer"));
    h.streams[0].emit(snapshot("2026-01-01T10:00:01Z", "older"));
    expect(rowName(h.state())).toBe("newer");
  });
});

describe("monitor feed across exams", () => {
  it("reports nothing from the previous exam after switching, not even a late failure", async () => {
    const h = harness();
    const first = startMonitorFeed("exam-1", h.env, h.update);
    h.streams[0].emit(snapshot("2026-01-01T10:00:05Z", "exam-1"));
    first.refresh();
    expect(h.loads).toHaveLength(2);

    // The hook stops the old feed and shows a clean state for the new exam.
    first.stop();
    expect(h.streams[0].closed).toBe(true);
    let current = feedStateFor({ ...h.state(), examId: "exam-1" }, "exam-2");
    expect(current).toEqual(INITIAL_FEED_STATE);

    startMonitorFeed("exam-2", h.env, (change) => { current = change(current); });
    expect(h.loads[2].path).toBe("/exams/exam-2/monitor");

    h.loads[1].reply.reject(new Error("late failure for exam-1"));
    h.loads[0].reply.resolve(snapshot("2026-01-01T10:00:09Z", "exam-1 late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(current.error).toBeNull();
    expect(current.data).toBeNull();

    // The new exam's ordering starts fresh, so an earlier server time than exam-1's is still accepted.
    h.loads[2].reply.resolve(snapshot("2026-01-01T09:00:00Z", "exam-2"));
    await vi.advanceTimersByTimeAsync(0);
    expect(rowName(current)).toBe("exam-2");
    expect(current.error).toBeNull();
  });

  it("stops polling and stream retries once stopped", async () => {
    const h = harness();
    const feed = startMonitorFeed("exam-1", h.env, h.update);
    h.streams[0].fail();
    expect(h.state().mode).toBe("reconnecting");
    feed.stop();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(h.streams).toHaveLength(1);
    expect(h.loads).toHaveLength(1);
    feed.refresh();
    expect(h.loads).toHaveLength(1);
  });
});

describe("monitor feed stream fallback", () => {
  it("polls after a hard stream failure without starting a second interval", async () => {
    const h = harness();
    startMonitorFeed("exam-1", h.env, h.update);
    h.streams[0].fail(true);
    expect(h.state().mode).toBe("polling");
    expect(h.loads).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(h.loads).toHaveLength(3);
  });
});
