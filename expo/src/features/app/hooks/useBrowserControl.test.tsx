import { act, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";
import type { RunnerWsMessage } from "../../runnerWs/types";
import { useBrowserControl, type BrowserControlRequest } from "./useBrowserControl";
import { VoiceControl } from "../../appControl/voiceControl";
let mockUuidSequence = 0;
jest.mock("expo-crypto", () => ({ randomUUID: () => `00000000-0000-4000-8000-${String(++mockUuidSequence).padStart(12, "0")}` }));
const handlers = new Map<string, (message: RunnerWsMessage) => void>();
const listeners = new Set<() => void>();
const send = jest.fn();
const request = jest.fn(async (message) => ({ channel: "control", op: "browser.control.command.result", payload: { status: message.payload.action === "pause" ? "pending" : message.payload.action === "finish" ? "completed" : message.payload.action === "cancel" ? "cancelled" : "active" } }));
let connected = true, generation = 1, optionsGeneration = 1, scopeGeneration = 1;
const manager = { request, send, connect: jest.fn(async () => {}), getSnapshot: () => ({ url: "wss://example.com/runner-ws", connected, appState: AppState.currentState, clientInstanceId: "device", generation, connectionOptionsGeneration: optionsGeneration, connectionScopeGeneration: scopeGeneration }),
  subscribe: ({ op }: { op: string }, handler: (message: RunnerWsMessage) => void) => { handlers.set(op, handler); return () => handlers.delete(op); },
  subscribeSnapshot: (handler: () => void) => { listeners.add(handler); return () => listeners.delete(handler); },
} as unknown as RunnerWebSocketManager;
const original = AppState.currentState;
const card = (id = "one", chat = "chat"): BrowserControlRequest => ({ scope: "desktop", requestId: id, origin: "https://example.com", label: "Control", createdAt: "2026-11-26T00:00:00Z", status: "pending", target: { kind: "session", sessionRef: { backendId: "codex", nativeSessionId: chat }, cwd: "/repo" } });
const emit = (op: string, payload: unknown) => {
  if (["frame", "focus", "view_invalidated", "origin", "resolved"].includes(op) && payload && typeof payload === "object" && !("controlId" in payload)) {
    const controlId = request.mock.calls.filter(([message]) => message.payload.action === "start").at(-1)?.[0].payload.controlId;
    payload = { ...payload, controlId };
  }
  handlers.get(`browser.control.${op}`)?.({ channel: "control", op: `browser.control.${op}`, payload });
};
beforeEach(() => { AppState.currentState = "active"; connected = true; generation = 1; optionsGeneration = 1; scopeGeneration = 1; handlers.clear(); listeners.clear(); send.mockClear(); request.mockClear(); jest.spyOn(AppState, "addEventListener").mockImplementation(() => ({ remove: jest.fn() })); });
afterEach(() => { AppState.currentState = original; jest.restoreAllMocks(); });

test("Computer creates desktop metadata without chat context or starting capture, and departure cancels its viewer", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  request.mockImplementationOnce(async (message) => ({ channel: "control", op: "browser.control.desktop.request.result", payload: {
    ...card(message.payload.requestId), target: { kind: "computer" }, scope: "desktop", origin: "Mac全体",
  } }));
  let id = "";
  await act(async () => { id = await view.result.current.requestDesktop(); });
  expect(request).toHaveBeenCalledWith({ channel: "control", op: "browser.control.desktop.request", payload: { requestId: id } }, { timeoutMs: 10_000 });
  expect(request.mock.calls.some(([message]) => message.payload.action === "start")).toBe(false);
  expect(view.result.current.requests[0]).toMatchObject({ target: { kind: "computer" }, scope: "desktop", status: "pending" });
  const frames = jest.fn();
  const stop = view.result.current.watch(id, frames);
  await act(async () => view.result.current.command(id, "start"));
  await act(async () => emit("frame", { requestId: id, frameId: 1, data: "private pixels", width: 800, height: 600 }));
  expect(frames).toHaveBeenCalledWith(expect.objectContaining({ data: "private pixels" }));
  await act(async () => stop?.());
  expect(view.result.current.requests[0].status).toBe("cancelled");
  expect(send).toHaveBeenCalledWith({ channel: "control", op: "browser.control.command", payload: { requestId: id, action: "cancel" } });
  expect(frames).toHaveBeenLastCalledWith(null);
  await act(async () => emit("sync.result", { requests: [{ ...card(id), target: { kind: "computer" }, scope: "desktop" }] }));
  expect(view.result.current.requests[0].status).toBe("cancelled");
  expect(JSON.stringify(view.result.current.requests)).not.toContain("private");
  await view.unmount();
});

test("Computer backgrounding keeps its viewer, clears private data and automatically resumes", async () => {
  jest.useFakeTimers();
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", { ...card(), target: { kind: "computer" } }));
  const frames = jest.fn(), focus = jest.fn();
  view.result.current.watch("one", frames, focus);
  await act(async () => view.result.current.command("one", "start"));
  const firstControl = request.mock.calls.at(-1)![0].payload.controlId;
  const change = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1];
  await act(async () => { AppState.currentState = "background"; connected = false; listeners.forEach((listener) => listener()); change("background"); });
  expect(view.result.current.requests[0]).toMatchObject({ status: "pending", viewState: "reconnecting" });
  expect(frames).toHaveBeenLastCalledWith(null); expect(focus).toHaveBeenLastCalledWith(null);
  expect(send.mock.calls.some(([m]) => m.payload.action === "cancel")).toBe(false);
  await act(async () => { jest.advanceTimersByTime(4 * 60_000); view.result.current.input("one", { type: "text", text: "PRIVATE_BACKGROUND" }, 1); });
  expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(1);
  await act(async () => { AppState.currentState = "active"; connected = true; generation++; change("active"); listeners.forEach((listener) => listener()); });
  expect(view.result.current.requests[0]).toMatchObject({ status: "active", viewState: "reconnecting" });
  expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(2);
  expect(JSON.stringify(request.mock.calls)).not.toContain("PRIVATE_BACKGROUND");
  expect(request.mock.calls.at(-1)![0].payload.controlId).not.toBe(firstControl);
  await act(async () => view.result.current.ack("one", 1));
  expect(view.result.current.requests[0].viewState).toBeUndefined();
  await view.unmount(); jest.useRealTimers();
});

test.each([false, true])("background expires after five minutes even when JS timers were suspended: %s", async (suspended) => {
  jest.useFakeTimers();
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn());
  await act(async () => view.result.current.command("one", "start"));
  const change = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1];
  await act(async () => { AppState.currentState = "background"; change("background"); });
  await act(async () => {
    if (suspended) jest.setSystemTime(Date.now() + 5 * 60_000);
    else jest.advanceTimersByTime(5 * 60_000);
    AppState.currentState = "active"; change("active");
  });
  expect(view.result.current.requests[0].status).toBe("expired");
  expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(1);
  await act(async () => emit("sync.result", { requests: [card()] }));
  expect(view.result.current.requests[0]).toMatchObject({ status: "expired", canReopen: true });
  expect(send.mock.calls.filter(([message]) => message.payload.action === "finish")).toHaveLength(2);
  expect(send.mock.calls.some(([message]) => message.payload.action === "cancel")).toBe(false);
  await act(async () => view.result.current.command("one", "startRemote"));
  expect(request.mock.calls.at(-1)![0].payload).toMatchObject({ action: "startRemote", target: card().target });
  await view.unmount(); jest.useRealTimers();
});

test("idle inactive permission prompts retain capture and focus without forwarding input", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", { ...card(), target: { kind: "computer" } }));
  const frames = jest.fn(), focus = jest.fn(); view.result.current.watch("one", frames, focus);
  await act(async () => view.result.current.command("one", "start"));
  const change = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1];
  await act(async () => {
    AppState.currentState = "inactive"; change("inactive");
    emit("frame", { requestId: "one", frameId: 2, data: "PRIVATE_PIXELS", width: 800, height: 600 });
    emit("focus", { requestId: "one", editable: true, multiline: false, kind: "text", focusRevision: "field" });
    view.result.current.ack("one", 2);
    view.result.current.input("one", { type: "text", text: "PRIVATE_INACTIVE" }, 2);
  });
  expect(view.result.current.requests[0].status).toBe("active");
  expect(frames).toHaveBeenLastCalledWith(expect.objectContaining({ frameId: 2 }));
  expect(focus).toHaveBeenLastCalledWith(expect.objectContaining({ focusRevision: "field" }));
  expect(JSON.stringify(request.mock.calls)).not.toContain("PRIVATE_INACTIVE");
  expect(send.mock.calls.some(([m]) => ["pause", "cancel"].includes(m.payload.action))).toBe(false);
  await act(async () => { AppState.currentState = "active"; change("active"); });
  expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(1);
  await view.unmount();
});

