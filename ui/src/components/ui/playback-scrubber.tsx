"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

const TICK_MS = 500;
const KEY_STEP_MS = 5000;
const KEY_STEPS: Record<string, number> = {
  ArrowLeft: -KEY_STEP_MS,
  ArrowDown: -KEY_STEP_MS,
  ArrowRight: KEY_STEP_MS,
  ArrowUp: KEY_STEP_MS,
};

const formatTime = (totalSeconds: number) =>
  `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;

interface PlaybackScrubberProps {
  songName: string;
  durationMs: number;
  isPlaying: boolean;
  /** Current position in ms; read on every tick. */
  getPosition: () => number;
  onSeek: (positionMs: number) => void;
}

/**
 * Seek bar for a playing or paused song. Owns the ticking, so the card around
 * it does not re-render while the song plays.
 */
export function PlaybackScrubber({
  songName,
  durationMs,
  isPlaying,
  getPosition,
  onSeek,
}: PlaybackScrubberProps) {
  const [, setTick] = useState(0);
  // The value under the user's pointer, not yet sought to. The ref makes
  // commit idempotent: pointerup and `change` can both follow one drag.
  const [draft, setDraft] = useState<number | null>(null);
  const draftRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isPlaying) return;
    const id = setInterval(() => setTick((tick) => tick + 1), TICK_MS);
    return () => clearInterval(id);
  }, [isPlaying]);

  const changeDraft = useCallback((value: number | null) => {
    draftRef.current = value;
    setDraft(value);
  }, []);

  const commit = useCallback(() => {
    const value = draftRef.current;
    if (value === null) return;
    changeDraft(null);
    onSeek(value * 1000);
  }, [changeDraft, onSeek]);

  // React's onChange fires on every input event; only the native `change`
  // event means "the user has settled on a value".
  useEffect(() => {
    const input = inputRef.current!;
    input.addEventListener("change", commit);
    return () => input.removeEventListener("change", commit);
  }, [commit]);

  const max = Math.floor(durationMs / 1000);
  const value = draft ?? Math.min(max, Math.floor(getPosition() / 1000));
  const fraction = max > 0 ? value / max : 0;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const step = KEY_STEPS[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const from = draftRef.current === null ? getPosition() : draftRef.current * 1000;
    changeDraft(null);
    onSeek(Math.max(0, Math.min(from + step, max * 1000)));
  };

  return (
    <div className="flex items-center gap-2 text-xs tabular-nums text-brand-muted sm:gap-3">
      <span aria-hidden="true">{formatTime(value)}</span>
      <div className="relative h-11 min-w-0 flex-1 sm:h-6">
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-border" />
        {/* Ends at the centre of the 16px thumb. */}
        <div
          data-testid="scrubber-fill"
          className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-brand-green-fg"
          style={{ width: `calc(8px + (100% - 16px) * ${fraction})` }}
        />
        <input
          ref={inputRef}
          type="range"
          min={0}
          max={max}
          step={1}
          value={value}
          aria-label={`Seek in ${songName}`}
          aria-valuetext={`${formatTime(value)} of ${formatTime(max)}`}
          onChange={(event) => changeDraft(Number(event.target.value))}
          onPointerUp={commit}
          onPointerCancel={() => changeDraft(null)}
          onKeyDown={handleKeyDown}
          className="absolute inset-0 m-0 h-full w-full cursor-pointer touch-pan-y appearance-none bg-transparent focus-visible:outline-none [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-brand-green-fg [&::-moz-range-track]:bg-transparent [&::-webkit-slider-runnable-track]:h-11 sm:[&::-webkit-slider-runnable-track]:h-6 [&::-webkit-slider-thumb]:mt-[14px] sm:[&::-webkit-slider-thumb]:mt-1 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-brand-green-fg [&:focus-visible::-webkit-slider-thumb]:ring-2 [&:focus-visible::-webkit-slider-thumb]:ring-ring [&:focus-visible::-webkit-slider-thumb]:ring-offset-2 [&:focus-visible::-webkit-slider-thumb]:ring-offset-background [&:focus-visible::-moz-range-thumb]:ring-2 [&:focus-visible::-moz-range-thumb]:ring-ring [&:focus-visible::-moz-range-thumb]:ring-offset-2 [&:focus-visible::-moz-range-thumb]:ring-offset-background"
        />
      </div>
      <span aria-hidden="true">{formatTime(max)}</span>
    </div>
  );
}
