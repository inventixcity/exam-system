import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspacePrefs } from "@/lib/exam/types";
import { PrefsWriter } from "./prefs-writer";
import { DEFAULT_PREFS } from "./use-prefs";

type Deferred = { resolve: () => void; reject: (error: unknown) => void };

const DEBOUNCE = 600;

function harness() {
  const puts: WorkspacePrefs[] = [];
  const pending: Deferred[] = [];
  const onError = vi.fn();
  const put = vi.fn((prefs: WorkspacePrefs) => {
    puts.push(prefs);
    return new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
  });
  const writer = new PrefsWriter({ put, onError }, DEBOUNCE);
  return { writer, puts, pending, onError, put };
}

const prefs = (patch: Partial<WorkspacePrefs>): WorkspacePrefs => ({ ...DEFAULT_PREFS, ...patch });

/** Let promise callbacks run. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("PrefsWriter", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("debounces a burst of edits into one PUT of the newest snapshot", async () => {
    const h = harness();
    h.writer.schedule(prefs({ fontScale: 1.15 }));
    await vi.advanceTimersByTimeAsync(DEBOUNCE - 1);
    h.writer.schedule(prefs({ fontScale: 1.3 }));
    await vi.advanceTimersByTimeAsync(DEBOUNCE - 1);
    expect(h.put).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(h.puts).toEqual([prefs({ fontScale: 1.3 })]);
  });

  it("waits for a slow PUT before sending an edit from a later debounce window", async () => {
    const h = harness();
    h.writer.schedule(prefs({ theme: "dark" }));
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    expect(h.puts).toHaveLength(1);

    h.writer.schedule(prefs({ theme: "dark", contrast: "high" }));
    h.writer.schedule(prefs({ theme: "light", contrast: "high" }));
    await vi.advanceTimersByTimeAsync(DEBOUNCE * 5);
    // The second window has elapsed, but the first PUT is still running.
    expect(h.puts).toHaveLength(1);

    h.pending[0].resolve();
    await settle();
    expect(h.puts).toEqual([prefs({ theme: "dark" }), prefs({ theme: "light", contrast: "high" })]);
  });

  it("keeps the latest choices when the workspace unmounts during the first PUT", async () => {
    const h = harness();
    h.writer.schedule(prefs({ layout: "scroll" }));
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    h.writer.schedule(prefs({ layout: "scroll", paletteSide: "right" }));

    // Unmount: flush without waiting for the debounce.
    h.writer.flush();
    expect(h.puts).toHaveLength(1);
    expect(h.writer.hasPending()).toBe(true);

    h.pending[0].resolve();
    await settle();
    expect(h.puts.at(-1)).toEqual(prefs({ layout: "scroll", paletteSide: "right" }));
    expect(h.writer.hasPending()).toBe(false);
  });

  it("still sends the pending write when the first PUT is rejected", async () => {
    const h = harness();
    h.writer.schedule(prefs({ lineSpacing: "relaxed" }));
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    h.writer.schedule(prefs({ lineSpacing: "relaxed", timerStyle: "hidden_until_5min" }));
    h.writer.flush();

    h.pending[0].reject(new Error("offline"));
    await settle();
    expect(h.onError).toHaveBeenCalledTimes(1);
    expect(h.puts).toEqual([
      prefs({ lineSpacing: "relaxed" }),
      prefs({ lineSpacing: "relaxed", timerStyle: "hidden_until_5min" }),
    ]);

    h.pending[1].resolve();
    await settle();
    expect(h.onError).toHaveBeenCalledTimes(1);
  });

  it("never has two PUTs in flight", async () => {
    const h = harness();
    for (const fontScale of [0.9, 1, 1.15, 1.3] as const) {
      h.writer.schedule(prefs({ fontScale }));
      h.writer.flush();
    }
    expect(h.puts).toEqual([prefs({ fontScale: 0.9 })]);

    h.pending[0].resolve();
    await settle();
    expect(h.puts).toEqual([prefs({ fontScale: 0.9 }), prefs({ fontScale: 1.3 })]);

    h.pending[1].resolve();
    await settle();
    expect(h.puts).toHaveLength(2);
  });

  it("does nothing on flush when nothing changed", async () => {
    const h = harness();
    h.writer.flush();
    await settle();
    expect(h.put).not.toHaveBeenCalled();
  });

  it("treats a PUT that throws synchronously as a failure and keeps going", async () => {
    const onError = vi.fn();
    const sent: WorkspacePrefs[] = [];
    let calls = 0;
    const writer = new PrefsWriter(
      {
        put: (p) => {
          sent.push(p);
          calls += 1;
          if (calls === 1) throw new Error("boom");
          return Promise.resolve();
        },
        onError,
      },
      DEBOUNCE,
    );
    writer.schedule(prefs({ theme: "dark" }));
    writer.flush();
    writer.schedule(prefs({ theme: "light" }));
    writer.flush();
    await settle();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([prefs({ theme: "dark" }), prefs({ theme: "light" })]);
  });
});