test("inactive during mouse down pauses the held run and cannot replay queued up after foreground", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", { ...card(), target: { kind: "computer" } }));
  const focus = jest.fn(); view.result.current.watch("one", jest.fn(), focus);
  await act(async () => view.result.current.command("one", "start"));
  const controlId = request.mock.calls.at(-1)![0].payload.controlId;
  let resolveInput: (value: any) => void = () => {};
  request.mockImplementationOnce(() => new Promise((resolve) => { resolveInput = resolve; }));
  await act(async () => { void view.result.current.input("one", { type: "down", x: 0.5, y: 0.5 }, 1); void view.result.current.input("one", { type: "up", x: 0.5, y: 0.5 }, 1); });
  const change = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1];
  await act(async () => { AppState.currentState = "inactive"; change("inactive"); });
  expect(view.result.current.requests[0]).toMatchObject({ status: "pending", viewState: "reconnecting" });
  expect(focus).toHaveBeenLastCalledWith(null);
  expect(send).toHaveBeenCalledWith({ channel: "control", op: "browser.control.command", payload: { requestId: "one", controlId, action: "pause" } });
  await act(async () => { AppState.currentState = "active"; change("active"); resolveInput({ payload: { status: "active" } }); });
  expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(2);
  expect(request.mock.calls.filter(([m]) => m.payload.action === "input").map(([m]) => m.payload.input.type)).toEqual(["down"]);
  expect(request.mock.calls.at(-1)![0].payload.controlId).not.toBe(controlId);
  await view.unmount();
});

test("a scope change records why Computer recovery ends before clearing the old card", async () => {
  const diagnostic = jest.fn(); const view = await renderHook(() => useBrowserControl(manager, diagnostic));
  await act(async () => emit("request", { ...card(), target: { kind: "computer" } }));
  view.result.current.watch("one", jest.fn());
  await act(async () => view.result.current.command("one", "start")); diagnostic.mockClear();
  await act(async () => { optionsGeneration++; scopeGeneration++; listeners.forEach((listener) => listener()); });
  expect(diagnostic.mock.calls).toEqual([
    ["browser_control", { requestId: "one", phase: "scope_changed", status: "active", generation: 2 }],
    ["browser_control", { requestId: "one", phase: "recovery_suspended", status: "active", retry: false, resuming: false, attempts: 0 }],
  ]);
  expect(view.result.current.requests).toEqual([]);
  expect(send).toHaveBeenCalledWith({ channel: "control", op: "browser.control.command", payload: { requestId: "one", action: "cancel" } });
  expect(request.mock.calls.filter(([message]) => message.payload.action === "start")).toHaveLength(1);
  await view.unmount();
});

test("a rejected Computer reservation stays metadata-only and never opens another card", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  request.mockImplementationOnce(async (message) => ({ channel: "control", op: "browser.control.desktop.request.result", payload: { requestId: message.payload.requestId, status: "capacity_exceeded" } }));
  await act(async () => { await expect(view.result.current.requestDesktop()).rejects.toThrow("desktop_request_unavailable"); });
  expect(view.result.current.requests).toEqual([]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(send.mock.calls.at(-1)?.[0].payload.action).toBe("cancel");
  await view.unmount();
});

test.each([["desktop_control_busy", "desktop_control_busy"], ["PRIVATE_RAW_ERROR", "desktop_request_unavailable"]])("Computer metadata rejection preserves only the fixed %s code", async (failureCode, expected) => {
  const view = await renderHook(() => useBrowserControl(manager));
  request.mockImplementationOnce(async (message) => ({ channel: "control", op: "browser.control.desktop.request.result", payload: {
    requestId: message.payload.requestId, status: "request_unavailable", failureCode, private: "PRIVATE_RAW_ERROR",
  } }));
  await act(async () => { await expect(view.result.current.requestDesktop()).rejects.toThrow(expected); });
  expect(view.result.current.requests).toEqual([]);
  expect(request.mock.calls.some(([message]) => message.payload.action === "start")).toBe(false);
  await view.unmount();
});

test("a direct Open keeps its fixed busy failure without exposing server fields", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", { ...card(), target: { kind: "computer" }, scope: "desktop" }));
  view.result.current.watch("one", jest.fn());
  request.mockImplementationOnce(async () => ({ channel: "control", op: "browser.control.command.result", payload: { status: "failed", failureCode: "desktop_control_busy", private: "PRIVATE_RAW_ERROR" } }));
  await act(async () => view.result.current.command("one", "start"));
  expect(view.result.current.requests[0]).toMatchObject({ status: "failed", failureCode: "desktop_control_busy" });
  expect(JSON.stringify(view.result.current.requests)).not.toContain("PRIVATE");
  await view.unmount();
});

test("a Computer reply after background and foreground cannot reuse the old Open intent", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  let reply: () => void = () => {};
  request.mockImplementationOnce(async (message) => {
    await new Promise<void>((resolve) => { reply = resolve; });
    return { channel: "control", op: "browser.control.desktop.request.result", payload: {
      ...card(message.payload.requestId), target: { kind: "computer" }, scope: "desktop", origin: "Mac全体",
    } };
  });
  let pending: Promise<string>;
  await act(async () => { pending = view.result.current.requestDesktop(); await Promise.resolve(); });
  const change = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1];
  await act(async () => { AppState.currentState = "background"; change("background"); AppState.currentState = "active"; change("active"); });
  await act(async () => { reply(); await expect(pending!).rejects.toThrow("desktop_request_unavailable"); });
  expect(view.result.current.requests).toEqual([]);
  expect(request.mock.calls.some(([message]) => message.payload.action === "start")).toBe(false);
  expect(send.mock.calls.at(-1)?.[0].payload.action).toBe("cancel");
  await view.unmount();
});

test.each(["credentials", "newer"])("a late Computer reply cannot cross a %s intent", async (change) => {
  const view = await renderHook(() => useBrowserControl(manager));
  let reply: () => void = () => {};
  const direct = (id: string) => ({ ...card(id), target: { kind: "computer" as const }, scope: "desktop" as const });
  request.mockImplementationOnce(async (message) => {
    await new Promise<void>((resolve) => { reply = resolve; });
    return { channel: "control", op: "browser.control.desktop.request.result", payload: direct(message.payload.requestId) };
  });
  let old: Promise<string>;
  await act(async () => { old = view.result.current.requestDesktop(); await Promise.resolve(); });
  let latest: string | undefined;
  if (change === "credentials") {
    await act(async () => { optionsGeneration++; scopeGeneration++; listeners.forEach((listener) => listener()); });
  } else {
    request.mockImplementationOnce(async (message) => ({ channel: "control", op: "browser.control.desktop.request.result", payload: direct(message.payload.requestId) }));
    await act(async () => { latest = await view.result.current.requestDesktop(); });
  }
  await act(async () => { reply(); await expect(old!).rejects.toThrow("desktop_request_unavailable"); });
  expect(view.result.current.requests.map((entry) => entry.requestId)).toEqual(latest ? [latest] : []);
  expect(request.mock.calls.some(([message]) => message.payload.action === "start")).toBe(false);
  await view.unmount();
});

test("desktop scope and fixed setup failures survive commands and sync without accepting arbitrary fields", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", { ...card(), scope: "desktop", origin: "Mac全体", private: "PRIVATE" }));
  expect(view.result.current.requests[0].scope).toBe("desktop");
  const stop = view.result.current.watch("one", jest.fn());
  request.mockImplementationOnce(async () => ({ channel: "control", op: "browser.control.command.result", payload: { status: "failed", failureCode: "desktop_app_update_required", private: "PRIVATE" } }));
  await act(async () => view.result.current.command("one", "start"));
  expect(view.result.current.requests[0]).toMatchObject({ scope: "desktop", status: "failed", failureCode: "desktop_app_update_required" });
  await act(async () => {
    emit("sync.result", { requests: [{ ...card("two"), scope: "desktop", status: "failed", failureCode: "desktop_app_not_installed" },
      { ...card("three"), scope: "desktop", status: "failed", failureCode: "PRIVATE" }, { ...card("four"), scope: "desktop", status: "failed", failureCode: "desktop_display_unavailable" }, { ...card("invalid"), scope: "PRIVATE" }] });
  });
  expect(view.result.current.requests.find((entry) => entry.requestId === "two")?.failureCode).toBe("desktop_app_not_installed");
  expect(view.result.current.requests.find((entry) => entry.requestId === "three")?.failureCode).toBeUndefined();
  expect(view.result.current.requests.find((entry) => entry.requestId === "four")?.failureCode).toBe("desktop_display_unavailable");
  expect(view.result.current.requests.find((entry) => entry.requestId === "invalid")).toBeUndefined();
  expect(JSON.stringify(view.result.current.requests)).not.toContain("PRIVATE");
  await act(async () => stop?.()); await view.unmount();
});

