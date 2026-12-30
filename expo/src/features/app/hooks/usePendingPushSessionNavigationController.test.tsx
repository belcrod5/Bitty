import { act, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";
import { usePendingPushSessionNavigationController } from "./usePendingPushSessionNavigationController";
import { setPendingPushSessionTarget } from "../utils/pushApprovalNotifications";

describe("usePendingPushSessionNavigationController", () => {
  let onChange: (state: "active" | "background") => void;
  const originalState = AppState.currentState;
  const target = { backendId: "claude", sessionId: "session-abc", directory: "/repo" };

  beforeEach(() => {
    AppState.currentState = "active";
    jest.spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
      onChange = listener as typeof onChange;
      return { remove: jest.fn() } as ReturnType<typeof AppState.addEventListener>;
    });
  });

  afterEach(() => {
    AppState.currentState = originalState;
    jest.restoreAllMocks();
  });

  async function changeState(state: "active" | "background") {
    AppState.currentState = state;
    await act(async () => onChange(state));
  }

  async function renderController(open = jest.fn().mockResolvedValue(true), ready = true) {
    const closeDrawer = jest.fn();
    const rendered = await renderHook((settingsLoaded: boolean) => usePendingPushSessionNavigationController({
      settingsLoaded,
      normalizedLlmDirectoryForRequest: () => "/fallback",
      closeDrawer,
      openSessionHistoryPopup: open,
    }), { initialProps: ready });
    return { ...rendered, closeDrawer, open };
  }

  it("waits for cold-start settings and opens the notification once", async () => {
    setPendingPushSessionTarget(target);
    const { open, closeDrawer, rerender } = await renderController(undefined, false);
    expect(open).not.toHaveBeenCalled();
    await rerender(true);
    expect(closeDrawer).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith({ ...target, source: "notification", origin: "drawer" });
    await changeState("active");
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("waits for foreground and opens the most recent pending notification", async () => {
    AppState.currentState = "background";
    const { open } = await renderController();
    setPendingPushSessionTarget(target);
    setPendingPushSessionTarget({ sessionId: "warm" });
    expect(open).not.toHaveBeenCalled();
    await changeState("active");
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "warm", directory: "/fallback" }));
  });

  it("opens a newer tap immediately even if another backend is still loading the same native ID", async () => {
    let finish!: (opened: boolean) => void;
    const pending = new Promise<boolean>((resolve) => { finish = resolve; });
    const open = jest.fn().mockReturnValueOnce(pending).mockResolvedValue(true);
    await renderController(open);
    setPendingPushSessionTarget(target);
    setPendingPushSessionTarget({ ...target, backendId: "codex" });
    expect(open).toHaveBeenNthCalledWith(1, expect.objectContaining(target));
    expect(open).toHaveBeenNthCalledWith(2, expect.objectContaining({ ...target, backendId: "codex" }));
    await act(async () => finish(false));
    await changeState("active");
    expect(open).toHaveBeenCalledTimes(2);
  });

  it.each(["failed", "rejected"])("does not reopen a %s notification over another chat on resume", async (result) => {
    let visible = "";
    const open = jest.fn(async ({ sessionId }) => {
      visible = sessionId;
      if (result === "rejected") throw new Error("hydrate failed");
      return false;
    });
    const { rerender } = await renderController(open);
    await act(async () => setPendingPushSessionTarget(target));
    expect(open).toHaveBeenCalledTimes(1);
    visible = "manual";
    await rerender(true);
    await changeState("background");
    await changeState("active");
    expect(visible).toBe("manual");
    expect(open).toHaveBeenCalledTimes(1);
  });
});
