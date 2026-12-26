"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api/client";
import type { ExamMonitor } from "@/lib/exam/types";
import { type FeedEnv, type FeedState, INITIAL_FEED_STATE, type LiveMode, startMonitorFeed } from "./monitor-feed";

export { type LiveMode, POLL_MS } from "./monitor-feed";

export type LiveMonitor = {
  data: ExamMonitor | null;
  error: unknown;
  /** Client time (ms) of the last snapshot or load. */
  updatedAt: number | null;
  mode: LiveMode;
  refresh: () => void;
};

const browserEnv: FeedEnv = {
  load: (path) => api<ExamMonitor>(path),
  openStream: (url) => (typeof EventSource === "undefined" ? null : new EventSource(url, { withCredentials: true })),
  isVisible: () => document.visibilityState === "visible",
  onVisibilityChange: (listener) => {
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  },
  now: () => Date.now(),
};

/** Feed state tagged with the exam it belongs to. */
type ExamFeedState = FeedState & { examId: string };

/** The state to show for `examId`: anything recorded for another exam is not shown. */
export function feedStateFor(state: ExamFeedState, examId: string): FeedState {
  return state.examId === examId ? state : INITIAL_FEED_STATE;
}

/**
 * The live room's data, from `startMonitorFeed`: the exam's snapshot stream, with polling as a fallback. Results
 * that arrive out of order never move the display backward, and switching to another exam starts from an empty
 * state instead of showing the previous exam's rows.
 */
export function useLiveMonitor(examId: string): LiveMonitor {
  const [state, setState] = useState<ExamFeedState>(() => ({ ...INITIAL_FEED_STATE, examId }));
  const refreshRef = useRef<() => void>(() => {});

  useEffect(() => {
    const feed = startMonitorFeed(examId, browserEnv, (change) =>
      setState((previous) => ({ ...change(feedStateFor(previous, examId)), examId })),
    );
    refreshRef.current = feed.refresh;
    return () => {
      refreshRef.current = () => {};
      feed.stop();
    };
  }, [examId]);

  const refresh = useCallback(() => refreshRef.current(), []);
  const { data, error, updatedAt, mode } = feedStateFor(state, examId);
  return { data, error, updatedAt, mode, refresh };
}

/** The current client time, updated every `intervalMs`. Read it only in rendering, never on the server. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