test("cards are asynchronous; only the mounted viewer receives private frames and status remains metadata-only", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => { emit("request", card()); emit("request", card("two", "other-chat")); });
  expect(request).not.toHaveBeenCalled();
  const frames = jest.fn(); let stop: (() => void) | null = null;
  await act(async () => { stop = view.result.current.watch("one", frames); await view.result.current.command("one", "start"); });
  await act(async () => emit("frame", { requestId: "one", frameId: 1, data: "PRIVATE_IMAGE", width: 800, height: 600 }));
  expect(frames).toHaveBeenCalledWith({ frameId: 1, data: "PRIVATE_IMAGE", width: 800, height: 600 });
  expect(JSON.stringify(view.result.current.requests)).not.toContain("PRIVATE");
  await act(async () => view.result.current.input("one", { type: "text", text: "日本語 PRIVATE" }, 1));
  expect(request).toHaveBeenLastCalledWith({ channel: "control", op: "browser.control.command", payload: { requestId: "one", controlId: expect.any(String), action: "input", frameId: 1, sequence: 1, input: { type: "text", text: "日本語 PRIVATE" } } }, { timeoutMs: 10_000 });
  await act(async () => { stop?.(); });
  expect(frames).toHaveBeenLastCalledWith(null); expect(view.result.current.requests.map((r) => r.status)).toEqual(["pending", "pending"]);
  await view.unmount();
});

test("high-rate gestures coalesce without losing down/up or typing order", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn()); await act(async () => view.result.current.command("one", "start"));
  let release: (() => void) | undefined;
  request.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { release = resolve; }); return { channel: "control", op: "browser.control.command.result", payload: { status: "active" } }; });
  let done: Promise<void> | undefined;
  await act(async () => {
    view.result.current.input("one", { type: "down", x: 0, y: 0 }, 1);
    for (let i = 1; i <= 120; i++) view.result.current.input("one", { type: "move", x: i / 120, y: 0.5 }, 1);
    view.result.current.input("one", { type: "up", x: 1, y: 0.5 }, 1);
    done = view.result.current.input("one", { type: "text", text: "after drag" }, 1);
  });
  await act(async () => { release?.(); await done; });
  const inputs = request.mock.calls.filter(([m]) => m.payload.action === "input").map(([m]) => m.payload.input);
  expect(inputs).toEqual([{ type: "down", x: 0, y: 0 }, { type: "move", x: 1, y: 0.5 }, { type: "up", x: 1, y: 0.5 }, { type: "text", text: "after drag" }]);
  await view.unmount();
});

test("only one view owns a card; navigation invalidates input and departure drops unsent input", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  const frames = jest.fn(); const stop = view.result.current.watch("one", frames); expect(view.result.current.watch("one", jest.fn())).toBeNull();
  await act(async () => view.result.current.command("one", "start"));
  await act(async () => emit("view_invalidated", { requestId: "one" })); expect(frames).toHaveBeenLastCalledWith(null);
  await act(async () => view.result.current.ack("one", 2));
  let release: (() => void) | undefined;
  request.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { release = resolve; }); return { channel: "control", op: "browser.control.command.result", payload: { status: "active" } }; });
  await act(async () => { view.result.current.input("one", { type: "text", text: "already sent" }, 1); view.result.current.input("one", { type: "text", text: "must discard" }, 1); stop?.(); });
  await act(async () => { release?.(); });
  expect(JSON.stringify(request.mock.calls)).not.toContain("must discard");
  expect(view.result.current.requests[0].status).toBe("pending"); await view.unmount();
});

test("agent cancellation without a control ID clears the viewer and discards queued input before replacement", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  const frames = jest.fn(), focus = jest.fn(); view.result.current.watch("one", frames, focus);
  await act(async () => view.result.current.command("one", "start"));
  await act(async () => {
    emit("frame", { requestId: "one", frameId: 1, data: "PRIVATE_IMAGE", width: 800, height: 600 });
    emit("focus", { requestId: "one", editable: true, multiline: false, kind: "text", focusRevision: "focus-one" });
  });
  expect(view.result.current.typingRequestId).toBe("one");
  let release: (() => void) | undefined, input: Promise<void> | undefined;
  request.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { release = resolve; }); return { payload: { status: "active" } } as never; });
  await act(async () => {
    input = view.result.current.input("one", { type: "text", text: "PRIVATE_SENT" }, 1);
    view.result.current.input("one", { type: "text", text: "PRIVATE_UNSENT" }, 1);
    handlers.get("browser.control.resolved")?.({ channel: "control", op: "browser.control.resolved", payload: { requestId: "one", status: "cancelled" } });
    emit("request", { ...card("replacement"), inputStatusUnknown: true });
  });
  expect(frames).toHaveBeenLastCalledWith(null); expect(focus).toHaveBeenLastCalledWith(null);
  expect(view.result.current.typingRequestId).toBeNull();
  await act(async () => { release?.(); await input; emit("frame", { requestId: "one", frameId: 2, data: "PRIVATE_LATE", width: 800, height: 600 }); await view.result.current.command("one", "start"); });
  expect(frames).toHaveBeenLastCalledWith(null);
  expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(1);
  expect(JSON.stringify(request.mock.calls)).not.toContain("PRIVATE_UNSENT");
  expect(view.result.current.requests).toMatchObject([{ requestId: "one", status: "cancelled" }, { requestId: "replacement", status: "pending", inputStatusUnknown: true }]);
  expect(JSON.stringify(view.result.current.requests)).not.toContain("PRIVATE");
  await view.unmount();
});

test("background/disconnect clear images, preserve cards and never forward text through ordinary chat", async () => {
  const spy = jest.spyOn(AppState, "addEventListener"); spy.mockClear();
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => { emit("request", card()); emit("request", card("two")); });
  const frames = jest.fn(); view.result.current.watch("one", frames); await act(async () => view.result.current.command("one", "start"));
  await act(async () => { AppState.currentState = "background"; spy.mock.calls[0][1]("background"); });
  expect(frames).toHaveBeenLastCalledWith(null); expect(view.result.current.requests.map((r) => r.status)).toEqual(["pending", "pending"]);
  expect(send.mock.calls.every(([m]) => ["browser.control.command", "browser.control.sync"].includes(m.op))).toBe(true);
  await view.unmount(); spy.mockRestore();
});

test("input failure pauses without replay and retains only fixed uncertainty metadata", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  const frames = jest.fn(); view.result.current.watch("one", frames); await act(async () => view.result.current.command("one", "start"));
  request.mockRejectedValueOnce(new Error("PRIVATE_RAW_ERROR")); await act(async () => view.result.current.input("one", { type: "text", text: "PRIVATE" }, 1));
  expect(send).toHaveBeenCalledWith({ channel: "control", op: "browser.control.command", payload: { requestId: "one", controlId: expect.any(String), action: "pause" } });
  expect(view.result.current.requests[0]).toMatchObject({ status: "pending", inputStatusUnknown: true });
  expect(frames).toHaveBeenLastCalledWith(null); expect(JSON.stringify(view.result.current.requests)).not.toContain("PRIVATE");
  await view.unmount();
});

test("stale text receives a fixed user notice while pointer drops stay silent and status stays active", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn()); await act(async () => view.result.current.command("one", "start"));
  request.mockResolvedValueOnce({ channel: "control", op: "browser.control.command.result", payload: { status: "active", inputStatus: "not_applied" } } as never);
  await act(async () => view.result.current.input("one", { type: "text", text: "PRIVATE_STALE" }, 1));
  expect(view.result.current.requests[0]).toMatchObject({ status: "active", inputNotApplied: true });
  expect(JSON.stringify(view.result.current.requests)).not.toContain("PRIVATE"); expect(send.mock.calls.filter(([message]) => message.op === "browser.control.command")).toHaveLength(0);
  await view.unmount();
});
test("an absent frame pauses safely while diagnostics contain only fixed phases and request ID", async () => {
  jest.useFakeTimers(); const diagnostic = jest.fn();
  const view = await renderHook(() => useBrowserControl(manager, diagnostic)); await act(async () => emit("request", card()));
  const frames = jest.fn(); view.result.current.watch("one", frames); await act(async () => view.result.current.command("one", "start"));
  await act(async () => { jest.advanceTimersByTime(15_000); });
  expect(view.result.current.requests[0].status).toBe("pending"); expect(frames).toHaveBeenLastCalledWith(null);
  expect(send).toHaveBeenCalledWith({ channel: "control", op: "browser.control.command", payload: { requestId: "one", controlId: expect.any(String), action: "pause" } });
  expect(diagnostic.mock.calls).toEqual([["browser_control", { requestId: "one", phase: "start" }], ["browser_control", { requestId: "one", phase: "frame_timeout" }],
    ["browser_control", { requestId: "one", phase: "recovery_suspended", status: "active", retry: true, resuming: true, attempts: 0 }]]);
  await view.unmount(); jest.useRealTimers();
});

test("gesture diagnostics project only fixed metadata and bound native numbers", async () => {
  const diagnostic = jest.fn(); const view = await renderHook(() => useBrowserControl(manager, diagnostic));
  view.result.current.diagnose("one", "long_press_active", {
    reason: "accepted", state: 99, durationMs: -1, pointers: Infinity, sequence: 1e12, success: true,
    attempts: 99, generation: Infinity, status: "PRIVATE_STATUS", retry: "PRIVATE_RETRY", resuming: true,
    x: 0.123456789, text: "PRIVATE_TEXT", url: "https://PRIVATE_URL", event: { private: "PRIVATE_EVENT" },
  } as never);
  view.result.current.diagnose("one", "long_press_end", { reason: "PRIVATE_REASON", state: NaN, ready: "PRIVATE_READY", status: "cancelled", retry: false, generation: 1e12 } as never);
  view.result.current.diagnose("one", "PRIVATE_PHASE" as never);
  expect(diagnostic.mock.calls).toEqual([
    ["browser_control", { requestId: "one", phase: "long_press_active", reason: "accepted", state: 5, durationMs: 0, sequence: 1_000_000_000, success: true, attempts: 3, resuming: true }],
    ["browser_control", { requestId: "one", phase: "long_press_end", status: "cancelled", retry: false, generation: 1_000_000_000 }],
  ]);
  expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/PRIVATE|0\.123456789/);
  await view.unmount();
});

