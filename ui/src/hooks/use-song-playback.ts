"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@/components/toast-provider";
import {
  PUT_SEEK_PLAYBACK_ENDPOINT,
  PUT_START_PLAYBACK_ENDPOINT,
  PUT_STOP_PLAYBACK_ENDPOINT,
} from "@/utils/config";

const SEEK_DEBOUNCE_MS = 250;
/** Seeking to the very end makes Spotify skip to the next song. */
const SEEK_END_MARGIN_MS = 1000;

/** The position was `positionMs` at wall-clock time `at`. */
interface Anchor {
  positionMs: number;
  at: number;
}

interface PlaybackState {
  isPlaying: boolean;
  durationMs: number | null;
  trackId: string | null;
  anchor: Anchor;
}

// Spotify has a single player, so at most one card can be playing. This is
// that card's "you have been replaced" callback.
let activeSupersede: (() => void) | null = null;

const anchorAt = (positionMs: number): Anchor => ({ positionMs, at: Date.now() });

const putJson = (url: string, body: object) =>
  fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

// The backend explains why playback failed (no device, no Premium, ...) in
// `detail`; use it when present, otherwise the generic copy.
const failureMessage = async (response: Response, fallback: string) => {
  try {
    const body = await response.json();
    return typeof body?.detail === "string" ? body.detail : fallback;
  } catch {
    return fallback;
  }
};

/**
 * Remote control for one song on the user's Spotify device. The position is a
 * local clock (anchor + elapsed while playing); nothing is polled.
 */
