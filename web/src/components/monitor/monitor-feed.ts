import type { ExamMonitor, MonitorSnapshotEvent } from "@/lib/exam/types";

/** Polling interval used when the live stream is unavailable. */
export const POLL_MS = 5000;
/** First reconnect delay after a dropped stream. Each further failure doubles it. */
const RETRY_BASE_MS = 1000;
/** Consecutive stream failures before the room gives up on the stream and polls. */
const MAX_STREAM_FAILURES = 2;

/**
 * connecting: no data yet. live: the stream delivered a snapshot. reconnecting: the stream dropped and is retrying.
 * polling: the stream is unavailable (missing, or it failed twice), so the room asks every few seconds.
 */
export type LiveMode = "connecting" | "live" | "reconnecting" | "polling";

export type FeedState = {
  data: ExamMonitor | null;
  error: unknown;
  /** Client time (ms) of the last accepted snapshot or load. */
  updatedAt: number | null;
  mode: LiveMode;
};

export const INITIAL_FEED_STATE: FeedState = { data: null, error: null, updatedAt: null, mode: "connecting" };

/** The parts of EventSource the feed uses. */
export type StreamLike = {
  readonly readyState: number;
  onerror: ((event: Event) => void) | null;
  addEventListener(type: "snapshot", listener: (event: MessageEvent<string>) => void): void;
  close(): void;
};

/** Everything the feed needs from the browser, so it can run under test without one. */
export type FeedEnv = {
  load: (path: `/${string}`) => Promise<ExamMonitor>;
  /** Opens the snapshot stream, or returns null where EventSource is unavailable. */
  openStream: (url: string) => StreamLike | null;
  isVisible: () => boolean;
  onVisibilityChange: (listener: () => void) => () => void;
  now: () => number;
};

export type MonitorFeed = {
  refresh: () => void;
  stop: () => void;
};

/** EventSource.CLOSED, which a test environment may not define. */
const STREAM_CLOSED = 2;

function isSnapshot(value: unknown): value is MonitorSnapshotEvent {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<MonitorSnapshotEvent>;
  return typeof candidate.serverNow === "string" && Array.isArray(candidate.rows);
}

/**
 * Feeds one exam's monitor data into `update`. Opens the exam's server-sent event stream and applies each `snapshot`.
 * If the stream is missing (404) or fails twice in a row, it switches to polling every 5 seconds. While the tab is
 * hidden, the stream is closed and reopened when the tab comes back.
 *
 * The initial GET, polls, manual refreshes and the stream all race, so results are ordered before they are shown:
 * a snapshot is only accepted if its `serverNow` is newer than the last accepted one, and a GET result or failure is
 * dropped once a response to a later GET, or a stream snapshot received after it started, has been accepted. After
 * `stop`, nothing is reported at all, so a new feed for another exam starts from a clean slate.
 */
export function startMonitorFeed(
  examId: string,
  env: FeedEnv,
  update: (change: (state: FeedState) => FeedState) => void,
): MonitorFeed {
  let stopped = false;
  let source: StreamLike | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let failures = 0;
  let polling = false;

  /** Number of GETs started so far. Each GET is identified by its number. */
  let started = 0;
  /** The latest GET whose result, or a later result, has been accepted. Older GETs are obsolete. */
  let settledThrough = 0;
  /** `serverNow` (ms) of the last accepted snapshot. */
  let acceptedServerTime = Number.NEGATIVE_INFINITY;

  const setMode = (mode: LiveMode) => update((state) => ({ ...state, mode }));

  /** Shows `next` unless something newer is already on screen. `generation` is the GET it answers, if any. */
  const accept = (next: ExamMonitor, generation: number | null): boolean => {
    if (generation !== null && generation <= settledThrough) return false;
    const serverTime = Date.parse(next.serverNow);
    if (!Number.isNaN(serverTime)) {
      if (serverTime <= acceptedServerTime) return false;
      acceptedServerTime = serverTime;
    }
    // A stream snapshot received now is at least as current as every GET already started.
    settledThrough = generation ?? started;
    const updatedAt = env.now();
    update((state) => ({ ...state, data: next, error: null, updatedAt }));
    return true;
  };

  const loadOnce = () => {
    if (stopped) return;
    const generation = ++started;
    env.load(`/exams/${examId}/monitor`).then(
      (next) => {
        if (!stopped) accept(next, generation);
      },
      (cause: unknown) => {
        if (stopped || generation <= settledThrough) return;
        update((state) => ({ ...state, error: cause }));
      },
    );
  };

  const closeStream = () => {
    clearTimeout(retryTimer);
    source?.close();
    source = null;
  };

  const stopPolling = () => {
    clearInterval(pollTimer);
    pollTimer = undefined;
  };

  const startPolling = () => {
    polling = true;
    closeStream();
    stopPolling();
    setMode("polling");
    if (env.isVisible()) {
      loadOnce();
      pollTimer = setInterval(loadOnce, POLL_MS);
    }
  };

  const openStream = () => {
    if (stopped || polling || source !== null) return;
    const next = env.openStream(`/api/v1/exams/${examId}/monitor/stream`);
    if (next === null) {
      startPolling();
      return;
    }
    source = next;
    next.addEventListener("snapshot", (event) => {
      if (stopped || source !== next) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!isSnapshot(parsed)) return;
      failures = 0;
      accept(parsed, null);
      setMode("live");
    });
    next.onerror = () => {
      if (stopped || source !== next) return;
      // EventSource closes for good on a non-200 answer (for example 404). Retrying would never help.
      const hardFailure = next.readyState === STREAM_CLOSED;
      closeStream();
      failures += 1;
      if (hardFailure || failures >= MAX_STREAM_FAILURES) {
        startPolling();
        return;
      }
      setMode("reconnecting");
      retryTimer = setTimeout(openStream, RETRY_BASE_MS * 2 ** (failures - 1));
    };
  };

  const onVisibility = () => {
    if (stopped) return;
    if (env.isVisible()) {
      if (polling) startPolling();
      else openStream();
    } else {
      closeStream();
      stopPolling();
    }
  };

  loadOnce();
  if (env.isVisible()) openStream();
  const removeVisibilityListener = env.onVisibilityChange(onVisibility);

  return {
    refresh: loadOnce,
    stop: () => {
      stopped = true;
      closeStream();
      stopPolling();
      removeVisibilityListener();
    },
  };
}