test.each([
  [{ status: "active" }, "contextmenu_acknowledged", undefined],
  [{ status: "active", inputStatus: "not_applied" }, "contextmenu_not_applied", "not_applied"],
  [{ status: "active", inputStatusUnknown: true }, "contextmenu_unknown", "input_unknown"],
  [{ status: "PRIVATE_STATUS", inputStatus: "PRIVATE_INPUT_STATUS" }, "contextmenu_unknown", "unknown_status"],
] as const)("context-menu diagnostics classify a reply without private input or server fields: %s", async (payload, phase, reason) => {
  const diagnostic = jest.fn(); const view = await renderHook(() => useBrowserControl(manager, diagnostic));
  await act(async () => emit("request", card())); view.result.current.watch("one", jest.fn());
  await act(async () => view.result.current.command("one", "start")); diagnostic.mockClear();
  request.mockResolvedValueOnce({ payload: { ...payload, private: "PRIVATE_SERVER_VALUE" } } as never);
  await act(async () => view.result.current.input("one", { type: "contextmenu", x: 0.123456789, y: 0.987654321 }, 1));
  expect(diagnostic.mock.calls).toEqual([
    ["browser_control", { requestId: "one", phase: "contextmenu_queued" }],
    ["browser_control", { requestId: "one", phase: "contextmenu_sent", sequence: 1 }],
    ["browser_control", { requestId: "one", phase, sequence: 1, ...(reason ? { reason } : {}) }],
  ]);
  expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/PRIVATE|0\.123456789|0\.987654321/);
  await view.unmount();
});

test.each(["invalidate", "pause", "terminal"] as const)("queued context-menu diagnostics identify cancellation before sending on %s", async (end) => {
  const diagnostic = jest.fn(); const view = await renderHook(() => useBrowserControl(manager, diagnostic));
  await act(async () => emit("request", card())); view.result.current.watch("one", jest.fn());
  await act(async () => view.result.current.command("one", "start")); diagnostic.mockClear();
  let reply: ((value: unknown) => void) | undefined;
  request.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve as (value: unknown) => void; }));
  let pending: Promise<void> | undefined;
  await act(async () => {
    pending = view.result.current.input("one", { type: "move", x: 0.5, y: 0.5 }, 1);
    view.result.current.input("one", { type: "contextmenu", x: 0.5, y: 0.5 }, 1);
    if (end === "invalidate") emit("view_invalidated", { requestId: "one" });
    if (end === "pause") await view.result.current.command("one", "pause");
    if (end === "terminal") emit("resolved", { requestId: "one", status: "cancelled" });
  });
  await act(async () => { reply?.({ payload: { status: "active" } }); await pending; });
  expect(diagnostic.mock.calls.filter(([, payload]) => payload.phase.startsWith("contextmenu_"))).toEqual([
    ["browser_control", { requestId: "one", phase: "contextmenu_queued" }],
    ["browser_control", { requestId: "one", phase: "contextmenu_discarded", reason: end === "invalidate" ? "view_invalidated" : end === "pause" ? "suspended" : "terminal" }],
  ]);
  expect(request.mock.calls.filter(([message]) => message.payload.input?.type === "contextmenu")).toEqual([]);
  await view.unmount();
});

test("a context-menu reply after losing control remains uncertain instead of being acknowledged", async () => {
  const diagnostic = jest.fn(); const view = await renderHook(() => useBrowserControl(manager, diagnostic));
  await act(async () => emit("request", card())); view.result.current.watch("one", jest.fn());
  await act(async () => view.result.current.command("one", "start")); diagnostic.mockClear();
  let reply: ((value: unknown) => void) | undefined;
  request.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve as (value: unknown) => void; }));
  let pending: Promise<void> | undefined;
  await act(async () => { pending = view.result.current.input("one", { type: "contextmenu", x: 0.5, y: 0.5 }, 1); });
  await act(async () => view.result.current.command("one", "pause"));
  await act(async () => { reply?.({ payload: { status: "active" } }); await pending; });
  expect(diagnostic).toHaveBeenLastCalledWith("browser_control", { requestId: "one", phase: "contextmenu_unknown", reason: "control_changed", sequence: 1 });
  expect(diagnostic.mock.calls.some(([, payload]) => payload.phase === "contextmenu_acknowledged")).toBe(false);
  await view.unmount();
});

test.each(["PRIVATE_REQUEST_FAILURE", "runner_ws_request_timeout: PRIVATE_REQUEST_ID"])("diagnostic sink failures cannot change input ordering or recovery from %s", async (failure) => {
  const diagnostic = jest.fn(() => { throw new Error("PRIVATE_LOG_FAILURE"); });
  const view = await renderHook(() => useBrowserControl(manager, diagnostic));
  await act(async () => emit("request", card())); view.result.current.watch("one", jest.fn());
  await act(async () => view.result.current.command("one", "start"));
  await act(async () => {
    view.result.current.input("one", { type: "down", x: 0.5, y: 0.5 }, 1);
    view.result.current.input("one", { type: "contextmenu", x: 0.5, y: 0.5 }, 1);
    await view.result.current.input("one", { type: "up", x: 0.5, y: 0.5 }, 1);
  });
  expect(request.mock.calls.filter(([message]) => message.payload.action === "input").map(([message]) => message.payload.input.type)).toEqual(["down", "contextmenu", "up"]);
  expect(view.result.current.requests[0].status).toBe("active");
  request.mockRejectedValueOnce(new Error(failure));
  await act(async () => view.result.current.input("one", { type: "contextmenu", x: 0.5, y: 0.5 }, 1));
  expect(view.result.current.requests[0].status).toBe("pending");
  expect(diagnostic).toHaveBeenCalledWith("browser_control", { requestId: "one", phase: "contextmenu_failed", reason: "request_failed", sequence: 4 });
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain("PRIVATE");
  await view.unmount();
});

test("ordinary mouse movement, typing and keys do not produce input diagnostic records", async () => {
  const diagnostic = jest.fn(); const view = await renderHook(() => useBrowserControl(manager, diagnostic));
  await act(async () => emit("request", card())); view.result.current.watch("one", jest.fn());
  await act(async () => view.result.current.command("one", "start")); diagnostic.mockClear();
  await act(async () => {
    view.result.current.input("one", { type: "down", x: 0.123456789, y: 0.5 }, 1);
    view.result.current.input("one", { type: "move", x: 0.123456789, y: 0.5 }, 1);
    view.result.current.input("one", { type: "text", text: "PRIVATE_TEXT" }, 1);
    view.result.current.input("one", { type: "key", key: "PRIVATE_KEY" }, 1);
    await view.result.current.input("one", { type: "up", x: 0.123456789, y: 0.5 }, 1);
  });
  expect(diagnostic).not.toHaveBeenCalled();
  expect(request.mock.calls.filter(([message]) => message.payload.action === "input")).toHaveLength(5);
  await view.unmount();
});
test("first receipt and rendering are logged once without private content, and stop the missing-frame timer", async () => {
  jest.useFakeTimers(); const diagnostic = jest.fn();
  const view = await renderHook(() => useBrowserControl(manager, diagnostic)); await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn()); await act(async () => view.result.current.command("one", "start"));
  await act(async () => {
    emit("frame", { requestId: "one", frameId: 1, data: "PRIVATE_FRAME", width: 800, height: 600 });
    view.result.current.ack("one", 1);
    emit("frame", { requestId: "one", frameId: 2, data: "PRIVATE_FRAME_2", width: 800, height: 600 });
    view.result.current.ack("one", 2); jest.advanceTimersByTime(20_000);
  });
  expect(view.result.current.requests[0].status).toBe("active"); expect(diagnostic.mock.calls.map(([, payload]) => payload.phase)).toEqual(["start", "frame_received", "frame_rendered"]);
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain("PRIVATE");
  await act(async () => view.result.current.failDisplay("one", "render_failed"));
  expect(view.result.current.requests[0].status).toBe("failed"); expect(diagnostic).toHaveBeenLastCalledWith("browser_control", { requestId: "one", phase: "render_failed" });
  await view.unmount(); jest.useRealTimers();
});
test("close/reopen and late start responses cannot revive the previous viewer", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  const stop = view.result.current.watch("one", jest.fn()); let resolveStart: ((response: unknown) => void) | undefined; let starting: Promise<void> | undefined;
  request.mockImplementationOnce(() => new Promise((resolve) => { resolveStart = resolve as (response: unknown) => void; }));
  await act(async () => { starting = view.result.current.command("one", "start"); });
  await act(async () => stop?.());
  expect(view.result.current.requests[0].status).toBe("pending");
  await act(async () => { resolveStart?.({ payload: { status: "active" } }); await starting; });
  expect(view.result.current.requests[0].status).toBe("pending");
  view.result.current.watch("one", jest.fn()); await act(async () => view.result.current.command("one", "start"));
  expect(view.result.current.requests[0].status).toBe("active"); await view.unmount();
});
test("effect setup/cleanup/setup discards an unstarted viewer without sending its delayed start", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  await act(async () => {
    const stop = view.result.current.watch("one", jest.fn()); const first = view.result.current.command("one", "start");
    stop?.(); view.result.current.watch("one", jest.fn()); await view.result.current.command("one", "start"); await first;
  });
  expect(request.mock.calls.filter(([message]) => message.payload.action === "start")).toHaveLength(1);
  expect(view.result.current.requests[0].status).toBe("active"); await view.unmount();
});
test("a display failure after an action preserves uncertainty and sends cancellation once", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn()); await act(async () => view.result.current.command("one", "start"));
  await act(async () => view.result.current.input("one", { type: "key", key: "Enter" }, 1));
  await act(async () => view.result.current.failDisplay("one", "render_failed"));
  expect(view.result.current.requests[0].status).toBe("control_status_unknown");
  expect(send.mock.calls.filter(([message]) => message.payload.action === "cancel")).toHaveLength(1); await view.unmount();
});

