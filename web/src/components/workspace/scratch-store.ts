import type { Scratch } from "@/lib/exam/types";

/** How often pending edits autosave, and how often a failed initial load is retried. */
export const SCRATCH_AUTOSAVE_MS = 5000;
export const SCRATCH_RETRY_MS = 5000;

export type ScratchContent = { text: string; sketch: string | null };

export type ScratchIO = {
  load: () => Promise<Scratch>;
  save: (content: ScratchContent) => Promise<unknown>;
};

export type ScratchStatus = "idle" | "loading" | "load-error" | "saving" | "saved" | "error";

export type ScratchState = ScratchContent & {
  /** Editing is only allowed once the stored content has loaded. */
  loaded: boolean;
  status: ScratchStatus;
  /** Edits exist that the server has not acknowledged. */
  dirty: boolean;
};

/**
 * The scratchpad's server state for one attempt and device.
 *
 * While the drawer is open the stored content is fetched, and a failed fetch is retried every
 * `retryMs` until it succeeds or the drawer closes. Only one fetch runs at a time. Nothing is saved
 * before the stored content has loaded, so an empty pad can never overwrite what is on the server.
 * Edits autosave every `autosaveMs` and on close. A new attempt or device gets a new store; the old
 * one is disposed and ignores any response that arrives later.
 */
export class ScratchStore {
  private state: ScratchState = { text: "", sketch: null, loaded: false, status: "idle", dirty: false };
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private savedVersion = 0;
  private isOpen = false;
  private loading = false;
  private saving = false;
  private disposed = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private autosaveTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly io: ScratchIO,
    private readonly retryMs = SCRATCH_RETRY_MS,
    private readonly autosaveMs = SCRATCH_AUTOSAVE_MS,
  ) {}

  getState = (): ScratchState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Begin autosaving. */
  start(): void {
    if (this.disposed || this.autosaveTimer !== null) return;
    this.autosaveTimer = setInterval(() => void this.flush(), this.autosaveMs);
  }

  open(): void {
    if (this.disposed) return;
    this.isOpen = true;
    this.load();
  }

  /** Stop retrying the initial load and save whatever is pending. */
  close(): void {
    this.isOpen = false;
    this.cancelRetry();
    void this.flush();
  }

  dispose(): void {
    this.disposed = true;
    this.isOpen = false;
    this.cancelRetry();
    if (this.autosaveTimer !== null) clearInterval(this.autosaveTimer);
    this.autosaveTimer = null;
    this.listeners.clear();
  }

  edit(change: Partial<ScratchContent>): void {
    if (this.disposed || !this.state.loaded) return;
    this.version += 1;
    this.set({ ...change, dirty: true });
  }

  async flush(): Promise<void> {
    if (this.disposed || !this.state.loaded || this.saving) return;
    if (this.version === this.savedVersion) return;
    this.saving = true;
    const snapshot = this.version;
    this.set({ status: "saving" });
    try {
      await this.io.save({ text: this.state.text, sketch: this.state.sketch });
      this.savedVersion = snapshot;
      const current = this.version === snapshot;
      this.set({ status: current ? "saved" : "idle", dirty: !current });
    } catch {
      this.set({ status: "error" });
    } finally {
      this.saving = false;
    }
  }

  private load(): void {
    if (this.disposed || !this.isOpen || this.loading || this.state.loaded) return;
    this.cancelRetry();
    this.loading = true;
    this.set({ status: "loading" });
    this.io.load().then(
      (stored) => {
        this.loading = false;
        if (this.disposed) return;
        this.set({ text: stored.text, sketch: stored.sketch, loaded: true, status: "idle", dirty: false });
      },
      () => {
        this.loading = false;
        if (this.disposed) return;
        this.set({ status: "load-error" });
        if (this.isOpen) {
          this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            this.load();
          }, this.retryMs);
        }
      },
    );
  }

  private cancelRetry(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private set(patch: Partial<ScratchState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}
