import React, { useEffect } from "react";
import { Alert, Keyboard, Pressable, StyleSheet, Text } from "react-native";
import { act, fireEvent, render, within } from "@testing-library/react-native";
import { SessionSyncIndicator } from "../app/components/SessionSyncIndicator";
import { RunnerActivityProvider, RunnerConnectionIndicator, RunnerConnectionRecovery } from "./RunnerConnectionIndicator";
import type { RunnerWsAppState, RunnerWsConnectionState } from "./types";

jest.mock("../app/hooks/useReduceMotionEnabled", () => ({ useReduceMotionEnabled: () => false }));

function Indicators({ enabled, connectionInterrupted, syncingHistory = false, drawerOpen = false }: {
  enabled: boolean; connectionInterrupted: boolean; syncingHistory?: boolean; drawerOpen?: boolean;
}) {
  return (
    <RunnerActivityProvider enabled={enabled} connectionInterrupted={connectionInterrupted} syncingHistory={syncingHistory}>
      <RunnerConnectionIndicator />
      <SessionSyncIndicator phase={drawerOpen ? undefined : "complete"} variant="ring" />
      <SessionSyncIndicator phase={drawerOpen ? "idle" : undefined} variant="bar" />
    </RunnerActivityProvider>
  );
}

let mockConnectionState: RunnerWsConnectionState = "ready";
let mockAppState: RunnerWsAppState = "active";
let mockFailure: { id: string; at: string; stage: string } | undefined;
const mockManager = { send: jest.fn() };
jest.mock("./RunnerWebSocketContext", () => ({
  useRunnerWebSocketManager: () => mockManager,
  useRunnerWebSocketSnapshot: () => ({ connectionState: mockConnectionState, appState: mockAppState, restartFailure: mockFailure }),
}));
beforeEach(() => { mockConnectionState = "ready"; mockAppState = "active"; mockFailure = undefined; });

test("restart failure waits for an active verified connection and is acknowledged only on confirmation", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  mockFailure = { id: "failure-id", at: "2026-01-01T00:00:00.000Z", stage: "runner" };
  const content = (enabled = true) => <RunnerConnectionRecovery enabled={enabled}>{null}</RunnerConnectionRecovery>;
  const screen = await render(content(false));
  mockAppState = "background";
  await screen.rerender(content());
  expect(alert).not.toHaveBeenCalled();
  mockAppState = "active";
  await screen.rerender(content());
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls[0][1]).toContain("Bitty Runner の起動");
  expect(mockManager.send).not.toHaveBeenCalled();
  alert.mock.calls[0][2]?.[0].onPress?.();
  expect(mockManager.send).toHaveBeenCalledWith({ channel: "control", op: "restart_failure_ack", payload: { id: "failure-id" } });
  mockFailure = { ...mockFailure };
  await screen.rerender(content());
  expect(alert).toHaveBeenCalledTimes(1);
  alert.mockRestore();
});

test("HTTP interruption shows a tiny animated, touch-through icon even while WebSocket is ready", async () => {
  const screen = await render(<Indicators enabled connectionInterrupted />);
  const overlay = screen.getByTestId("runner-connection-indicator");
  expect(overlay.props.pointerEvents).toBe("none");
  expect(StyleSheet.flatten(overlay.props.style)).toMatchObject({ position: "absolute", top: 0, left: 0, zIndex: 20_000 });
  expect(screen.getByTestId("session-sync-ring")).toBeTruthy();
  const spinner = within(overlay).getByLabelText("Runner に接続中");
  expect(spinner.props.animating).not.toBe(false);
  expect(StyleSheet.flatten(spinner.props.style)).toMatchObject({ width: 12, height: 12, transform: [{ scale: 0.6 }] });
  await screen.rerender(<Indicators enabled connectionInterrupted={false} />);
  expect(screen.queryByTestId("runner-connection-indicator")).toBeNull();
});

test("history sync drives only the visible menu gauge and stays active across connection changes", async () => {
  const screen = await render(<Indicators enabled connectionInterrupted={false} syncingHistory />);
  expect(screen.getByTestId("runner-connection-indicator")).toBeTruthy();
  expect(screen.getByTestId("session-sync-ring").props.accessibilityLabel).toBe("チャット履歴を同期中");
  expect(screen.queryByTestId("session-sync-bar")).toBeNull();
  await screen.rerender(<Indicators enabled connectionInterrupted syncingHistory drawerOpen />);
  expect(screen.queryByTestId("session-sync-ring")).toBeNull();
  expect(screen.getByTestId("session-sync-bar").props.accessibilityLabel).toBe("Runner に接続中");
  await screen.rerender(<Indicators enabled connectionInterrupted={false} syncingHistory drawerOpen />);
  expect(screen.getByTestId("session-sync-bar").props.accessibilityLabel).toBe("チャット履歴を同期中");
  await screen.rerender(<Indicators enabled connectionInterrupted={false} drawerOpen />);
  expect(screen.queryByTestId("runner-connection-indicator")).toBeNull();
  expect(screen.queryByTestId("session-sync-bar")).toBeNull();
});

