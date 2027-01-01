import { act, renderHook } from "@testing-library/react";
import { useSongPlayback } from "./use-song-playback";

const mockShowToast = jest.fn();
jest.mock("@/components/toast-provider", () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

const fetchMock = jest.fn();

const ok = (body: object = {}) => ({ ok: true, status: 200, json: async () => body });
const fail = (status: number, body: object = {}) => ({
  ok: false,
  status,
  json: async () => body,
});
const started = (durationMs: number | null = 200_000, trackId = "t1") =>
  ok({ message: "ok", trackId, durationMs });

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const advance = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const urls = () => fetchMock.mock.calls.map((call) => String(call[0]).split("/").pop());
const bodyOf = (index: number) => JSON.parse(fetchMock.mock.calls[index][1].body);

const mounted: Array<() => void> = [];
function setup(songId = "song-1") {
  const hook = renderHook(() => useSongPlayback(songId));
  mounted.push(hook.unmount);
  return hook;
}
type Hook = ReturnType<typeof setup>;
const toggle = (hook: Hook) => act(() => hook.result.current.toggle());
const seek = (hook: Hook, ms: number) => act(() => hook.result.current.seek(ms));
const position = (hook: Hook) => hook.result.current.getPosition();

async function playing(durationMs: number | null = 200_000) {
  const hook = setup();
  fetchMock.mockResolvedValueOnce(started(durationMs));
  await toggle(hook);
  fetchMock.mockClear();
  return hook;
}

describe("useSongPlayback", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(ok());
    mockShowToast.mockReset();
    global.fetch = fetchMock;
  });

  afterEach(() => {
    mounted.splice(0).forEach((unmount) => unmount());
    jest.useRealTimers();
  });

  it("starts at 0 and stores the track and duration", async () => {
    const hook = setup();
    fetchMock.mockResolvedValueOnce(started());
    await toggle(hook);
    expect(bodyOf(0)).toEqual({ songId: "song-1", positionMs: 0 });
    expect(hook.result.current).toMatchObject({
      isPlaying: true,
      loading: false,
      durationMs: 200_000,
      trackId: "t1",
    });
  });

  it.each([
    ["no json method", { ok: true }],
    ["unparseable body", { ok: true, json: async () => JSON.parse("x") }],
    ["null duration", started(null)],
  ])("counts playback as started with %s", async (_name, response) => {
    const hook = setup();
    fetchMock.mockResolvedValueOnce(response);
    await toggle(hook);
    expect(hook.result.current.isPlaying).toBe(true);
    expect(hook.result.current.durationMs).toBeNull();
    await advance(10_000);
    expect(position(hook)).toBe(10_000);
    await seek(hook, 5);
    await advance(300);
    expect(urls()).toEqual(["start"]);
  });

  it("runs the clock while playing, clamped to the duration", async () => {
    const hook = await playing(5_000);
    await advance(2_000);
    expect(position(hook)).toBe(2_000);
    await advance(60_000);
    expect(position(hook)).toBe(5_000);
  });

  it("freezes on pause and resumes from there, rounded", async () => {
    const hook = await playing();
    await advance(12_345);
    const stop = deferred();
    fetchMock.mockReturnValueOnce(stop.promise);
    let done!: Promise<void>;
    act(() => {
      done = hook.result.current.toggle();
    });
    await advance(100);
    await act(async () => {
      stop.resolve(ok());
      await done;
    });
    await advance(5_000);
    expect(position(hook)).toBe(12_445);
    fetchMock.mockResolvedValueOnce(ok());
    await toggle(hook);
    expect(bodyOf(1)).toEqual({ songId: "song-1", positionMs: 12_445 });
    // A body without metadata keeps what we already knew.
    expect(hook.result.current.durationMs).toBe(200_000);
    expect(hook.result.current.trackId).toBe("t1");
  });

  it("restarts an ended song from 0", async () => {
    const hook = await playing(5_000);
    await advance(8_000);
    await toggle(hook);
    await toggle(hook);
    expect(bodyOf(1).positionMs).toBe(0);
  });

  it("ignores a second toggle while one is in flight", async () => {
    const hook = setup();
    await act(async () => {
      const first = hook.result.current.toggle();
      await hook.result.current.toggle();
      await first;
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["start", fail(500), "Failed to start playback."],
    ["start", fail(409, { detail: "No device" }), "No device"],
  ])("toasts a failed %s", async (_name, response, message) => {
    const hook = setup();
    fetchMock.mockResolvedValueOnce(response);
    await toggle(hook);
    expect(mockShowToast).toHaveBeenCalledWith(message, "error");
    expect(hook.result.current.isPlaying).toBe(false);
  });

  it("stays playing and toasts when stopping fails or throws", async () => {
    const hook = await playing();
    fetchMock.mockResolvedValueOnce(fail(500)).mockRejectedValueOnce(new Error("boom"));
    await toggle(hook);
    await toggle(hook);
    expect(mockShowToast.mock.calls.map((c) => c[0])).toEqual([
      "Failed to stop playback.",
      "An error occurred while toggling playback.",
    ]);
    expect(hook.result.current.isPlaying).toBe(true);
  });

  it("supersedes the previously playing card, freezing it", async () => {
    const first = await playing();
    await seek(first, 50_000);
    const second = setup("song-2");
    fetchMock.mockResolvedValueOnce(started());
    await toggle(second);
    await advance(3_000);
    expect(first.result.current.isPlaying).toBe(false);
    expect(position(first)).toBe(50_000);
    expect(second.result.current.isPlaying).toBe(true);
    // The first card's debounced seek was cancelled.
    expect(urls()).toEqual(["start"]);
    // And the first can take over again.
    await toggle(first);
    expect(second.result.current.isPlaying).toBe(false);
  });

  it("does not supersede when the other card fails to start", async () => {
    const first = await playing();
    const second = setup("song-2");
    fetchMock.mockResolvedValueOnce(fail(500));
    await toggle(second);
    expect(first.result.current.isPlaying).toBe(true);
  });

  it("still pauses the other card when this one unmounts before starting", async () => {
    const first = await playing();
    const second = setup("song-2");
    const start = deferred();
    fetchMock.mockReturnValueOnce(start.promise);
    let done!: Promise<void>;
    act(() => {
      done = second.result.current.toggle();
    });
    second.unmount();
    await act(async () => {
      start.resolve(started());
      await done;
    });
    expect(first.result.current.isPlaying).toBe(false);
  });

  it("forgets an unmounted active card", async () => {
    const first = await playing();
    first.unmount();
    const second = setup("song-2");
    await toggle(second);
    expect(second.result.current.isPlaying).toBe(true);
  });

  it.each([
    [-5_000, 0],
    [500_000, 199_000],
    [1_234.6, 1_235],
  ])("clamps a seek to %p as %p", async (asked, expected) => {
    const hook = await playing();
    await seek(hook, asked);
    expect(position(hook)).toBe(expected);
    await advance(250);
    expect(bodyOf(0)).toEqual({ trackId: "t1", positionMs: expected });
  });

  it("sends nothing for a paused scrub; the next play carries it", async () => {
    const hook = await playing();
    await toggle(hook);
    fetchMock.mockClear();
    await seek(hook, 60_000);
    await advance(1_000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(position(hook)).toBe(60_000);
    await toggle(hook);
    expect(bodyOf(0).positionMs).toBe(60_000);
  });

  it("debounces seeks to the last target", async () => {
    const hook = await playing();
    await seek(hook, 10_000);
    await advance(200);
    await seek(hook, 20_000);
    await advance(249);
    expect(fetchMock).not.toHaveBeenCalled();
    await advance(1);
    expect(urls()).toEqual(["seek"]);
    expect(bodyOf(0).positionMs).toBe(20_000);
  });

  it("serializes requests and sends only the latest pending target", async () => {
    const hook = await playing();
    const first = deferred();
    fetchMock.mockReturnValueOnce(first.promise);
    await seek(hook, 10_000);
    await advance(250);
    await seek(hook, 20_000);
    await advance(250);
    await seek(hook, 30_000);
    await advance(250);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve(ok()));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodyOf(1).positionMs).toBe(30_000);
    expect(position(hook)).toBe(30_000);
  });

  it("ignores a failure when a newer target is pending", async () => {
    const hook = await playing();
    const first = deferred();
    fetchMock.mockReturnValueOnce(first.promise);
    await seek(hook, 10_000);
    await advance(250);
    await seek(hook, 20_000);
    await act(async () => first.resolve(fail(500)));
    expect(mockShowToast).not.toHaveBeenCalled();
    expect(position(hook)).toBe(20_000);
    await advance(250);
    expect(bodyOf(1).positionMs).toBe(20_000);
  });

  it.each([
    [fail(502, { detail: "Upstream" }), "Upstream"],
    [fail(500), "Failed to change position."],
  ])("restores the running clock after a failed seek", async (response, message) => {
    const hook = await playing();
    await advance(1_000);
    fetchMock.mockResolvedValueOnce(response);
    await seek(hook, 90_000);
    await advance(250);
    expect(mockShowToast).toHaveBeenCalledWith(message, "error");
    expect(position(hook)).toBe(1_250);
    await advance(750);
    expect(position(hook)).toBe(2_000);
    expect(hook.result.current.isPlaying).toBe(true);
  });

  it("restores and toasts when the seek throws", async () => {
    const hook = await playing();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await seek(hook, 90_000);
    await advance(250);
    expect(mockShowToast).toHaveBeenCalledWith(
      "An error occurred while changing position.",
      "error"
    );
    expect(position(hook)).toBe(250);
  });

  it("ignores a thrown error when a newer target is pending", async () => {
    const hook = await playing();
    const first = deferred();
    fetchMock.mockReturnValueOnce(first.promise);
    await seek(hook, 10_000);
    await advance(250);
    await seek(hook, 20_000);
    await advance(250);
    await act(async () => first.reject(new Error("offline")));
    expect(mockShowToast).not.toHaveBeenCalled();
    expect(bodyOf(1).positionMs).toBe(20_000);
  });

  it("restores to the last confirmed seek, not the original start", async () => {
    const hook = await playing();
    await seek(hook, 40_000);
    await advance(250);
    fetchMock.mockResolvedValueOnce(fail(500));
    await seek(hook, 90_000);
    await advance(250);
    expect(position(hook)).toBe(40_250);
  });

  it("flips to paused on 409, keeping the asked position", async () => {
    const hook = await playing();
    fetchMock.mockResolvedValueOnce(fail(409, { detail: "Gone" }));
    await seek(hook, 90_000);
    await advance(2_000);
    expect(mockShowToast).toHaveBeenCalledWith("Gone", "error");
    expect(hook.result.current.isPlaying).toBe(false);
    expect(position(hook)).toBe(90_000);
  });

  it.each([
    ["pause", "resolve"],
    ["pause", "reject"],
    ["unmount", "resolve"],
    ["unmount", "reject"],
    ["supersede", "resolve"],
  ])("ignores an in-flight seek after %s (%s)", async (action, outcome) => {
    const hook = await playing();
    const inFlight = deferred();
    fetchMock.mockReturnValueOnce(inFlight.promise);
    await seek(hook, 10_000);
    await advance(250);
    await seek(hook, 20_000);
    await advance(250); // queued behind the first
    if (action === "pause") await toggle(hook);
    if (action === "unmount") hook.unmount();
    if (action === "supersede") await toggle(setup("song-2"));
    const calls = fetchMock.mock.calls.length;
    const frozen = position(hook);
    await act(async () => {
      if (outcome === "resolve") inFlight.resolve(fail(409));
      else inFlight.reject(new Error("late"));
    });
    await advance(1_000);
    expect(mockShowToast).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(calls);
    if (action !== "unmount") {
      expect(hook.result.current.isPlaying).toBe(false);
      expect(position(hook)).toBe(frozen);
    }
  });

  it("cancels a scheduled seek on unmount", async () => {
    const hook = await playing();
    await seek(hook, 10_000);
    hook.unmount();
    await advance(1_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("drops a scheduled seek when pausing, keeping it for the next play", async () => {
    const hook = await playing();
    await seek(hook, 10_000);
    await toggle(hook);
    await advance(1_000);
    expect(urls()).toEqual(["stop"]);
    expect(position(hook)).toBe(10_000);
  });

  it("does not send a seek made while stopping, and restores if the stop fails", async () => {
    const hook = await playing();
    const stop = deferred();
    fetchMock.mockReturnValueOnce(stop.promise);
    let done!: Promise<void>;
    act(() => {
      done = hook.result.current.toggle();
    });
    await seek(hook, 10_000);
    await act(async () => {
      stop.resolve(fail(500));
      await done;
    });
    await advance(1_000);
    expect(urls()).toEqual(["stop"]);
    expect(position(hook)).toBe(1_000);
  });

  it("applies a seek made while a resume is in flight", async () => {
    const hook = await playing();
    await toggle(hook);
    fetchMock.mockClear();
    const start = deferred();
    fetchMock.mockReturnValueOnce(start.promise);
    let done!: Promise<void>;
    act(() => {
      done = hook.result.current.toggle();
    });
    await seek(hook, 70_000);
    await act(async () => {
      start.resolve(started());
      await done;
    });
    expect(position(hook)).toBe(70_000);
    await advance(250);
    expect(urls()).toEqual(["start", "seek"]);
    expect(bodyOf(1).positionMs).toBe(70_000);
  });

  async function resumeBehindSeek() {
    const hook = await playing();
    const inFlight = deferred();
    fetchMock.mockReturnValueOnce(inFlight.promise);
    await seek(hook, 10_000);
    await advance(250);
    await toggle(hook); // pause
    let done!: Promise<void>;
    act(() => {
      done = hook.result.current.toggle(); // play
    });
    await advance(1_000);
    const settle = (finish: () => void) =>
      act(async () => {
        finish();
        await done;
      });
    return { hook, inFlight, settle };
  }

  it.each([
    ["succeeds", (d: ReturnType<typeof deferred>) => d.resolve(ok())],
    ["fails", (d: ReturnType<typeof deferred>) => d.resolve(fail(409))],
    ["rejects", (d: ReturnType<typeof deferred>) => d.reject(new Error("offline"))],
  ])("holds the start until an in-flight seek %s", async (_name, finish) => {
    const { hook, inFlight, settle } = await resumeBehindSeek();
    expect(urls()).toEqual(["seek", "stop"]);
    expect(hook.result.current.loading).toBe(true);
    await settle(() => finish(inFlight));
    expect(urls()).toEqual(["seek", "stop", "start"]);
    expect(bodyOf(2).positionMs).toBe(10_250);
    expect(hook.result.current.isPlaying).toBe(true);
    expect(position(hook)).toBe(10_250);
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it("carries through a seek made while the start is waiting", async () => {
    const { hook, inFlight, settle } = await resumeBehindSeek();
    await seek(hook, 70_000);
    await settle(() => inFlight.resolve(ok()));
    expect(position(hook)).toBe(70_000);
    await advance(250);
    expect(urls()).toEqual(["seek", "stop", "start", "seek"]);
    expect(bodyOf(3).positionMs).toBe(70_000);
  });

  it("does not send the start if unmounted while waiting", async () => {
    const { hook, inFlight, settle } = await resumeBehindSeek();
    hook.unmount();
    await settle(() => inFlight.resolve(ok()));
    expect(urls()).toEqual(["seek", "stop"]);
  });
});