export function useSongPlayback(songId: string) {
  const { showToast } = useToast();
  const [state, setState] = useState<PlaybackState>({
    isPlaying: false,
    durationMs: null,
    trackId: null,
    anchor: { positionMs: 0, at: 0 },
  });
  const [loading, setLoading] = useState(false);

  // Async code reads the ref, never the (possibly stale) rendered state.
  const stateRef = useRef(state);
  const update = useCallback((patch: Partial<PlaybackState>) => {
    stateRef.current = { ...stateRef.current, ...patch };
    setState(stateRef.current);
  }, []);

  const mountedRef = useRef(true);
  const toggleRef = useRef<"starting" | "stopping" | null>(null);
  /** A seek made while a start request was in flight. */
  const startSeekRef = useRef<number | null>(null);
  /** The last anchor Spotify is known to agree with. */
  const confirmedRef = useRef(state.anchor);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queuedRef = useRef<number | null>(null);
  /** The seek request currently on the wire. */
  const inFlightRef = useRef<Promise<Response> | null>(null);
  /** Bumped to make the result of an in-flight seek irrelevant. */
  const epochRef = useRef(0);

  const cancelSeeks = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    queuedRef.current = null;
    epochRef.current += 1;
  }, []);

  const getPosition = useCallback(() => {
    const { anchor, isPlaying, durationMs } = stateRef.current;
    const position = anchor.positionMs + (isPlaying ? Date.now() - anchor.at : 0);
    return Math.max(0, durationMs === null ? position : Math.min(position, durationMs));
  }, []);

  const supersede = useCallback(() => {
    cancelSeeks();
    update({ isPlaying: false, anchor: anchorAt(getPosition()) });
  }, [cancelSeeks, getPosition, update]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelSeeks();
      if (activeSupersede === supersede) activeSupersede = null;
    };
  }, [cancelSeeks, supersede]);

  const sendSeek = useCallback(
    async function send(positionMs: number) {
      if (inFlightRef.current !== null) {
        queuedRef.current = positionMs;
        return;
      }
      const epoch = epochRef.current;
      // Stale once cancelled, or once a newer target is waiting to be sent.
      const isStale = () =>
        epoch !== epochRef.current || timerRef.current !== null || queuedRef.current !== null;
      const restore = () => update({ anchor: confirmedRef.current });
      try {
        inFlightRef.current = putJson(PUT_SEEK_PLAYBACK_ENDPOINT, {
          trackId: stateRef.current.trackId,
          positionMs,
        });
        const response = await inFlightRef.current;
        if (response.ok) {
          if (epoch === epochRef.current) {
            confirmedRef.current = anchorAt(positionMs);
            if (!isStale()) update({ anchor: confirmedRef.current });
          }
        } else {
          const message = await failureMessage(response, "Failed to change position.");
          if (!isStale()) {
            showToast(message, "error");
            if (response.status === 409) {
              update({ isPlaying: false, anchor: anchorAt(positionMs) });
            } else {
              restore();
            }
          }
        }
      } catch {
        if (!isStale()) {
          showToast("An error occurred while changing position.", "error");
          restore();
        }
      } finally {
        inFlightRef.current = null;
        const next = queuedRef.current;
        queuedRef.current = null;
        if (next !== null) void send(next);
      }
    },
    [showToast, update]
  );

  const scheduleSeek = useCallback(
    (positionMs: number) => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      // Anything queued is older than this target.
      queuedRef.current = null;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void sendSeek(positionMs);
      }, SEEK_DEBOUNCE_MS);
    },
    [sendSeek]
  );

  const seek = useCallback(
    (positionMs: number) => {
      const { durationMs, trackId, isPlaying } = stateRef.current;
      if (durationMs === null || trackId === null) return;
      const target = Math.max(
        0,
        Math.min(Math.round(positionMs), durationMs - SEEK_END_MARGIN_MS)
      );
      update({ anchor: anchorAt(target) });
      if (toggleRef.current === "starting") startSeekRef.current = target;
      // Paused: the next play carries the position.
      else if (isPlaying && toggleRef.current === null) scheduleSeek(target);
    },
    [scheduleSeek, update]
  );

  const start = useCallback(async () => {
    cancelSeeks();
    startSeekRef.current = null;
    const { durationMs } = stateRef.current;
    let positionMs = Math.round(getPosition());
    if (durationMs !== null && positionMs >= durationMs) positionMs = 0;

    // A seek still on the wire could otherwise land after this start. Its
    // outcome doesn't matter here, only that it has settled.
    if (inFlightRef.current !== null) {
      await inFlightRef.current.catch(() => {});
      if (!mountedRef.current) return;
    }

    const response = await putJson(PUT_START_PLAYBACK_ENDPOINT, { songId, positionMs });
    if (!response.ok) {
      showToast(await failureMessage(response, "Failed to start playback."), "error");
      return;
    }
    let body: { trackId?: unknown; durationMs?: unknown } | null = null;
    try {
      body = await response.json();
    } catch {
      // Playback started; we just don't learn the track's length.
    }
    if (activeSupersede !== supersede) activeSupersede?.();
    if (!mountedRef.current) {
      activeSupersede = null;
      return;
    }
    activeSupersede = supersede;

    const sought = startSeekRef.current;
    confirmedRef.current = anchorAt(positionMs);
    update({
      isPlaying: true,
      anchor: sought === null ? confirmedRef.current : anchorAt(sought),
      trackId: typeof body?.trackId === "string" ? body.trackId : stateRef.current.trackId,
      durationMs:
        typeof body?.durationMs === "number" ? body.durationMs : stateRef.current.durationMs,
    });
    if (sought !== null) scheduleSeek(sought);
  }, [cancelSeeks, getPosition, scheduleSeek, showToast, songId, supersede, update]);

  const stop = useCallback(async () => {
    cancelSeeks();
    let stopped = false;
    try {
      const response = await putJson(PUT_STOP_PLAYBACK_ENDPOINT, { songId });
      if (response.ok) {
        stopped = true;
        cancelSeeks();
        update({ isPlaying: false, anchor: anchorAt(getPosition()) });
      } else {
        showToast(await failureMessage(response, "Failed to stop playback."), "error");
      }
    } finally {
      // Still playing, so a seek we just dropped never happened.
      if (!stopped && stateRef.current.isPlaying) update({ anchor: confirmedRef.current });
    }
  }, [cancelSeeks, getPosition, showToast, songId, update]);

  const toggle = useCallback(async () => {
    if (toggleRef.current !== null) return;
    const stopping = stateRef.current.isPlaying;
    toggleRef.current = stopping ? "stopping" : "starting";
    setLoading(true);
    try {
      await (stopping ? stop() : start());
    } catch {
      showToast("An error occurred while toggling playback.", "error");
    } finally {
      toggleRef.current = null;
      setLoading(false);
    }
  }, [showToast, start, stop]);

  return { ...state, loading, toggle, seek, getPosition };
}