test.each<RunnerWsConnectionState>(["connecting", "handshaking", "reconnecting"])("shows existing WebSocket %s state", async (state) => {
  mockConnectionState = state;
  const screen = await render(<Indicators enabled connectionInterrupted={false} />);
  expect(screen.getByTestId("runner-connection-indicator")).toBeTruthy();
  expect(screen.getByTestId("session-sync-ring")).toBeTruthy();
  await screen.rerender(<Indicators enabled={false} connectionInterrupted syncingHistory />);
  expect(screen.queryByTestId("session-sync-ring")).toBeNull();
  expect(screen.queryByTestId("runner-connection-indicator")).toBeNull();
});

test.each<RunnerWsConnectionState>(["idle", "ready", "background", "stopped"])("does not animate for WebSocket %s alone", async (state) => {
  mockConnectionState = state;
  const screen = await render(<Indicators enabled connectionInterrupted={false} />);
  expect(screen.queryByTestId("runner-connection-indicator")).toBeNull();
});

describe("connection recovery", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("a short interruption keeps chat mounted and only shows the corner spinner", async () => {
    const mount = jest.fn();
    const unmount = jest.fn();
    function Chat() { useEffect(() => { mount(); return unmount; }, []); return <Text>open chat</Text>; }
    const content = () => <>
      <Chat />
      <Indicators enabled connectionInterrupted={false} />
      <RunnerConnectionRecovery enabled><Text>reconnect screen</Text></RunnerConnectionRecovery>
    </>;
    const screen = await render(content());
    mockConnectionState = "reconnecting";
    await screen.rerender(content());
    await act(async () => jest.advanceTimersByTime(9_999));
    expect(screen.getByTestId("runner-connection-indicator")).toBeTruthy();
    expect(screen.queryByText("reconnect screen")).toBeNull();
    mockConnectionState = "ready";
    await screen.rerender(content());
    await act(async () => jest.advanceTimersByTime(10_000));
    expect(screen.queryByText("reconnect screen")).toBeNull();
    expect(mount).toHaveBeenCalledTimes(1);
    expect(unmount).not.toHaveBeenCalled();
  });

  test("sustained outage offers recovery actions and successful WS recovery dismisses it despite stale HTTP status", async () => {
    const retry = jest.fn();
    const dismiss = jest.spyOn(Keyboard, "dismiss").mockImplementation(() => {});
    const content = () => <>
      <Indicators enabled connectionInterrupted />
      <RunnerConnectionRecovery enabled><Pressable onPress={retry}><Text>retry connection</Text></Pressable></RunnerConnectionRecovery>
    </>;
    mockConnectionState = "reconnecting";
    const screen = await render(content());
    await act(async () => jest.advanceTimersByTime(10_000));
    expect(dismiss).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByText("retry connection"));
    expect(retry).toHaveBeenCalledTimes(1);
    mockConnectionState = "ready";
    await screen.rerender(content());
    expect(screen.queryByText("retry connection")).toBeNull();
    expect(screen.getByTestId("runner-connection-indicator")).toBeTruthy();
    dismiss.mockRestore();
  });

  test("retry state changes do not restart the sustained interruption deadline", async () => {
    mockConnectionState = "reconnecting";
    const content = <RunnerConnectionRecovery enabled><Text>reconnect screen</Text></RunnerConnectionRecovery>;
    const screen = await render(content);
    await act(async () => jest.advanceTimersByTime(5_000));
    mockConnectionState = "connecting";
    await screen.rerender(<RunnerConnectionRecovery enabled><Text>reconnect screen</Text></RunnerConnectionRecovery>);
    await act(async () => jest.advanceTimersByTime(5_000));
    expect(screen.getByText("reconnect screen")).toBeTruthy();
  });

  test.each(["disabled", "background"])("%s resets the deadline before a new foreground interruption", async (reason) => {
    mockConnectionState = "reconnecting";
    const content = (enabled = true) => <RunnerConnectionRecovery enabled={enabled}><Text>reconnect screen</Text></RunnerConnectionRecovery>;
    const screen = await render(content());
    await act(async () => jest.advanceTimersByTime(5_000));
    if (reason === "background") mockAppState = "background";
    await screen.rerender(content(reason !== "disabled"));
    await act(async () => jest.advanceTimersByTime(20_000));
    expect(screen.queryByText("reconnect screen")).toBeNull();
    mockAppState = "active";
    await screen.rerender(content());
    await act(async () => jest.advanceTimersByTime(9_999));
    expect(screen.queryByText("reconnect screen")).toBeNull();
    await act(async () => jest.advanceTimersByTime(1));
    expect(screen.getByText("reconnect screen")).toBeTruthy();
  });

  test("a stopped socket still exposes manual recovery", async () => {
    mockConnectionState = "stopped";
    const screen = await render(<RunnerConnectionRecovery enabled><Text>reconnect screen</Text></RunnerConnectionRecovery>);
    await act(async () => jest.advanceTimersByTime(10_000));
    expect(screen.getByText("reconnect screen")).toBeTruthy();
  });
});