test("late pending metadata cannot replace a run opened after the sync snapshot", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  const frames = jest.fn(); view.result.current.watch("one", frames); await act(async () => view.result.current.command("one", "start"));
  await act(async () => { emit("sync.result", { requests: [card()] }); emit("request", card()); });
  expect(view.result.current.requests[0].status).toBe("active"); expect(frames).not.toHaveBeenCalled();
  await act(async () => emit("frame", { requestId: "one", frameId: 1, data: "PRIVATE_FRAME", width: 800, height: 600 }));
  expect(frames).toHaveBeenLastCalledWith({ frameId: 1, data: "PRIVATE_FRAME", width: 800, height: 600 }); await view.unmount();
});
test("recovering metadata from a half-open old socket never recovers its private run", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("sync.result", { requests: [{ ...card(), status: "active" }] }));
  expect(view.result.current.requests[0].status).toBe("pending"); expect(request).not.toHaveBeenCalled();
  expect(JSON.stringify(view.result.current.requests)).not.toContain("controlId"); await view.unmount();
});
test("Open waits for connection without letting a reconnect snapshot close its viewer", async () => {
  connected = false; let ready: (() => void) | undefined;
  (manager.connect as jest.Mock).mockImplementationOnce(() => new Promise<void>((resolve) => { ready = resolve; }));
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  const frames = jest.fn(); view.result.current.watch("one", frames); let opening: Promise<void> | undefined;
  await act(async () => { opening = view.result.current.command("one", "start"); }); expect(view.result.current.requests[0].status).toBe("starting");
  await act(async () => { connected = true; generation++; listeners.forEach((listener) => listener()); emit("sync.result", { requests: [card()] }); ready?.(); await opening; });
  expect(view.result.current.requests[0].status).toBe("active"); expect(frames).not.toHaveBeenCalled(); await view.unmount();
});
test("network loss clears focus and queued input; explicit reopen ignores the old response and frame", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  const frames = jest.fn(), focus = jest.fn(); const stop = view.result.current.watch("one", frames, focus);
  await act(async () => view.result.current.command("one", "start"));
  const oldControlId = request.mock.calls.at(-1)?.[0].payload.controlId;
  let resolveInput: ((value: unknown) => void) | undefined;
  request.mockImplementationOnce(() => new Promise((resolve) => { resolveInput = resolve as (response: unknown) => void; }));
  let input: Promise<void> | undefined;
  await act(async () => { input = view.result.current.input("one", { type: "text", text: "already-sent" }, 1); view.result.current.input("one", { type: "text", text: "PRIVATE_UNSENT" }, 1); });
  await act(async () => { connected = false; listeners.forEach((listener) => listener()); });
  expect(frames).toHaveBeenLastCalledWith(null); expect(focus).toHaveBeenLastCalledWith(null);
  expect(view.result.current.requests[0]).toMatchObject({ status: "pending", inputStatusUnknown: true });
  await act(async () => { stop?.(); connected = true; generation++; listeners.forEach((listener) => listener()); emit("sync.result", { requests: [card()] }); });
  const newFrames = jest.fn(); view.result.current.watch("one", newFrames, jest.fn()); await act(async () => view.result.current.command("one", "start"));
  const newControlId = request.mock.calls.at(-1)?.[0].payload.controlId; expect(newControlId).not.toBe(oldControlId);
  await act(async () => { resolveInput?.({ payload: { status: "active" } }); await input;
    emit("frame", { requestId: "one", controlId: oldControlId, frameId: 1, data: "PRIVATE_OLD", width: 800, height: 600 });
    emit("resolved", { requestId: "one", controlId: oldControlId, status: "pending" }); });
  expect(newFrames).not.toHaveBeenCalled(); expect(view.result.current.requests[0].status).toBe("active");
  expect(JSON.stringify(request.mock.calls)).not.toContain("PRIVATE_UNSENT"); expect(JSON.stringify(view.result.current.requests)).not.toContain("PRIVATE"); await view.unmount();
});
test("focus metadata is bounded, private to the viewer, and invalidated with its frame", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  const focus = jest.fn(); view.result.current.watch("one", jest.fn(), focus); await act(async () => view.result.current.command("one", "start"));
  const meta = { editable: true, multiline: false, kind: "text", focusRevision: "focus-one" };
  await act(async () => emit("focus", { requestId: "one", ...meta, value: "PRIVATE_VALUE" })); expect(focus).toHaveBeenLastCalledWith(meta);
  expect(JSON.stringify(view.result.current.requests)).not.toContain("focus"); expect(JSON.stringify(focus.mock.calls)).not.toContain("PRIVATE_VALUE");
  const count = focus.mock.calls.length;
  await act(async () => { emit("focus", { requestId: "one", ...meta, focusRevision: "x".repeat(129) }); emit("focus", { requestId: "one", controlId: "old-control", ...meta }); });
  expect(focus).toHaveBeenCalledTimes(count); await act(async () => emit("view_invalidated", { requestId: "one" })); expect(focus).toHaveBeenLastCalledWith(null); await view.unmount();
});

test.each(["blur", "invalidate", "stop", "pause", "disconnect", "finish", "background"] as const)("browser typing is ephemeral and clears on %s", async (end) => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  const stop = view.result.current.watch("one", jest.fn(), jest.fn()); await act(async () => view.result.current.command("one", "start"));
  const meta = { requestId: "one", editable: true, multiline: false, kind: "text", focusRevision: "focus-one" };
  await act(async () => emit("focus", { ...meta, value: "PRIVATE_VALUE" }));
  expect(view.result.current.typingRequestId).toBe("one");
  expect(JSON.stringify(view.result.current.requests)).not.toMatch(/focus|PRIVATE/);
  await act(async () => {
    if (end === "blur") emit("focus", { ...meta, editable: false });
    if (end === "invalidate") emit("view_invalidated", { requestId: "one" });
    if (end === "stop") stop?.();
    if (end === "pause" || end === "finish") await view.result.current.command("one", end);
    if (end === "disconnect") { connected = false; listeners.forEach((listener) => listener()); }
    if (end === "background") { AppState.currentState = "background"; (AppState.addEventListener as jest.Mock).mock.calls.at(-1)[1]("background"); }
  });
  expect(view.result.current.typingRequestId).toBeNull();
  await view.unmount();
});

test("an unrelated viewer blur or pause cannot restore the currently typing chat's composer", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => { emit("request", card()); emit("request", card("two", "other")); });
  view.result.current.watch("one", jest.fn(), jest.fn()); view.result.current.watch("two", jest.fn(), jest.fn());
  await act(async () => view.result.current.command("one", "start"));
  const firstControl = request.mock.calls.at(-1)?.[0].payload.controlId;
  await act(async () => view.result.current.command("two", "start"));
  const secondControl = request.mock.calls.at(-1)?.[0].payload.controlId;
  const meta = { editable: true, multiline: false, kind: "text", focusRevision: "focus" };
  await act(async () => emit("focus", { ...meta, requestId: "two", controlId: secondControl }));
  await act(async () => { emit("focus", { ...meta, requestId: "one", controlId: firstControl, editable: false }); await view.result.current.command("one", "pause"); });
  expect(view.result.current.typingRequestId).toBe("two");
  await view.unmount();
});
test("completion waits for submitted input and its own response before ending ownership", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card())); view.result.current.watch("one", jest.fn());
  await act(async () => view.result.current.command("one", "start"));
  let resolveInput: ((response: unknown) => void) | undefined, resolveFinish: ((response: unknown) => void) | undefined;
  request.mockImplementationOnce(() => new Promise((resolve) => { resolveInput = resolve as (response: unknown) => void; }));
  request.mockImplementationOnce(() => new Promise((resolve) => { resolveFinish = resolve as (response: unknown) => void; }));
  let finishing: Promise<void> | undefined;
  await act(async () => { view.result.current.input("one", { type: "key", key: "Enter" }, 1); finishing = view.result.current.command("one", "finish"); });
  expect(request.mock.calls.filter(([message]) => message.payload.action === "finish")).toHaveLength(0);
  await act(async () => { resolveInput?.({ payload: { status: "active" } }); });
  expect(request.mock.calls.filter(([message]) => message.payload.action === "finish")).toHaveLength(1); expect(view.result.current.requests[0].status).toBe("active");
  await act(async () => { resolveFinish?.({ payload: { status: "completed" } }); await finishing; });
  expect(view.result.current.requests[0].status).toBe("completed"); await view.unmount();
});


