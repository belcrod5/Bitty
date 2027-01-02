import { act, fireEvent, render } from "@testing-library/react-native";
import { AppState } from "react-native";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";
import type { RunnerWsMessage } from "../../runnerWs/types";
import { DesktopConsent, useDesktopConsent } from "./DesktopConsent";

const previous = AppState.currentState;
beforeEach(() => { AppState.currentState = "active"; });
afterEach(() => { AppState.currentState = previous; });

function connection() {
  let connected = true;
  const request = jest.fn().mockResolvedValue({ op: "action.response.accepted" });
  let event: (message: RunnerWsMessage) => void;
  let snapshot: () => void;
  const manager = {
    request, getSnapshot: () => ({ connected, generation: 1 }),
    subscribe: (_: unknown, handler: typeof event) => { event = handler; return () => {}; },
    subscribeSnapshot: (handler: typeof snapshot) => { snapshot = handler; return () => {}; },
  } as unknown as RunnerWebSocketManager;
  function Root({ hidden }: { hidden: boolean }) {
    const consent = useDesktopConsent(manager);
    return consent && !hidden ? <DesktopConsent key={consent.requestId} {...consent} /> : null;
  }
  return {
    request, ui: (hidden = false) => <Root hidden={hidden} />,
    emit: (type: string, payload: unknown) => event({ channel: "agent", op: "event", streamId: "run", payload: { type, payload } }),
    start: (action: unknown) => event({ channel: "agent", op: "turn.accepted", streamId: "run", payload: { activeActions: [action] } }),
    disconnect: () => { connected = false; snapshot(); },
  };
}

const question = { kind: "user_input", requestId: "id", desktopSubscriptionId: "turn",
  input: { params: { questions: [{ id: "desktop", question: "Macの一時解除を許可しますか？" }] } } };

test("only an explicit answer on the global consent overlay reaches the original turn, once", async () => {
  const f = connection();
  const screen = await render(f.ui());
  await act(async () => f.emit("action.requested", { ...question, desktopSubscriptionId: undefined }));
  expect(screen.queryByText("今回だけ許可")).toBeNull();
  await screen.rerender(f.ui(true));
  await act(async () => { f.start(question); f.emit("action.requested", question); });
  expect(screen.queryByText("今回だけ許可")).toBeNull();
  await screen.rerender(f.ui());
  expect(screen.getByText("Macの一時解除を許可しますか？")).toBeTruthy();
  expect(screen.queryByText("許可して今後確認しない")).toBeNull();
  expect(f.request).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText("今回だけ許可"));
  expect(f.request).toHaveBeenCalledWith({ channel: "agent", op: "action.respond", streamId: "run", operationId: "turn",
    payload: { requestId: "id", decision: "result", result: { answers: { desktop: { answers: ["今回だけ許可"] } } } } });
  expect(screen.queryByText("今回だけ許可")).toBeNull();
  await screen.unmount();
});

test.each(["action.resolved", "turn.failed", "disconnect"])("%s removes pending consent without granting access", async (cause) => {
  const f = connection();
  const screen = await render(f.ui());
  await act(async () => f.emit("action.requested", question));
  expect(screen.getByText("見送る")).toBeTruthy();
  await act(async () => cause === "disconnect" ? f.disconnect() : f.emit(cause, { requestId: "id" }));
  expect(screen.queryByText("今回だけ許可")).toBeNull();
  expect(f.request).not.toHaveBeenCalled();
  await screen.unmount();
});
