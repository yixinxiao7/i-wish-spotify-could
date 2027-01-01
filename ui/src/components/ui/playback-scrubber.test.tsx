import React from "react";
import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { PlaybackScrubber } from "./playback-scrubber";

let positionMs = 0;
const onSeek = jest.fn();

function renderScrubber(props: { durationMs?: number; isPlaying?: boolean } = {}) {
  const view = (next: typeof props) => (
    <PlaybackScrubber
      songName="Song"
      durationMs={next.durationMs ?? 200_500}
      isPlaying={next.isPlaying ?? false}
      getPosition={() => positionMs}
      onSeek={onSeek}
    />
  );
  const result = render(view(props));
  return { ...result, update: (next: typeof props) => result.rerender(view(next)) };
}

const slider = () => screen.getByRole("slider", { name: "Seek in Song" }) as HTMLInputElement;
const drag = (seconds: number) => fireEvent.input(slider(), { target: { value: String(seconds) } });
const release = () => fireEvent.pointerUp(slider());
const nativeChange = () => fireEvent(slider(), new Event("change", { bubbles: true }));
const tick = (ms: number) => act(() => void jest.advanceTimersByTime(ms));

describe("PlaybackScrubber", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    positionMs = 65_900;
    onSeek.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  it("shows whole seconds and times the screen reader does not repeat", () => {
    renderScrubber();
    expect(slider()).toHaveAttribute("max", "200");
    expect(slider()).toHaveAttribute("step", "1");
    expect(slider().value).toBe("65");
    expect(slider()).toHaveAttribute("aria-valuetext", "1:05 of 3:20");
    expect(screen.getByText("1:05")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("3:20")).toHaveAttribute("aria-hidden", "true");
  });

  it("handles a zero-length track", () => {
    positionMs = 0;
    renderScrubber({ durationMs: 0 });
    expect(screen.getByTestId("scrubber-fill").style.width).not.toContain("NaN");
  });

  it("ticks only while playing", () => {
    const view = renderScrubber({ isPlaying: true });
    positionMs = 70_000;
    tick(500);
    expect(slider().value).toBe("70");
    view.update({ isPlaying: false });
    positionMs = 80_000;
    tick(2_000);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("holds the draft against ticks and does not seek while dragging", () => {
    renderScrubber({ isPlaying: true });
    drag(100);
    drag(120);
    tick(1_000);
    expect(slider().value).toBe("120");
    expect(screen.getByText("2:00")).toBeInTheDocument();
    expect(onSeek).not.toHaveBeenCalled();
  });

  it.each([
    ["pointerup then change", [release, nativeChange]],
    ["change then pointerup", [nativeChange, release]],
    ["change alone (assistive tech)", [nativeChange]],
  ])("seeks exactly once: %s", (_name, events) => {
    renderScrubber();
    drag(100);
    events.forEach((fire) => fire());
    expect(onSeek.mock.calls).toEqual([[100_000]]);
  });

  it("commits a drag that returns to its start, where change does not fire", () => {
    renderScrubber();
    drag(100);
    drag(65);
    release();
    expect(onSeek.mock.calls).toEqual([[65_000]]);
  });

  it("does not seek on a release without a drag", () => {
    renderScrubber();
    release();
    nativeChange();
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("discards the draft when the pointer is cancelled", () => {
    renderScrubber();
    drag(100);
    fireEvent.pointerCancel(slider());
    release();
    expect(slider().value).toBe("65");
    expect(onSeek).not.toHaveBeenCalled();
  });

  it.each([
    ["ArrowLeft", 60_900],
    ["ArrowDown", 60_900],
    ["ArrowRight", 70_900],
    ["ArrowUp", 70_900],
  ])("%s moves 5 seconds and commits", (key, expected) => {
    renderScrubber();
    const event = createEvent.keyDown(slider(), { key });
    fireEvent(slider(), event);
    expect(event.defaultPrevented).toBe(true);
    expect(onSeek.mock.calls).toEqual([[expected]]);
  });

  it.each([
    ["ArrowLeft", 2_000, 0],
    ["ArrowRight", 198_000, 200_000],
  ])("%s stops at the bound", (key, from, expected) => {
    positionMs = from;
    renderScrubber();
    fireEvent.keyDown(slider(), { key });
    expect(onSeek).toHaveBeenCalledWith(expected);
  });

  it("steps from the draft when a key is pressed mid-drag", () => {
    renderScrubber();
    drag(100);
    fireEvent.keyDown(slider(), { key: "ArrowRight" });
    release();
    expect(onSeek.mock.calls).toEqual([[105_000]]);
  });

  it.each(["Home", "End", "PageUp", "PageDown"])("leaves %s native", (key) => {
    renderScrubber();
    const event = createEvent.keyDown(slider(), { key });
    fireEvent(slider(), event);
    expect(event.defaultPrevented).toBe(false);
    expect(onSeek).not.toHaveBeenCalled();
  });
});
