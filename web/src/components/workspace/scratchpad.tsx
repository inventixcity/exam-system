"use client";

import { useEffect, useState } from "react";
import { Tabs } from "radix-ui";
import { api } from "@/lib/api/client";
import type { Scratch } from "@/lib/exam/types";
import { cn } from "@/lib/utils";
import { Drawer } from "./drawer";
import { type ScratchState, ScratchStore } from "./scratch-store";
import { SketchCanvas } from "./sketch-canvas";

const DEFAULT_WIDTH = 460;

const INITIAL: ScratchState = { text: "", sketch: null, loaded: false, status: "idle", dirty: false };

/**
 * Scratchpad (4.8): a text pad and a sketch pad, kept on the server, never graded. Mounted for the whole
 * workspace session, so the drawer can close without losing what was typed. Changes autosave every five
 * seconds. A failed save is retried on the next tick, and a failed load is retried every five seconds while
 * the drawer stays open. Editing is enabled only once the stored content has loaded.
 */
export function Scratchpad({
  attemptId,
  deviceId,
  open,
  onOpenChange,
}: {
  attemptId: string;
  deviceId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [store, setStore] = useState<ScratchStore | null>(null);
  const [state, setState] = useState<ScratchState>(INITIAL);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [tab, setTab] = useState("text");

  // One store per attempt and device; the old one is disposed and ignores late responses.
  useEffect(() => {
    if (!deviceId) return;
    const path = `/attempts/${encodeURIComponent(attemptId)}/scratch` as const;
    const headers = { "X-Attempt-Device": deviceId };
    const next = new ScratchStore({
      load: () => api<Scratch>(path, { headers }),
      save: (content) => api<Scratch>(path, { method: "PUT", body: content, headers }),
    });
    const unsubscribe = next.subscribe(() => setState(next.getState()));
    next.start();
    setStore(next);
    setState(next.getState());
    return () => {
      unsubscribe();
      next.dispose();
      setStore(null);
      setState(INITIAL);
    };
  }, [attemptId, deviceId]);

  // Load (and keep retrying) while open; closing stops retries and saves what is pending.
  useEffect(() => {
    if (!store) return;
    if (open) store.open();
    else store.close();
  }, [store, open]);

  const { text, sketch, loaded, status, dirty } = state;
  const statusLabel =
    status === "loading"
      ? "Loading your scratchpad…"
      : status === "load-error"
        ? "Could not load your scratchpad. Retrying every 5 seconds."
        : status === "saving"
          ? "Saving…"
          : status === "error"
            ? "Not saved yet. Retrying every 5 seconds."
            : dirty
              ? "Unsaved changes. Saves every 5 seconds."
              : "Saved";

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title="Scratchpad"
      description="Scratchpad is not graded."
      width={width}
      onWidthChange={setWidth}
      minWidth={320}
      maxWidth={900}
    >
      <Tabs.Root value={tab} onValueChange={setTab} className="flex min-h-full flex-col p-5">
        <Tabs.List aria-label="Scratchpad type" className="grid grid-cols-2 border border-ink">
          <Tabs.Trigger value="text" className={tabClass(tab === "text")}>
            Text
          </Tabs.Trigger>
          <Tabs.Trigger value="sketch" className={tabClass(tab === "sketch")}>
            Sketch
          </Tabs.Trigger>
        </Tabs.List>

        <p role="status" aria-live="polite" className="mt-3 font-mono text-[11px] tracking-[0.12em] text-ink-muted uppercase">
          {statusLabel}
        </p>

        <Tabs.Content value="text" className="mt-4 flex flex-1 flex-col">
          <label htmlFor="ws-scratch-text" className="font-mono text-[11px] tracking-[0.12em] uppercase">
            Scratch notes
          </label>
          <textarea
            id="ws-scratch-text"
            value={text}
            disabled={!loaded}
            onChange={(event) => store?.edit({ text: event.target.value })}
            rows={18}
            className="mt-2 block min-h-72 w-full flex-1 resize-y border border-(--ws-line) bg-paper-raised p-4 font-sans text-base leading-relaxed text-ink caret-vermilion outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-60"
          />
        </Tabs.Content>

        <Tabs.Content value="sketch" className={cn("mt-4 flex flex-1 flex-col")}>
          {loaded ? (
            <SketchCanvas initial={sketch} onChange={(dataUrl) => store?.edit({ sketch: dataUrl })} />
          ) : (
            <p className="font-sans text-sm text-ink-soft">Loading your sketch…</p>
          )}
        </Tabs.Content>
      </Tabs.Root>
    </Drawer>
  );
}

function tabClass(active: boolean): string {
  return cn(
    "cursor-pointer px-4 py-3 font-mono text-xs tracking-[0.12em] uppercase transition-colors duration-(--duration-fast) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
    active ? "bg-ink text-paper" : "text-ink hover:bg-paper-sunk",
  );
}