test("a duplicate start cannot cancel the first connection attempt", async () => {
  let connect: (() => void) | undefined;
  jest.spyOn(manager, "connect").mockImplementationOnce(async () => { await new Promise<void>((resolve) => { connect = resolve; }); });
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn());
  let first: Promise<void> | undefined;
  await act(async () => { first = view.result.current.command("one", "start"); });
  expect(view.result.current.requests[0].status).toBe("starting");
  await act(async () => { await view.result.current.command("one", "start"); });
  await act(async () => { connect?.(); await first; });
  expect(request.mock.calls.filter(([message]) => message.payload.action === "start")).toHaveLength(1);
  expect(view.result.current.requests[0].status).toBe("active");
  await view.unmount();
});

test("navigation keeps viewer pixels, blocks stale input, and clears loading only on rendering", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  const frames = jest.fn(), invalidate = jest.fn(); view.result.current.watch("one", frames, jest.fn(), invalidate);
  await act(async () => view.result.current.command("one", "start"));
  await act(async () => emit("frame", { requestId: "one", frameId: 1, data: "PRIVATE_IMAGE", width: 800, height: 600 }));
  await act(async () => { emit("view_invalidated", { requestId: "one" }); view.result.current.input("one", { type: "text", text: "PRIVATE_UNSENT" }, 1); });
  expect(invalidate).toHaveBeenCalledTimes(1); expect(frames).not.toHaveBeenCalledWith(null);
  expect(view.result.current.requests[0].viewState).toBe("loading"); expect(JSON.stringify(request.mock.calls)).not.toContain("PRIVATE_UNSENT");
  await act(async () => emit("frame", { requestId: "one", frameId: 2, data: "PRIVATE_NEW", width: 800, height: 600 }));
  expect(view.result.current.requests[0].viewState).toBe("loading");
  await act(async () => view.result.current.ack("one", 2)); expect(view.result.current.requests[0].viewState).toBeUndefined();
  await view.unmount();
});

test("foreground reconnect is bounded, retains only viewer pixels and never replays input", async () => {
  jest.useFakeTimers();
  const diagnostic = jest.fn(); const view = await renderHook(() => useBrowserControl(manager, diagnostic)); await act(async () => emit("request", card()));
  const frames = jest.fn(), invalidate = jest.fn(); view.result.current.watch("one", frames, jest.fn(), invalidate);
  await act(async () => view.result.current.command("one", "start"));
  request.mockRejectedValueOnce(new Error("PRIVATE_ERROR"));
  await act(async () => view.result.current.input("one", { type: "text", text: "PRIVATE_ONCE" }, 1));
  expect(view.result.current.requests[0]).toMatchObject({ status: "pending", viewState: "reconnecting", inputStatusUnknown: true });
  expect(frames).not.toHaveBeenCalledWith(null); expect(invalidate).toHaveBeenCalled();
  for (const delay of [500, 1500, 4000]) {
    request.mockRejectedValueOnce(new Error("connection unavailable")); await act(async () => jest.advanceTimersByTime(delay));
  }
  expect(diagnostic.mock.calls.filter(([, payload]) => payload.phase === "recovery_suspended")
    .map(([, payload]) => [payload.attempts, payload.retry, payload.resuming])).toEqual([[0, true, true], [1, true, true], [2, true, true], [3, true, false]]);
  expect(view.result.current.requests[0].viewState).toBe("retry");
  expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(4);
  expect(request.mock.calls.filter(([m]) => m.payload.action === "input")).toHaveLength(1);
  await act(async () => jest.advanceTimersByTime(60_000)); expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(4);
  await act(async () => view.result.current.command("one", "finish"));
  expect(view.result.current.requests[0].status).toBe("completed"); expect(frames).toHaveBeenLastCalledWith(null);
  await view.unmount(); jest.useRealTimers();
});

test.each(["background", "stop", "terminal"] as const)("a pending recovery is cancelled and pixels cleared on %s", async (end) => {
  jest.useFakeTimers(); const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  const frames = jest.fn(), invalidate = jest.fn(); const stop = view.result.current.watch("one", frames, jest.fn(), invalidate);
  await act(async () => view.result.current.command("one", "start"));
  await act(async () => emit("resolved", { requestId: "one", status: "pending" }));
  await act(async () => {
    if (end === "stop") stop?.();
    if (end === "terminal") handlers.get("browser.control.resolved")?.({ channel: "control", op: "browser.control.resolved", payload: { requestId: "one", status: "cancelled" } });
    if (end === "background") { AppState.currentState = "background"; (AppState.addEventListener as jest.Mock).mock.calls.at(-1)[1]("background"); }
    jest.advanceTimersByTime(10_000);
  });
  expect(frames).toHaveBeenLastCalledWith(null); expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(1);
  await view.unmount(); jest.useRealTimers();
});

test("desktop native loss ends control and cancels any pending reconnect without replay", async () => {
  jest.useFakeTimers();
  const diagnostic = jest.fn(); const view = await renderHook(() => useBrowserControl(manager, diagnostic));
  await act(async () => emit("request", { ...card(), scope: "desktop", origin: "Mac全体" }));
  const frames = jest.fn(), focus = jest.fn(); view.result.current.watch("one", frames, focus, jest.fn());
  await act(async () => view.result.current.command("one", "start"));
  await act(async () => emit("frame", { requestId: "one", frameId: 1, data: "PRIVATE_DESKTOP", width: 800, height: 600 }));
  await act(async () => emit("resolved", { requestId: "one", status: "pending" }));
  expect(view.result.current.requests[0].viewState).toBe("reconnecting");
  await act(async () => handlers.get("browser.control.resolved")?.({ channel: "control", op: "browser.control.resolved", payload: { requestId: "one", status: "control_status_unknown", inputStatusUnknown: true } }));
  await act(async () => { jest.advanceTimersByTime(60_000); generation++; listeners.forEach((listener) => listener()); });
  expect(view.result.current.requests[0].status).toBe("control_status_unknown");
  expect(frames).toHaveBeenLastCalledWith(null); expect(focus).toHaveBeenLastCalledWith(null);
  expect(request.mock.calls.filter(([message]) => message.payload.action === "start")).toHaveLength(1);
  expect(diagnostic.mock.calls.filter(([, payload]) => payload.phase === "server_resolved")).toEqual([
    ["browser_control", { requestId: "one", phase: "server_resolved", status: "pending" }],
    ["browser_control", { requestId: "one", phase: "server_resolved", status: "control_status_unknown" }],
  ]);
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain("PRIVATE");
  expect(JSON.stringify(view.result.current.requests)).not.toContain("PRIVATE_DESKTOP");
  await view.unmount(); jest.useRealTimers();
});

test("navigation drops queued typing with a fixed notice while the sent action is never replayed", async () => {
  const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn(), jest.fn(), jest.fn()); await act(async () => view.result.current.command("one", "start"));
  let resolve: ((value: unknown) => void) | undefined, first: Promise<void> | undefined;
  request.mockImplementationOnce(() => new Promise((r) => { resolve = r as (value: unknown) => void; }));
  await act(async () => {
    first = view.result.current.input("one", { type: "text", text: "PRIVATE_SENT" }, 1);
    view.result.current.input("one", { type: "text", text: "PRIVATE_DROPPED" }, 1);
    emit("view_invalidated", { requestId: "one" });
  });
  expect(view.result.current.requests[0]).toMatchObject({ viewState: "loading", inputNotApplied: true });
  await act(async () => { resolve?.({ payload: { status: "active" } }); await first; });
  expect(JSON.stringify(request.mock.calls)).not.toContain("PRIVATE_DROPPED"); expect(view.result.current.requests[0].inputNotApplied).toBe(true); await view.unmount();
});

test("a credential or Runner scope change immediately clears the retained viewer and its recovery", async () => {
  jest.useFakeTimers(); const view = await renderHook(() => useBrowserControl(manager)); await act(async () => emit("request", card()));
  const frames = jest.fn(); view.result.current.watch("one", frames, jest.fn(), jest.fn()); await act(async () => view.result.current.command("one", "start"));
  await act(async () => emit("resolved", { requestId: "one", status: "pending" }));
  await act(async () => { optionsGeneration++; scopeGeneration++; listeners.forEach((fn) => fn()); jest.advanceTimersByTime(10_000); });
  expect(frames).toHaveBeenLastCalledWith(null); expect(view.result.current.requests).toEqual([]);
  expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(1);
  await view.unmount(); jest.useRealTimers();
});


