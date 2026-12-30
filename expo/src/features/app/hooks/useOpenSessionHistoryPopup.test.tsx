import { act, renderHook } from "@testing-library/react-native";

import { useOpenSessionHistoryPopup } from "./useOpenSessionHistoryPopup";

function options(hydrate: jest.Mock) {
  return {
    panelId: "drawer-popup",
    resolveContext: () => ({
      backendId: "codex",
      sessionId: "session-1",
      directory: "/workspace",
      directoryDisplayName: "workspace",
      sessionTitle: "Session",
      updatedAt: "",
      modelRef: "",
      reasoningEffort: "",
      contextUsedPct: null,
    }),
    hydrate,
    markRead: jest.fn(),
    presentPanel: jest.fn(),
    requestClose: jest.fn(),
    setCycleId: jest.fn(),
    setSourceRect: jest.fn(),
    setOrigin: jest.fn(),
    setHighlight: jest.fn(),
    showToast: jest.fn(),
    log: jest.fn(),
  };
}

test("requests the displayed popup to close when hydration fails", async () => {
  const currentOptions = options(jest.fn(async () => "failed" as const));
  const { result } = await renderHook(() => useOpenSessionHistoryPopup(currentOptions));

  await act(async () => {
    await result.current({ sessionId: "session-1", source: "all" });
  });

  expect(currentOptions.presentPanel).toHaveBeenCalledWith("drawer-popup");
  expect(currentOptions.requestClose).toHaveBeenCalledWith({ clearHighlight: true });
});

test("keeps a newly opened notification available for retry when history fails", async () => {
  const currentOptions = options(jest.fn(async () => "failed" as const));
  const { result } = await renderHook(() => useOpenSessionHistoryPopup(currentOptions));

  await act(async () => {
    expect(await result.current({ sessionId: "session-1", source: "notification" })).toBe(false);
  });

  expect(currentOptions.presentPanel).toHaveBeenCalledWith("drawer-popup");
  expect(currentOptions.requestClose).not.toHaveBeenCalled();
  expect(currentOptions.markRead).not.toHaveBeenCalled();
});

test("does not request a close when validation fails before presentation", async () => {
  const currentOptions = options(jest.fn());
  const { result } = await renderHook(() => useOpenSessionHistoryPopup(currentOptions));

  await act(async () => {
    await result.current({ sessionId: "", source: "all" });
  });

  expect(currentOptions.presentPanel).not.toHaveBeenCalled();
  expect(currentOptions.requestClose).not.toHaveBeenCalled();
});

test("deduplicates queued board taps, but refreshes a notification and opens again after dismissal", async () => {
  const currentOptions = options(jest.fn(async () => "applied" as const));
  const target = { backendId: "codex", sessionId: "session-1", source: "all", origin: "skia_board" } as const;
  const { result, rerender } = await renderHook((visible: boolean) => useOpenSessionHistoryPopup({
    ...currentOptions,
    visibleSnapshot: visible ? { backendId: target.backendId, selectedSessionId: target.sessionId } : null,
  }), { initialProps: false });

  const tap = result.current;
  await act(async () => { await Promise.all([tap(target), tap(target)]); });
  await rerender(true);
  await act(async () => { await tap(target); });
  expect(currentOptions.hydrate).toHaveBeenCalledTimes(1);
  await act(async () => {
    await result.current({ ...target, origin: "drawer", source: "notification" });
  });
  expect(currentOptions.setCycleId).toHaveBeenCalledTimes(1);
  expect(currentOptions.presentPanel).toHaveBeenCalledTimes(1);
  expect(currentOptions.hydrate).toHaveBeenCalledTimes(2);
  await rerender(false);
  await act(async () => { await tap(target); });
  expect(currentOptions.presentPanel).toHaveBeenCalledTimes(2);

  await act(async () => { await tap({ ...target, backendId: "claude" }); });
  expect(currentOptions.presentPanel).toHaveBeenCalledTimes(3);
});

test("keeps an already loaded popup open when a background refresh fails", async () => {
  const currentOptions = options(jest.fn(async () => "failed" as const));
  const { result } = await renderHook(() => useOpenSessionHistoryPopup({
    ...currentOptions, visibleSnapshot: { backendId: "codex", selectedSessionId: "session-1" },
  }));
  await act(async () => {
    expect(await result.current({ sessionId: "session-1", source: "notification" })).toBe(false);
  });
  expect(currentOptions.requestClose).not.toHaveBeenCalled();
  expect(currentOptions.markRead).not.toHaveBeenCalled();
  expect(currentOptions.showToast).toHaveBeenCalled();
});
