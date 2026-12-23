import type { WorkspacePrefs } from "@/lib/exam/types";

/** How long a burst of preference edits waits before it is written. */
export const PREFS_SAVE_DEBOUNCE_MS = 600;

export type PrefsWriterIO = {
  put: (prefs: WorkspacePrefs) => Promise<unknown>;
  onError: () => void;
};

/**
 * Writes workspace preferences to the server so the latest edit wins.
 *
 * Edits are debounced. At most one PUT is in flight; anything changed while it runs is coalesced into
 * the newest complete snapshot and sent once that PUT settles, whether it succeeded or failed. A slow
 * earlier write therefore can never land after a newer one. `flush` sends the pending snapshot without
 * waiting for the debounce and is safe to call when the workspace unmounts: a snapshot that is waiting
 * behind an in-flight PUT is still sent afterwards.
 */
export class PrefsWriter {
  private pending: WorkspacePrefs | null = null;
  private inFlight = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly io: PrefsWriterIO,
    private readonly debounceMs = PREFS_SAVE_DEBOUNCE_MS,
  ) {}

  /** Record the latest preferences and write them after the debounce. */
  schedule(prefs: WorkspacePrefs): void {
    this.pending = prefs;
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.drain();
    }, this.debounceMs);
  }

  /** Write the pending snapshot now, or as soon as the PUT in flight settles. */
  flush(): void {
    this.clearTimer();
    this.drain();
  }

  /** True while a snapshot is waiting for the debounce or for an in-flight PUT. */
  hasPending(): boolean {
    return this.pending !== null;
  }

  private drain(): void {
    if (this.inFlight || this.timer !== null || this.pending === null) return;
    const snapshot = this.pending;
    this.pending = null;
    this.inFlight = true;
    let request: Promise<unknown>;
    try {
      request = this.io.put(snapshot);
    } catch (error) {
      request = Promise.reject(error);
    }
    request
      .catch(() => this.io.onError())
      .finally(() => {
        this.inFlight = false;
        this.drain();
      });
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