test("legacy page cards are ignored rather than presented as whole-Mac control", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  for (const scope of [undefined, "page", "PRIVATE"]) {
    await act(async () => emit("request", { ...card("legacy"), scope }));
    await act(async () => emit("sync.result", { requests: [{ ...card("legacy-computer"), scope, target: { kind: "computer" } }] }));
  }
  expect(view.result.current.requests).toEqual([]);
  const stop = view.result.current.watch("legacy", jest.fn());
  await act(async () => view.result.current.command("legacy", "start"));
  expect(request.mock.calls.some(([message]) => message.payload.action === "start")).toBe(false);
  stop?.();
  await view.unmount();
});


test("a same-Runner route switch preserves background recovery while a credential change ends it", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", { ...card(), target: { kind: "computer" } }));
  const frames = jest.fn(); view.result.current.watch("one", frames);
  await act(async () => view.result.current.command("one", "start"));
  const change = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1];
  await act(async () => { AppState.currentState = "background"; change("background"); });
  await act(async () => { optionsGeneration++; connected = false; listeners.forEach((fn) => fn()); });
  expect(view.result.current.requests[0]).toMatchObject({ status: "pending", viewState: "reconnecting" });
  await act(async () => { AppState.currentState = "active"; connected = true; change("active"); });
  expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(2);
  await act(async () => { AppState.currentState = "background"; change("background"); scopeGeneration++; listeners.forEach((fn) => fn()); });
  await act(async () => { AppState.currentState = "active"; change("active"); });
  expect(view.result.current.requests).toEqual([]);
  expect(frames).toHaveBeenLastCalledWith(null);
  expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(2);
  await view.unmount();
});


test("an acknowledged mouse down still pauses on inactive after its input queue becomes idle", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn());
  await act(async () => view.result.current.command("one", "start"));
  const controlId = request.mock.calls.at(-1)![0].payload.controlId;
  await act(async () => view.result.current.input("one", { type: "down", x: 0.5, y: 0.5 }, 1));
  const change = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1];
  await act(async () => {
    AppState.currentState = "inactive"; change("inactive");
    view.result.current.input("one", { type: "up", x: 0.5, y: 0.5 }, 1);
  });
  expect(send).toHaveBeenCalledWith({ channel: "control", op: "browser.control.command", payload: { requestId: "one", controlId, action: "pause" } });
  expect(view.result.current.requests[0]).toMatchObject({ status: "pending", viewState: "reconnecting" });
  expect(request.mock.calls.filter(([m]) => m.payload.action === "input")).toHaveLength(1);
  await view.unmount();
});

test("backgrounding during a scheduled retry keeps the viewer resumable on foreground", async () => {
  jest.useFakeTimers();
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn());
  await act(async () => view.result.current.command("one", "start"));
  await act(async () => emit("resolved", { requestId: "one", status: "pending" }));
  const change = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1];
  await act(async () => { AppState.currentState = "background"; change("background"); jest.advanceTimersByTime(1000); });
  await act(async () => { AppState.currentState = "active"; change("active"); });
  expect(view.result.current.requests[0]).toMatchObject({ status: "active", viewState: "reconnecting" });
  expect(request.mock.calls.filter(([m]) => m.payload.action === "start")).toHaveLength(2);
  await view.unmount(); jest.useRealTimers();
});


test("the shared voice registration survives a paste permission prompt without detaching the remote run", async () => {
  jest.useFakeTimers();
  const defaultRequest = request.getMockImplementation()!;
  let registrationCount = 0, runActive = false;
  request.mockImplementation(async (message) => {
    if (message.op === "app.control.register") {
      registrationCount++;
      // server-runtime detaches desktop control when this socket is registered again.
      if (runActive) { runActive = false; emit("resolved", { requestId: "one", status: "pending" }); }
      return { op: "app.control.register.result", payload: { version: 1, connectionGeneration: `registration-${registrationCount}` } } as any;
    }
    if (message.payload.action === "start") runActive = true;
    return defaultRequest(message);
  });
  const voice = new VoiceControl(manager);
  voice.setComputerVisible(true);
  const stopVoice = voice.start();
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => { await Promise.resolve(); emit("request", { ...card(), target: { kind: "computer" } }); });
  const focus = jest.fn(); view.result.current.watch("one", jest.fn(), focus);
  await act(async () => view.result.current.command("one", "start"));
  const controlId = request.mock.calls.at(-1)![0].payload.controlId;
  await act(async () => emit("focus", { requestId: "one", editable: true, multiline: false, kind: "text", focusRevision: "paste-field" }));
  const change = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1];
  await act(async () => {
    AppState.currentState = "inactive"; listeners.forEach((fn) => fn()); change("inactive");
    jest.advanceTimersByTime(100);
  });
  expect(registrationCount).toBe(1);
  expect(runActive).toBe(true);
  expect(focus).toHaveBeenLastCalledWith(expect.objectContaining({ focusRevision: "paste-field" }));
  expect(send.mock.calls.filter(([m]) => m.op === "app.control.update").every(([m]) => m.payload.foreground === true)).toBe(true);
  await act(async () => { AppState.currentState = "active"; listeners.forEach((fn) => fn()); change("active"); });
  await act(async () => view.result.current.input("one", { type: "text", text: "PRIVATE_PASTE", focusRevision: "paste-field" }, 1));
  expect(registrationCount).toBe(1);
  expect(runActive).toBe(true);
  expect(request.mock.calls.at(-1)![0].payload).toMatchObject({ action: "input", controlId, input: { text: "PRIVATE_PASTE", focusRevision: "paste-field" } });
  expect(view.result.current.requests[0].status).toBe("active");
  stopVoice(); await view.unmount(); request.mockImplementation(defaultRequest); jest.useRealTimers();
});

test.each(["reconnect", "background", "unmount", "cancel", "invalidate", "duplicate", "unknown", "noKey", "plaintext"])(
  "approved unlock is live only, never sends plain text or resumes after %s", async (cause) => {
    const view = await renderHook(() => useBrowserControl(manager));
    const unlock = { ...card(), developmentUnlock: "pin" };
    await act(async () => {
      emit("sync.result", { requests: [unlock] });
      emit("request", { ...unlock, target: { kind: "computer" } });
      emit("request", { ...unlock, developmentUnlock: true });
    });
    expect(view.result.current.requests).toEqual([]);
    await act(async () => emit("request", unlock));
    expect(view.result.current.requests).toEqual([unlock]);
    const frame = jest.fn();
    const stop = view.result.current.watch("one", frame);
    const pinKey = "B".repeat(87) + "=", sealed = "A".repeat(120);
    if (cause !== "noKey") request.mockImplementationOnce(async () => ({
      channel: "control", op: "browser.control.command.result", payload: { status: "active", pinKey },
    }));
    await act(async () => view.result.current.command("one", "start"));
    if (cause === "unknown") request.mockRejectedValueOnce(new Error("timeout"));
    await act(async () => {
      view.result.current.input("one", { type: "text", text: "PRIVATE_FIELD" }, 1);
      if (cause === "reconnect") { generation++; listeners.forEach((listener) => listener()); }
      if (cause === "unmount") stop?.();
      if (cause === "background") jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1]("background");
      if (cause === "cancel") await view.result.current.command("one", "cancel");
      if (cause === "invalidate") emit("view_invalidated", { requestId: "one" });
      const first = view.result.current.command("one", "submitPIN", cause === "plaintext" ? "123456" : sealed);
      await view.result.current.command("one", "submitPIN", sealed);
      await first;
      emit("request", unlock);
      emit("sync.result", { requests: [unlock] });
      await view.result.current.command("one", "start");
    });
    const sent = cause === "duplicate" || cause === "unknown";
    expect(request.mock.calls.map(([message]) => message.payload.action)).toEqual(sent ? ["start", "submitPIN"] : ["start"]);
    expect(JSON.stringify([request.mock.calls, send.mock.calls])).not.toMatch(/PRIVATE_FIELD|123456/);
    expect(view.result.current.requests[0].pinKey).toBeUndefined();
    expect(JSON.stringify(view.result.current.requests)).not.toContain(sealed);
    expect(view.result.current.requests[0].status).toBe(cause === "duplicate" ? "active" : "cancelled");
    await view.unmount();
  });

test("Computer uses the manual PIN once, then backgrounding releases the button without re-opening", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", { ...card(), target: { kind: "computer" } }));
  view.result.current.watch("one", jest.fn());
  const pinKey = "B".repeat(87) + "=";
  request.mockImplementationOnce(async () => ({ channel: "control", op: "browser.control.command.result", payload: { status: "active", pinKey } }));
  await act(async () => view.result.current.command("one", "startRemote"));
  expect(view.result.current.requests[0].pinKey).toBe(pinKey);
  await act(async () => view.result.current.command("one", "submitPIN", "A".repeat(120)));
  expect(view.result.current.requests[0].status).toBe("active");
  const change = jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1];
  await act(async () => { AppState.currentState = "background"; change("background"); });
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ payload: { action: "cancel", requestId: "one" } }));
  await act(async () => { AppState.currentState = "active"; change("active"); });
  await act(async () => emit("resolved", { requestId: "one", status: "failed", failureCode: "desktop_relock_unconfirmed", controlId: request.mock.calls[0][0].payload.controlId }));
  expect(view.result.current.requests[0]).toMatchObject({ status: "failed", failureCode: "desktop_relock_unconfirmed", canReopen: false });
  await act(async () => view.result.current.command("one", "startRemote"));
  expect(request.mock.calls.map(([message]) => message.payload.action)).toEqual(["startRemote", "submitPIN"]);
  await view.unmount();
});

test("manual PIN keeps the same viewer through an early frame and never auto-resumes after unlock", async () => {
  jest.useFakeTimers();
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", card()));
  const frames = jest.fn();
  view.result.current.watch("one", frames);
  const pinKey = "B".repeat(87) + "=", sealed = "A".repeat(120);
  request.mockImplementationOnce(async () => ({ channel: "control", op: "browser.control.command.result", payload: { status: "active", pinKey } }));
  await act(async () => view.result.current.command("one", "startRemote"));
  const controlId = request.mock.calls[0][0].payload.controlId;
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ payload: { action: "startRemote", requestId: "one", controlId } }), { timeoutMs: 25_000 });
  const frame = { requestId: "one", controlId, frameId: 1, data: "PRIVATE", width: 640, height: 480 };
  await act(async () => {
    jest.advanceTimersByTime(20_000);
    emit("frame", frame);
    view.result.current.input("one", { type: "text", text: "PRIVATE" }, 1);
  });
  expect(frames).not.toHaveBeenCalled();
  expect(view.result.current.requests[0].pinKey).toBe(pinKey);
  await act(async () => {
    const submit = view.result.current.command("one", "submitPIN", sealed);
    emit("frame", frame);
    view.result.current.input("one", { type: "text", text: "PRIVATE" }, 1);
    await view.result.current.command("one", "submitPIN", sealed);
    await submit;
  });
  expect(frames).toHaveBeenCalledWith(expect.objectContaining({ frameId: 1 }));
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ payload: { action: "submitPIN", requestId: "one", controlId, sealed } }), { timeoutMs: 25_000 });
  expect(JSON.stringify(view.result.current.requests)).not.toMatch(/PRIVATE|pinKey|pinSent|AAAA/);
  await act(async () => view.result.current.input("one", { type: "key", key: "Enter" }, 1));
  expect(request.mock.calls[2][0].payload.action).toBe("input");
  await act(async () => {
    connected = false; listeners.forEach((listener) => listener());
    generation++; connected = true; listeners.forEach((listener) => listener());
    jest.advanceTimersByTime(60_000);
  });
  expect(request).toHaveBeenCalledTimes(3);
  expect(view.result.current.requests[0].status).toBe("pending");
  expect(view.result.current.requests[0].viewState).toBeUndefined();
  await view.unmount(); jest.useRealTimers();
});

test.each(["cancel", "disconnect", "background", "timeout"])("manual PIN is discarded on %s and requires another tap", async (cause) => {
  jest.useFakeTimers();
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn());
  request.mockImplementationOnce(async () => ({ channel: "control", op: "browser.control.command.result", payload: { status: "active", pinKey: "B".repeat(87) + "=" } }));
  await act(async () => view.result.current.command("one", "startRemote"));
  const controlId = request.mock.calls[0][0].payload.controlId;
  await act(async () => {
    if (cause === "cancel") await view.result.current.command("one", "cancel");
    if (cause === "disconnect") { connected = false; listeners.forEach((listener) => listener()); }
    if (cause === "background") jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1]("background");
    if (cause === "timeout") request.mockRejectedValueOnce(new Error("timeout"));
    await view.result.current.command("one", "submitPIN", "A".repeat(120));
    connected = true; generation++; listeners.forEach((listener) => listener());
    jest.mocked(AppState.addEventListener).mock.calls.at(-1)![1]("active");
    jest.advanceTimersByTime(60_000);
  });
  expect(request.mock.calls.map(([message]) => message.payload.action)).toEqual(cause === "timeout" ? ["startRemote", "submitPIN"] : ["startRemote"]);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ payload: { action: "pause", requestId: "one", controlId } }));
  expect(view.result.current.requests[0]).toEqual({ ...card(), inputStatusUnknown: false });
  await view.unmount(); jest.useRealTimers();
});

test("a fresh control ID scopes each explicit reopen and stale completed sync cannot close it", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", card()));
  const frames = jest.fn();
  view.result.current.watch("one", frames);
  await act(async () => view.result.current.command("one", "startRemote"));
  const first = request.mock.calls[0][0].payload.controlId;
  await act(async () => view.result.current.command("one", "finish"));
  expect(view.result.current.requests[0].canReopen).toBe(true);
  await act(async () => view.result.current.command("one", "start"));
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => {
    const opening = view.result.current.command("one", "startRemote");
    emit("sync.result", { requests: [{ ...card(), status: "completed" }] });
    await opening;
    emit("sync.result", { requests: [{ ...card(), status: "completed" }] });
    emit("resolved", { requestId: "one", controlId: first, status: "completed" });
    emit("frame", { requestId: "one", controlId: first, data: "OLD_FRAME", frameId: 1, width: 20, height: 20 });
  });
  const second = request.mock.calls[2][0].payload.controlId;
  expect(second).not.toBe(first);
  expect(request.mock.calls[2][0].payload).toEqual({ action: "startRemote", requestId: "one", target: card().target, controlId: second });
  expect(view.result.current.requests[0].status).toBe("active");
  expect(frames).toHaveBeenLastCalledWith(null);
  await act(async () => view.result.current.failDisplay("one", "render_failed"));
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ payload: { action: "cancel", requestId: "one", controlId: second } }));
  await view.unmount();
});

test("losing a startRemote reply cannot auto-resume a possible PIN prompt", async () => {
  jest.useFakeTimers();
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn());
  request.mockRejectedValueOnce(new Error("lost"));
  await act(async () => view.result.current.command("one", "startRemote"));
  await act(async () => jest.advanceTimersByTime(60_000));
  expect(request).toHaveBeenCalledTimes(1);
  expect(view.result.current.requests[0].status).toBe("pending");
  expect(view.result.current.requests[0].viewState).toBeUndefined();
  await view.unmount(); jest.useRealTimers();
});

test("a delayed relock warning survives pause and sync, but cannot cancel a new run", async () => {
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn());
  await act(async () => view.result.current.command("one", "startRemote"));
  const warning = { ...card(), status: "failed", failureCode: "desktop_relock_unconfirmed", controlId: request.mock.calls[0][0].payload.controlId };
  await act(async () => view.result.current.command("one", "pause"));
  await act(async () => emit("resolved", warning));
  expect(view.result.current.requests[0]).toMatchObject({ failureCode: "desktop_relock_unconfirmed", canReopen: true });
  await act(async () => emit("sync.result", { requests: [warning] }));
  expect(view.result.current.requests[0].failureCode).toBe("desktop_relock_unconfirmed");
  await act(async () => view.result.current.command("one", "startRemote"));
  await act(async () => emit("resolved", warning));
  expect(view.result.current.requests[0].status).toBe("active");
  expect(view.result.current.requests[0].failureCode).toBeUndefined();
  await view.unmount();
});

test.each([card(), { ...card(), target: { kind: "computer" } }])("plain WS keeps legacy start and refuses PIN challenges and terminal reopen for $target.kind", async (entry) => {
  const snapshot = manager.getSnapshot();
  jest.spyOn(manager, "getSnapshot").mockReturnValue({ ...snapshot, url: "ws://example.com/runner-ws" });
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", entry));
  view.result.current.watch("one", jest.fn());
  request.mockImplementationOnce(async () => ({ channel: "control", op: "browser.control.command.result", payload: { status: "active", pinKey: "B".repeat(87) + "=" } }));
  await act(async () => view.result.current.command("one", "startRemote"));
  expect(view.result.current.requests[0].pinKey).toBeUndefined();
  await act(async () => emit("sync.result", { requests: [{ ...entry, status: "completed" }] }));
  expect(view.result.current.requests[0].canReopen).toBe(false);
  await act(async () => view.result.current.command("one", "startRemote"));
  expect(request.mock.calls.map(([message]) => message.payload.action)).toEqual(["start"]);
  await view.unmount();
});

test("only a confirmed no-PIN chat session can auto-recover, using plain start", async () => {
  jest.useFakeTimers();
  const view = await renderHook(() => useBrowserControl(manager));
  await act(async () => emit("request", card()));
  view.result.current.watch("one", jest.fn());
  await act(async () => view.result.current.command("one", "startRemote"));
  await act(async () => {
    connected = false; listeners.forEach((listener) => listener());
    connected = true; generation++; listeners.forEach((listener) => listener());
    jest.advanceTimersByTime(500);
  });
  expect(request.mock.calls.map(([message]) => message.payload.action)).toEqual(["startRemote", "start"]);
  await view.unmount(); jest.useRealTimers();
});
