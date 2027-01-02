import { State, PointerType, type TouchData, type LongPressGesture } from "react-native-gesture-handler";
const { getByGestureTestId }: typeof import("react-native-gesture-handler/lib/typescript/jestUtils") = require("react-native-gesture-handler/lib/commonjs/jestUtils");
const { onGestureHandlerEvent }: typeof import("react-native-gesture-handler/lib/typescript/handlers/gestures/eventReceiver") = require("react-native-gesture-handler/lib/commonjs/handlers/gestures/eventReceiver");
const { TouchEventType }: typeof import("react-native-gesture-handler/lib/typescript/TouchEventType") = require("react-native-gesture-handler/lib/commonjs/TouchEventType");
import { Animated, AppState, StyleSheet, Text } from "react-native";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";
import { act, fireEvent, render, within } from "@testing-library/react-native";
import { BrowserControlContext, useBrowserControlRequests, useBrowserControlTyping } from "../contexts/BrowserControlContext";
import { useBrowserControl, type BrowserControlFocus, BrowserControlFrame, BrowserControlInput, BrowserControlRequest } from "../hooks/useBrowserControl";
import { BrowserControlCard } from "./BrowserControlCard";
import { VoiceConversationMessages } from "./VoiceConversationMessages";
jest.mock("expo-crypto", () => ({ randomUUID: () => "00000000-0000-4000-8000-000000000001" }));
jest.mock("../keyboardController", () => ({ KeyboardAvoidingView: require("react-native").KeyboardAvoidingView }));
jest.mock("react-native-gesture-handler/lib/commonjs/RNGestureHandlerModule", () => require("react-native-gesture-handler/lib/commonjs/mocks/mocks"));
jest.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: (name: string) => name === "BittyBrowserKeyboard" ? {} : null,
  requireNativeViewManager: () => { const React = require("react"); const { View } = require("react-native"); return (props: unknown) => React.createElement(View, props); },
}));
jest.mock("./MarkdownText", () => ({ MarkdownText: ({ content }: { content: string }) => { const { Text } = require("react-native"); return <Text>{content}</Text>; } }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null, MaterialCommunityIcons: (props: unknown) => { const { Text } = require("react-native"); return <Text testID="toolbar-icon" {...props as { name: string; size: number }} />; } }));
jest.mock("./AnswerLearningDetails", () => ({ AnswerLearningDetails: () => null }));
jest.mock("./VoiceTurnTrace", () => ({ VoiceTurnTrace: () => null }));
const card: BrowserControlRequest = { scope: "desktop", requestId: "one", origin: "https://example.com", label: "Control", createdAt: "2026-11-26T00:01:00Z", status: "pending", target: { kind: "orchestrator", orchestratorId: "main" } };
const frame = { frameId: 1, data: "aW1hZ2U=", width: 800, height: 600 };
function fixture() {
  let listener: ((frame: BrowserControlFrame | null) => void) | undefined;
  let invalidate: (() => void) | undefined;
  let keyboard: ((focus: BrowserControlFocus | null) => void) | undefined;
  const controller = { requests: [card], typingRequestId: null as string | null, requestDesktop: jest.fn(async () => "direct"), command: jest.fn(async (_requestId: string, _action: string) => {}), input: jest.fn((_requestId: string, _input: BrowserControlInput, _frameId: number): Promise<void> | undefined => Promise.resolve()), ack: jest.fn(), diagnose: jest.fn(), failDisplay: jest.fn(), watch: jest.fn((_id: string, handler: (frame: BrowserControlFrame | null) => void, onFocus?: (focus: BrowserControlFocus | null) => void, onInvalidate?: () => void) => { listener = handler; keyboard = onFocus; invalidate = onInvalidate; return () => { handler(null); keyboard?.(null); }; }) };
  return { controller, invalidate: () => invalidate?.(), emit: (next: BrowserControlFrame | null) => listener?.(next), emitFocus: (next: BrowserControlFocus | null) => keyboard?.(next) };
}
afterEach(() => jest.restoreAllMocks());
test("Computer gesture can open its new viewer and active toolbar uses accessible icon targets", async () => {
  const f = fixture();
  const entry: BrowserControlRequest = { ...card, target: { kind: "computer" }, scope: "desktop", origin: "Mac全体" };
  const view = await render(<BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={entry} initiallyOpened /></BrowserControlContext.Provider>);
  expect(f.controller.command).toHaveBeenCalledWith("one", "startRemote");
  for (const label of ["文字入力", "全画面", "閉じる", "操作を完了"]) {
    const button = view.getByRole("button", { name: label });
    expect(StyleSheet.flatten(button.props.style)).toMatchObject({ width: 44, height: 44 });
    expect(view.queryByText(label)).toBeNull();
  }
  const icons = view.getAllByTestId("toolbar-icon");
  expect(icons.map((icon) => icon.props.name)).toEqual(["keyboard-outline", "fullscreen", "close", "check"]);
  expect(icons.every((icon) => icon.props.size === 24)).toBe(true);
  await view.unmount();
});

test("desktop scope is explicit and manual typing follows native focus generations", async () => {
  const f = fixture();
  const desktopCard: BrowserControlRequest = { ...card, scope: "desktop", origin: "Mac全体" };
  const content = (status: BrowserControlRequest["status"]) => <BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...desktopCard, status }} /></BrowserControlContext.Provider>;
  const view = await render(content("pending"));
  expect(view.getByText("Mac全体（メイン画面）")).toBeTruthy();
  expect(f.controller.command).not.toHaveBeenCalled();
  await fireEvent.press(view.getByText("リモート操作")); await view.rerender(content("active"));
  await act(async () => { f.emit(frame); f.emitFocus({ editable: false, multiline: false, kind: "text", focusRevision: "os-1" }); });
  await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  expect(view.getByTestId("browser-control-keyboard").props.focusRevision).toBeNull();
  expect(view.queryByText("文字入力には、Mac上の入力欄を選んでください。")).toBeNull();
  expect(view.getByRole("button", { name: "文字入力" }).props.accessibilityState.disabled).toBe(true);
  await act(async () => f.emitFocus({ editable: true, multiline: false, kind: "text", focusRevision: "os-1" }));
  expect(view.queryByText("文字入力には、Mac上の入力欄を選んでください。")).toBeNull();
  await fireEvent.press(view.getByLabelText("文字入力"));
  const keyboard = view.getByTestId("browser-control-keyboard"), localRevision = keyboard.props.focusRevision;
  expect(localRevision).toMatch(/^desktop:/);
  const oldInput = keyboard.props.onInput;
  await fireEvent(keyboard, "input", { nativeEvent: { text: "private desktop input", focusRevision: localRevision } });
  expect(f.controller.input).toHaveBeenLastCalledWith("one", { type: "text", text: "private desktop input", focusRevision: "os-1" }, 1);
  await act(async () => f.emitFocus({ editable: true, multiline: false, kind: "password", focusRevision: "os-2" }));
  expect(view.getByTestId("browser-control-keyboard").props.keyboardOpen).toBe(false);
  expect(view.getByTestId("browser-control-keyboard").props.focusRevision).not.toBe(localRevision);
  await act(async () => oldInput({ nativeEvent: { text: "late private draft", focusRevision: localRevision } }));
  expect(f.controller.input).toHaveBeenCalledTimes(1);
  await fireEvent.press(view.getByLabelText("文字入力"));
  const nextRevision = view.getByTestId("browser-control-keyboard").props.focusRevision;
  expect(nextRevision).not.toBe(localRevision);
  await fireEvent(view.getByTestId("browser-control-keyboard"), "input", { nativeEvent: { key: "Enter", focusRevision: nextRevision } });
  expect(f.controller.input).toHaveBeenLastCalledWith("one", { type: "key", key: "Enter", focusRevision: "os-2" }, 1);
  await act(async () => f.invalidate());
  expect(view.getByTestId("browser-control-keyboard").props.focusRevision).toBeNull();
  await act(async () => oldInput({ nativeEvent: { text: "late private draft", focusRevision: nextRevision } }));
  expect(f.controller.input).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(view.toJSON())).not.toContain("private");
  await fireEvent.press(view.getByLabelText("閉じる"));
  expect(view.queryByLabelText("Macのメイン画面")).toBeNull();
  await view.unmount();
});

test("paste uses the current rendered editable focus without opening the keyboard", async () => {
  const f = fixture();
  const view = await render(<BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...card, status: "active" }} initiallyOpened /></BrowserControlContext.Provider>);
  await act(async () => { f.emit(frame); f.emitFocus({ editable: true, multiline: false, kind: "text", focusRevision: "field" }); });
  expect(view.getByTestId("browser-control-keyboard").props.focusRevision).toBeNull();
  await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  const paste = view.getByTestId("browser-control-keyboard");
  expect(paste.props.keyboardOpen).toBe(false);
  expect(paste.props.accessibilityState.disabled).toBe(false);
  const revision = paste.props.focusRevision;
  await fireEvent(paste, "input", { nativeEvent: { text: "PRIVATE_PASTE", focusRevision: revision } });
  expect(f.controller.input).toHaveBeenCalledWith("one", { type: "text", text: "PRIVATE_PASTE", focusRevision: "field" }, 1);
  await act(async () => f.emitFocus(null));
  expect(view.getByTestId("browser-control-keyboard").props.focusRevision).toBeNull();
  await act(async () => paste.props.onInput({ nativeEvent: { text: "STALE_PASTE", focusRevision: revision } }));
  expect(f.controller.input).toHaveBeenCalledTimes(1);
  await view.unmount();
});

test("starting feedback stays inside the open viewport", async () => {
  const f = fixture(); let entry = card;
  const content = () => <BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={entry} /></BrowserControlContext.Provider>;
  const view = await render(content()); await fireEvent.press(view.getByText("リモート操作"));
  entry = { ...entry, status: "starting" }; await view.rerender(content());
  expect(view.getAllByText("Macに接続中…")).toHaveLength(1);
  expect(within(view.getByTestId("browser-control-screen")).getByText("Macに接続中…")).toBeTruthy();
  entry = { ...entry, status: "active" }; await view.rerender(content());
  await act(async () => f.emit(frame)); await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  expect(view.queryByText("Macに接続中…")).toBeNull();
  await view.unmount();
});

test.each([false, true])("focus and essential notices never add layout rows around the viewport (fullscreen: %s)", async (fullscreen) => {
  const f = fixture(); let entry = card;
  const content = () => <BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={entry} /></BrowserControlContext.Provider>;
  const view = await render(content()); await fireEvent.press(view.getByText("リモート操作"));
  entry = { ...entry, status: "active" }; await view.rerender(content());
  await act(async () => f.emit(frame)); await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  if (fullscreen) { await fireEvent.press(view.getByLabelText("全画面")); await fireEvent(view.getByLabelText("Macのメイン画面"), "load"); }
  const viewportStyle = StyleSheet.flatten(view.getByTestId("browser-control-screen").props.style);
  for (const editable of [false, true, false]) {
    await act(async () => f.emitFocus({ editable, multiline: false, kind: "text", focusRevision: "focus" }));
    expect(view.queryByText("文字入力には、Mac上の入力欄を選んでください。")).toBeNull();
    expect(StyleSheet.flatten(view.getByTestId("browser-control-screen").props.style)).toEqual(viewportStyle);
  }
  entry = { ...entry, inputNotApplied: true, inputStatusUnknown: true }; await view.rerender(content());
  const screen = view.getByTestId("browser-control-screen"), notice = view.getByTestId("browser-control-notice");
  expect(within(screen).getByTestId("browser-control-notice")).toBe(notice);
  expect(notice.props.pointerEvents).toBe("none");
  expect(StyleSheet.flatten(notice.props.style)).toMatchObject({ position: "absolute", top: "auto" });
  for (const message of ["画面が変わったため文字・キーを送信しませんでした。画面を確認して再入力してください。", "直前の操作が反映されたか確認してください。"]) {
    const text = view.getByText(message);
    expect(within(notice).getByText(message)).toBe(text);
    expect(view.getAllByText(message)).toHaveLength(1);
  }
  expect(StyleSheet.flatten(screen.props.style)).toEqual(viewportStyle);
  entry = { ...entry, status: "pending", viewState: "reconnecting" }; await view.rerender(content());
  const loading = view.getByTestId("browser-control-loading");
  expect(loading.props.pointerEvents).toBe("none");
  expect(StyleSheet.flatten(loading.props.style).position).toBe("absolute");
  expect(within(loading).getByTestId("browser-control-spinner")).toBeTruthy(); expect(view.getByText("再接続中…")).toBeTruthy();
  expect(within(view.getByTestId("browser-control-screen")).getByTestId("browser-control-loading")).toBe(loading);
  await view.unmount();
});

test.each([
  ["desktop_relock_unconfirmed", "Macの再ロックを確認できませんでした。Macの状態を確認してください。"],
  ["desktop_app_not_installed", "MacにBitty Desktop Controlをインストールしてください。"],
  ["desktop_app_update_required", "MacのBitty Desktop Controlを更新してください。"],
  ["desktop_display_unavailable", "Macの画面を利用できません。ロックを解除し、画面を点灯してから、もう一度操作を依頼してください。"],
  ["desktop_permission_required", "Macのシステム設定でBitty Desktop Controlの画面収録とアクセシビリティを許可してください。"],
  ["desktop_control_busy", "別の接続で操作中です。現在の操作を終了してから接続してください。"],
] as const)("desktop setup failure %s shows a fixed instruction", async (failureCode, text) => {
  const f = fixture();
  const view = await render(<BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...card, scope: "desktop", status: "failed", failureCode }} /></BrowserControlContext.Provider>);
  expect(view.getByText(text)).toBeTruthy();
  expect(f.controller.command).not.toHaveBeenCalled();
  await view.unmount();
});

test("already displayed identical frames acknowledge new IDs without another native load", async () => {
  const f = fixture(); const content = (status: BrowserControlRequest["status"]) => <BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...card, status }} /></BrowserControlContext.Provider>;
  const view = await render(content("pending")); await fireEvent.press(view.getByText("リモート操作")); await view.rerender(content("active"));
  await act(async () => f.emit(frame)); const oldLoad = view.getByLabelText("Macのメイン画面").props.onLoad;
  expect(f.controller.ack).not.toHaveBeenCalled(); await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  await act(async () => f.emit({ ...frame, frameId: 2 }));
  expect(f.controller.ack.mock.calls).toEqual([["one", 1], ["one", 2]]);
  await act(async () => oldLoad()); expect(f.controller.ack).toHaveBeenCalledTimes(2);
  await act(async () => f.emitFocus({ editable: true, multiline: false, kind: "text", focusRevision: "focus-1" }));
  await fireEvent.press(view.getByLabelText("文字入力"));
  const localRevision = view.getByTestId("browser-control-keyboard").props.focusRevision;
  await fireEvent(view.getByTestId("browser-control-keyboard"), "input", { nativeEvent: { text: "dummy", focusRevision: localRevision } });
  expect(f.controller.input).toHaveBeenLastCalledWith("one", { type: "text", text: "dummy", focusRevision: "focus-1" }, 2);
  await act(async () => f.emit({ ...frame, frameId: 3, width: 1600, height: 1200 }));
  expect(f.controller.ack).toHaveBeenCalledTimes(2); expect(view.getByTestId("browser-control-keyboard").props.focusRevision).toBeNull();
  await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  expect(f.controller.ack).toHaveBeenLastCalledWith("one", 3);
  const priorLoad = view.getByLabelText("Macのメイン画面").props.onLoad;
  await act(async () => { f.emit(null); f.emit({ ...frame, frameId: 4, width: 1600, height: 1200 }); });
  await act(async () => priorLoad()); expect(f.controller.ack).toHaveBeenCalledTimes(3);
  await fireEvent(view.getByLabelText("Macのメイン画面"), "load"); expect(f.controller.ack).toHaveBeenLastCalledWith("one", 4);
  await fireEvent.press(view.getByLabelText("閉じる")); await act(async () => priorLoad()); expect(f.controller.ack).toHaveBeenCalledTimes(4);
  await view.unmount();
});
test("a second frame waits for native decoding and navigation discards queued pixels", async () => {
  const f = fixture();
  const view = await render(<BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...card, status: "active" }} initiallyOpened /></BrowserControlContext.Provider>);
  const image = () => view.getByLabelText("Macのメイン画面");
  await act(async () => { f.emit(frame); f.emit({ ...frame, frameId: 2, data: "Yg==" }); });
  expect(image().props.source.uri).toContain(frame.data);
  expect(f.controller.ack).not.toHaveBeenCalled();
  await fireEvent(image(), "load");
  expect(f.controller.ack.mock.calls).toEqual([["one", 1]]);
  expect(image().props.source.uri).toContain("Yg==");
  await fireEvent(image(), "load");
  expect(f.controller.ack.mock.calls).toEqual([["one", 1], ["one", 2]]);
  await act(async () => { f.emit({ ...frame, frameId: 3 }); f.emit({ ...frame, frameId: 4, data: "Yw==" }); });
  const late = image().props.onLoad;
  await act(async () => { f.emit(null); late(); });
  expect(f.controller.ack).toHaveBeenCalledTimes(2);
  expect(view.queryByLabelText("Macのメイン画面")).toBeNull();
  await view.unmount();
});

test("identical frames before the first native load are not acknowledged early", async () => {
  const f = fixture(); const content = (status: BrowserControlRequest["status"]) => <BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...card, status }} /></BrowserControlContext.Provider>;
  const view = await render(content("pending")); await fireEvent.press(view.getByText("リモート操作")); await view.rerender(content("active"));
  await act(async () => { f.emit(frame); f.emit({ ...frame, frameId: 2 }); }); expect(f.controller.ack).not.toHaveBeenCalled();
  await fireEvent(view.getByLabelText("Macのメイン画面"), "load"); expect(f.controller.ack.mock.calls).toEqual([["one", 2]]); await view.unmount();
});
test("opening is explicit and switching conversations clears the private viewer", async () => {
  const f = fixture();
  function Chat({ selected }: { selected: string }) { return <>{useBrowserControlRequests({ kind: "orchestrator", orchestratorId: selected }).map((r) => <BrowserControlCard key={r.requestId} request={r} />)}</>; }
  const content = (selected: string) => <BrowserControlContext.Provider value={f.controller}><Chat selected={selected} /></BrowserControlContext.Provider>;
  const view = await render(content("main")); expect(f.controller.command).not.toHaveBeenCalled();
  await fireEvent.press(view.getByText("リモート操作")); expect(f.controller.command).toHaveBeenCalledWith("one", "startRemote");
  await view.rerender(content("other")); await view.rerender(content("main"));
  expect(view.queryByLabelText("Macのメイン画面")).toBeNull(); expect(view.queryByTestId("browser-control-keyboard")).toBeNull();
  await view.unmount();
});test("a late Image load after navigation cannot restore old input coordinates or ACK", async () => {
  const f = fixture(); const view = await render(<BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...card, status: "active" }} /></BrowserControlContext.Provider>);
  // Open from pending, then activate; an active card never auto-opens on remount.
  await view.rerender(<BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={card} /></BrowserControlContext.Provider>);
  await fireEvent.press(view.getByText("リモート操作")); await view.rerender(<BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...card, status: "active" }} /></BrowserControlContext.Provider>);
  await act(async () => f.emit(frame)); const onLoad = view.getByLabelText("Macのメイン画面").props.onLoad; const onError = view.getByLabelText("Macのメイン画面").props.onError;
  await act(async () => f.emit(null)); await act(async () => onLoad()); expect(f.controller.ack).not.toHaveBeenCalled(); expect(view.queryByLabelText("Macのメイン画面")).toBeNull();
  await act(async () => f.emit({ ...frame, frameId: 2 })); await act(async () => onError()); expect(view.getByLabelText("Macのメイン画面")).toBeTruthy(); expect(f.controller.command).toHaveBeenCalledTimes(1); expect(f.controller.failDisplay).not.toHaveBeenCalled();
});
test("timeline rows preserve chronological order and original conversation data", async () => {
  const f = fixture(); const messages = [{ role: "user" as const, text: "before", clientOperationId: "one", at: "2026-11-26T00:00:00Z" }, { role: "assistant" as const, text: "after", clientOperationId: "two", at: "2026-11-26T00:02:00Z" }]; const original = JSON.stringify(messages);
  const view = await render(<BrowserControlContext.Provider value={f.controller}><VoiceConversationMessages messages={messages} browserInputs={[card]} /></BrowserControlContext.Provider>);
  const json = JSON.stringify(view.toJSON()); expect(json.indexOf("before")).toBeLessThan(json.indexOf("browser-control-one")); expect(json.indexOf("browser-control-one")).toBeLessThan(json.indexOf("after")); expect(JSON.stringify(messages)).toBe(original);
});
test("pausing under another chat closes the view and reopening starts with one tap", async () => {
  const f = fixture(); const content = (status: BrowserControlRequest["status"]) => <BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...card, status }} /></BrowserControlContext.Provider>;
  const view = await render(content("pending")); await fireEvent.press(view.getByText("リモート操作"));
  await view.rerender(content("active")); await act(async () => f.emit(frame));
  await view.rerender(content("pending")); expect(view.queryByLabelText("Macのメイン画面")).toBeNull();
  expect(f.controller.command).toHaveBeenCalledTimes(1);
  await fireEvent.press(view.getByText("リモート操作")); expect(f.controller.command).toHaveBeenCalledTimes(2);
  expect(f.controller.watch).toHaveBeenCalledTimes(2); await view.unmount();
});
test("a current image decode failure reports a fixed display failure", async () => {
  const f = fixture(); const content = (status: BrowserControlRequest["status"]) => <BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...card, status }} /></BrowserControlContext.Provider>;
  const view = await render(content("pending")); await fireEvent.press(view.getByText("リモート操作")); await view.rerender(content("active"));
  await act(async () => f.emit(frame)); await fireEvent(view.getByLabelText("Macのメイン画面"), "error", { nativeEvent: { error: "PRIVATE_ERROR" } });
  expect(f.controller.failDisplay).toHaveBeenCalledWith("one", "render_failed");
  expect(JSON.stringify(view.toJSON())).not.toContain("PRIVATE_ERROR"); await view.unmount();
});

// Exercise the real GestureDetector registry and RNGH event receiver, with only the native bridge mocked.
async function touchFixture(request = card) {
  const f = fixture();
  const content = (status: BrowserControlRequest["status"]) => <BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...request, status }} /></BrowserControlContext.Provider>;
  const view = await render(content("pending")); await fireEvent.press(view.getByText("リモート操作")); await view.rerender(content("active"));
  const pan = () => getByGestureTestId("browser-control-pan-one");
  const tap = () => getByGestureTestId("browser-control-tap-one");
  const longPress = () => getByGestureTestId("browser-control-long-press-one") as LongPressGesture;
  expect(pan().config.enabled).toBe(false);
  await act(async () => f.emit(frame)); await fireEvent(view.getByLabelText(request.scope === "desktop" ? "Macのメイン画面" : "Macのメイン画面"), "load");
  await fireEvent(view.getByTestId("browser-control-screen"), "layout", { nativeEvent: { layout: { width: 200 } } });
  expect(pan().config).toMatchObject({ enabled: true, minDist: 0, runOnJS: true, needsPointerData: true });
  expect(tap().config).toMatchObject({ enabled: true, maxDist: 5, runOnJS: true });
  const state = async (kind: "pan" | "tap" | "longPress", state: number, oldState: number, x = 50, y = 75) => {
    await act(async () => onGestureHandlerEvent({ handlerTag: (kind === "pan" ? pan() : kind === "tap" ? tap() : longPress()).handlerTag,
      state, oldState, numberOfPointers: 1, pointerType: PointerType.TOUCH, x, y } as Parameters<typeof onGestureHandlerEvent>[0]));
  };
  const touch = async (eventType: typeof TouchEventType[keyof typeof TouchEventType], allTouches: TouchData[], changedTouches = allTouches, numberOfTouches = allTouches.length) => {
    await act(async () => onGestureHandlerEvent({ handlerTag: pan().handlerTag, state: State.ACTIVE, eventType,
      numberOfTouches, allTouches, changedTouches, pointerType: PointerType.TOUCH }));
  };
  const click = async (panFirst = true, x = 50, y = 75) => {
    await state("tap", State.BEGAN, State.UNDETERMINED, x, y);
    if (panFirst) await state("pan", State.FAILED, State.BEGAN);
    await state("tap", State.ACTIVE, State.BEGAN, x, y); await state("tap", State.END, State.ACTIVE, x, y);
    if (!panFirst) await state("pan", State.FAILED, State.BEGAN);
  };
  return { ...f, view, pan, tap, longPress, state, touch, click };
}
const finger = (id: number, x: number, y: number): TouchData => ({ id, x, y, absoluteX: x + 100, absoluteY: y + 200 });
test("gesture diagnostics trace native recognition and commit without coordinates or replacing its handler", async () => {
  const f = await touchFixture();
  expect(f.controller.diagnose.mock.calls.filter(([, phase]) => phase === "gesture_ready")).toEqual([
    ["one", "gesture_ready", { ready: false }], ["one", "gesture_ready", { ready: true }],
  ]);
  const handler = f.pan().handlerTag; f.controller.diagnose.mockClear();
  await act(async () => f.emit({ ...frame, frameId: 2 }));
  expect(f.pan().handlerTag).toBe(handler); expect(f.controller.watch).toHaveBeenCalledTimes(1);
  expect(f.controller.diagnose).not.toHaveBeenCalled();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]);
  await f.state("longPress", State.BEGAN, State.UNDETERMINED);
  await f.state("tap", State.FAILED, State.BEGAN);
  await f.state("longPress", State.ACTIVE, State.BEGAN);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 50, 75)], undefined, 0);
  await f.state("longPress", State.END, State.ACTIVE);
  expect(f.controller.diagnose.mock.calls.map(([, phase]) => phase)).toEqual([
    "gesture_touch_begin", "long_press_begin", "long_press_active", "contextmenu_requested", "long_press_end", "long_press_finalized",
  ]);
  expect(f.controller.diagnose).toHaveBeenCalledWith("one", "long_press_active", expect.objectContaining({ reason: "accepted", hadGesture: true }));
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "contextmenu", x: 0.5, y: 0.5 }, 2]]);
  expect(JSON.stringify(f.controller.diagnose.mock.calls)).not.toMatch(/"(?:absoluteX|absoluteY|localX|localY|x|y|data|text|url)"/i);
  await f.view.unmount();
});

test("native failure before activation and pan state loss have distinct diagnostic traces", async () => {
  const f = await touchFixture(); f.controller.diagnose.mockClear();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]);
  await f.state("longPress", State.BEGAN, State.UNDETERMINED);
  await f.state("longPress", State.FAILED, State.BEGAN);
  expect(f.controller.diagnose.mock.calls.map(([, phase]) => phase)).toEqual(["gesture_touch_begin", "long_press_begin", "long_press_finalized"]);
  expect(f.controller.diagnose).toHaveBeenLastCalledWith("one", "long_press_finalized", expect.objectContaining({ state: State.FAILED, success: false }));
  f.controller.diagnose.mockClear();
  await f.state("pan", State.FAILED, State.BEGAN);
  await f.state("longPress", State.ACTIVE, State.BEGAN);
  expect(f.controller.diagnose.mock.calls).toEqual([
    ["one", "pan_finalized", { state: State.FAILED, hadGesture: true }],
    ["one", "long_press_active", { reason: "no_gesture", state: State.ACTIVE, durationMs: undefined, pointers: 1, hadGesture: false }],
  ]);
  expect(f.controller.input).not.toHaveBeenCalled();
  await f.view.unmount();
});

test("cursor motion diagnoses its first threshold once and rejects a delayed activation", async () => {
  const f = await touchFixture(); f.controller.diagnose.mockClear();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 53, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 60, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 70, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 80, 75)]);
  await f.state("longPress", State.ACTIVE, State.BEGAN);
  await f.state("longPress", State.CANCELLED, State.ACTIVE);
  expect(f.controller.diagnose.mock.calls.filter(([, phase]) => phase === "gesture_touch_begin")).toHaveLength(1);
  expect(f.controller.diagnose.mock.calls.filter(([, phase]) => phase === "pan_motion_started")).toHaveLength(1);
  expect(f.controller.diagnose).toHaveBeenCalledWith("one", "long_press_active", expect.objectContaining({ reason: "moved" }));
  expect(f.controller.input.mock.calls.map(([, input]) => input.type)).toEqual(["move", "move", "move"]);
  await f.view.unmount();
});

test("a desktop click discards the open keyboard draft before changing the OS focus", async () => {
  const f = await touchFixture({ ...card, scope: "desktop", origin: "Mac全体" });
  await act(async () => f.emitFocus({ editable: true, multiline: false, kind: "text", focusRevision: "os-1" }));
  await fireEvent.press(f.view.getByLabelText("文字入力"));
  const keyboard = f.view.getByTestId("browser-control-keyboard");
  const oldInput = keyboard.props.onInput, revision = keyboard.props.focusRevision;
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]); await f.click();
  expect(f.view.getByTestId("browser-control-keyboard").props.keyboardOpen).toBe(false);
  expect(f.view.getByTestId("browser-control-keyboard").props.focusRevision).not.toBe(revision);
  await act(async () => oldInput({ nativeEvent: { text: "old private draft", focusRevision: revision } }));
  expect(f.controller.input.mock.calls.map(([, input]) => input.type)).toEqual(["down", "up"]);
  await f.view.unmount();
});
async function armDrag(f: Awaited<ReturnType<typeof touchFixture>>, x = 50, y = 75) {
  jest.spyOn(Date, "now").mockReturnValue(1000);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, x, y)]); await f.click(true, x, y);
  f.controller.input.mockClear();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, x, y)]);
}
test("a stationary hold immediately after a tap right-clicks before release", async () => {
  const f = await touchFixture(); await armDrag(f);
  await f.state("longPress", State.ACTIVE, State.BEGAN);
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "contextmenu", x: 0.5, y: 0.5 }, 1]]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 50, 75)], undefined, 0);
  await f.state("longPress", State.END, State.ACTIVE);
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "contextmenu", x: 0.5, y: 0.5 }, 1]]);
  await f.view.unmount();
});
test("moving after a stationary second-tap right click stays a hover", async () => {
  const f = await touchFixture(); await armDrag(f);
  await f.state("longPress", State.ACTIVE, State.BEGAN);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 70, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 70, 75)], undefined, 0);
  await f.state("longPress", State.END, State.ACTIVE, 70, 75);
  expect(f.controller.input.mock.calls).toEqual([
    ["one", { type: "contextmenu", x: 0.5, y: 0.5 }, 1],
    ["one", { type: "move", x: 0.6, y: 0.5 }, 1],
  ]);
  await f.view.unmount();
});
test.each([true, false])("native taps survive stationary pan failure before/after recognition: %s", async (panFirst) => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]); await f.click(panFirst);
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "down", x: 0.5, y: 0.5 }, 1], ["one", { type: "up", x: 0.5, y: 0.5 }, 1]]);
  await f.view.unmount();
});
function holdClickAnimation() {
  const fade = { start: jest.fn(), stop: jest.fn(), reset: jest.fn() };
  jest.spyOn(Animated, "timing").mockReturnValue(fade);
  return fade;
}
test("click feedback stays at the queued cursor position and restarts on right click without waiting for the Mac", async () => {
  const f = await touchFixture();
  f.controller.input.mockReturnValue(new Promise(() => {}));
  const fade = holdClickAnimation();
  const ripple = () => f.view.getByTestId("browser-control-click");
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]); await f.click();
  expect(ripple().props.pointerEvents).toBe("none");
  expect(StyleSheet.flatten(ripple().props.style)).toMatchObject({ left: 100, top: 75 });
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 100, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 130, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 130, 75)], undefined, 0);
  await f.state("pan", State.END, State.ACTIVE);
  expect(StyleSheet.flatten(f.view.getByTestId("browser-control-cursor").props.style).left).toBe(130);
  expect(StyleSheet.flatten(ripple().props.style).left).toBe(100);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]);
  await f.state("longPress", State.ACTIVE, State.BEGAN);
  expect(fade.start).toHaveBeenCalledTimes(2);
  expect(fade.stop).toHaveBeenCalledTimes(1);
  await act(async () => fade.start.mock.calls[0][0]({ finished: true }));
  expect(StyleSheet.flatten(ripple().props.style).left).toBe(130);
  await act(async () => fade.start.mock.calls[1][0]({ finished: true }));
  expect(f.view.queryByTestId("browser-control-click")).toBeNull();
  await f.view.unmount();
});
test("a rejected tap and a double-tap drag do not trigger click feedback", async () => {
  const f = await touchFixture();
  const timing = jest.spyOn(Animated, "timing");
  f.controller.input.mockReturnValueOnce(undefined);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]); await f.click();
  expect(timing).not.toHaveBeenCalled();
  await armDrag(f);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 75, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 75, 75)], undefined, 0);
  expect(timing).toHaveBeenCalledTimes(1);
  await f.view.unmount();
});
test("ordinary finger motion moves the cursor without pressing a mouse button", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 20, 40)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 50, 55)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 50, 55)], undefined, 0); await f.state("pan", State.END, State.ACTIVE); await f.click();
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "move", x: 0.65, y: 0.6 }, 1]]);
  expect(StyleSheet.flatten(f.view.getByTestId("browser-control-cursor").props.style)).toMatchObject({ left: 130, top: 90 });
  expect(StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style)).toMatchObject({ width: 200, height: 150, left: 0, top: 0 });
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 150, 120)]); await f.click(true, 150, 120);
  expect(f.controller.input.mock.calls.slice(-2)).toEqual([["one", { type: "down", x: 0.65, y: 0.6 }, 1], ["one", { type: "up", x: 0.65, y: 0.6 }, 1]]);
  await f.view.unmount();
});
test.each([{ elapsed: 301, distance: 0 }, { elapsed: 100, distance: 50 }])("a later or distant finger movement after a click remains a hover: %j", async ({ elapsed, distance }) => {
  const f = await touchFixture(); const now = jest.spyOn(Date, "now").mockReturnValue(1000);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]); await f.click(); f.controller.input.mockClear();
  now.mockReturnValue(1000 + elapsed);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50 + distance, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 60 + distance, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 60 + distance, 75)], undefined, 0); await f.state("pan", State.END, State.ACTIVE);
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "move", x: 0.55, y: 0.5 }, 1]]);
  await f.view.unmount();
});
test("a stationary second tap clicks without leaving a held mouse button", async () => {
  const f = await touchFixture(); await armDrag(f);
  expect(f.controller.input).not.toHaveBeenCalled(); await f.click();
  expect(f.controller.input.mock.calls.map((call) => call[1].type)).toEqual(["down", "up"]);
  await f.view.unmount();
});
test("adding a second finger before a double-tap drag moves does not press or release the mouse", async () => {
  const f = await touchFixture(); await armDrag(f);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 53, 75)]); expect(f.controller.input).not.toHaveBeenCalled();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 53, 75), finger(1, 153, 75)], [finger(1, 153, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 53, 65), finger(1, 153, 65)]);
  expect(f.controller.input.mock.calls.map((call) => call[1].type)).toEqual(["scroll"]);
  await f.view.unmount();
});
test("native continuous touch dispatch scrolls and double-tap drags, with one mouse release", async () => {
  const f = await touchFixture(); await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 30, 75), finger(1, 70, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 30, 25), finger(1, 70, 25)]); await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 30, 25), finger(1, 70, 25)], undefined, 0);
  await f.state("pan", State.END, State.ACTIVE); await f.click();
  expect(f.controller.input).toHaveBeenCalledTimes(1); expect(f.controller.input.mock.calls[0][1]).toMatchObject({ type: "scroll", x: 0.5, y: 0.5, deltaX: 0 }); expect((f.controller.input.mock.calls[0][1] as { deltaY: number }).deltaY).toBeCloseTo(200);
  const tag = f.pan().handlerTag;
  await armDrag(f); await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 100, 75)]);
  await act(async () => f.emit({ ...frame, frameId: 2 })); expect(f.pan().handlerTag).toBe(tag);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 100, 75)], undefined, 0); await f.state("pan", State.END, State.ACTIVE); await f.click();
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "down", x: 0.5, y: 0.5 }, 1], ["one", { type: "move", x: 0.75, y: 0.5 }, 1], ["one", { type: "up", x: 0.75, y: 0.5 }, 2]]);
  await f.view.unmount();
});
test("batched two-finger touch scrolls without a mode switch or a click", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 30, 75), finger(1, 70, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 30, 25), finger(1, 70, 25)]);
  expect(f.controller.input.mock.calls[0][1]).toMatchObject({ type: "scroll", x: 0.5, deltaX: 0 }); expect((f.controller.input.mock.calls[0][1] as { deltaY: number }).deltaY).toBeCloseTo(200);
  // Native iOS UP retains the lifted pointer in allTouches.
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 30, 25), finger(1, 70, 25)], [finger(1, 70, 25)], 1);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 100, 100)]); await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 100, 100)], undefined, 0);
  await f.click(); expect(f.controller.input).toHaveBeenCalledTimes(1); await f.view.unmount();
});
test("adding a second finger finishes an existing drag and never resumes it on finger lift", async () => {
  const f = await touchFixture();
  await armDrag(f); await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 75, 75)]);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 75, 75), finger(1, 125, 75)], [finger(1, 125, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 75, 25), finger(1, 125, 25)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 75, 25), finger(1, 125, 25)], [finger(1, 125, 25)], 1);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 150, 25)]); await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 150, 25)], undefined, 0); await f.click();
  expect(f.controller.input.mock.calls.map((call) => call[1].type)).toEqual(["down", "move", "up", "scroll"]); await f.view.unmount();
});
test("native cancellation releases drag; frame invalidation cannot restart held fingers", async () => {
  const f = await touchFixture();
  await armDrag(f); await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 75, 75)]);
  await f.state("pan", State.CANCELLED, State.ACTIVE); await f.state("tap", State.CANCELLED, State.BEGAN);
  expect(f.controller.input.mock.calls.map((call) => call[1].type)).toEqual(["down", "move", "up"]); f.controller.input.mockClear();
  await armDrag(f); await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 75, 75)]);
  await act(async () => f.emit(null)); expect(f.pan().config.enabled).toBe(false);
  await act(async () => f.emit({ ...frame, frameId: 2 })); await fireEvent(f.view.getByLabelText("Macのメイン画面"), "load");
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 100, 75)]);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 100, 75), finger(1, 150, 75)], [finger(1, 150, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 100, 25), finger(1, 150, 25)]); await f.click();
  expect(f.controller.input.mock.calls.map((call) => call[1].type)).toEqual(["down", "move"]); await f.view.unmount();
});
test("a second finger without any movement cannot become a native tap", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75), finger(1, 100, 75)], [finger(1, 100, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 50, 75), finger(1, 100, 75)], [finger(1, 100, 75)], 1);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 50, 75)], undefined, 0); await f.click();
  expect(f.controller.input).not.toHaveBeenCalled(); await f.view.unmount();
});
test("a cancelled stationary native tap never clicks", async () => {
  const f = await touchFixture(); await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]);
  const timing = jest.spyOn(Animated, "timing");
  await f.state("pan", State.CANCELLED, State.BEGAN); await f.state("tap", State.CANCELLED, State.BEGAN);
  expect(timing).not.toHaveBeenCalled();
  expect(f.controller.input).not.toHaveBeenCalled(); await f.view.unmount();
});

test("pinch zoom is local, keeps its center, and scales relative pointer movement", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75), finger(1, 150, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 0, 75), finger(1, 200, 75)]);
  expect(StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style)).toMatchObject({ width: 400, height: 300, left: -100, top: -75 });
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 0, 75), finger(1, 200, 75)], undefined, 0);
  await f.state("pan", State.END, State.ACTIVE); await f.click();
  expect(f.controller.input).not.toHaveBeenCalled();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]); await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 100, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 100, 75)], undefined, 0); await f.state("pan", State.END, State.ACTIVE);
  holdClickAnimation();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]); await f.click();
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "move", x: 0.625, y: 0.5 }, 1], ["one", { type: "down", x: 0.625, y: 0.5 }, 1], ["one", { type: "up", x: 0.625, y: 0.5 }, 1]]);
  expect(StyleSheet.flatten(f.view.getByTestId("browser-control-click").props.style)).toMatchObject({ left: 100, top: 75 });
  f.controller.input.mockClear();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75), finger(1, 150, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 75, 75), finger(1, 125, 75)]);
  expect(StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style)).toMatchObject({ width: 200, height: 150, left: 0, top: 0 });
  expect(f.controller.input).not.toHaveBeenCalled();
  await f.view.unmount();
});

test.each([40, 180, 360])("an incremental outward pinch starts directly with one anchored finger and %spt spacing", async (spacing) => {
  const f = await touchFixture();
  await fireEvent(f.view.getByTestId("browser-control-screen"), "layout", { nativeEvent: { layout: { width: 600, height: 450 } } });
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 30, 75), finger(1, 30 + spacing, 75)]);
  for (const movement of [4, 8, 12, 20, 40]) {
    await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 30, 75), finger(1, 30 + spacing + movement, 75)]);
    expect(f.controller.input).not.toHaveBeenCalled();
  }
  expect(StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style).width).toBeCloseTo(600 * (spacing + 40) / spacing);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 30, 75), finger(1, 70 + spacing, 75)], undefined, 0);
  await f.state("pan", State.END, State.ACTIVE); await f.click();
  expect(f.controller.input).not.toHaveBeenCalled(); await f.view.unmount();
});

test("an incremental inward pinch also waits for distance evidence instead of becoming a scroll", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75), finger(1, 150, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 0, 75), finger(1, 200, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 0, 75), finger(1, 200, 75)], undefined, 0); await f.state("pan", State.END, State.ACTIVE);
  await fireEvent(f.view.getByTestId("browser-control-screen"), "layout", { nativeEvent: { layout: { width: 600, height: 450 } } });
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 30, 75), finger(1, 390, 75)]);
  for (const movement of [4, 8, 12, 20, 40]) {
    await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 30, 75), finger(1, 390 - movement, 75)]);
    expect(f.controller.input).not.toHaveBeenCalled();
  }
  expect(StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style).width).toBeCloseTo(1200 * 320 / 360);
  await f.view.unmount();
});

test("parallel two-finger motion still scrolls with small finger-distance jitter", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 10, 75), finger(1, 190, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 10, 69), finger(1, 191, 69)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 10, 63), finger(1, 190, 63)]);
  expect(f.controller.input.mock.calls.map((call) => call[1].type)).toEqual(["scroll", "scroll"]);
  expect(StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style).width).toBe(200);
  await f.view.unmount();
});

test("pinch can move the enlarged view, clamps its edges, and does not turn into page scrolling", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75), finger(1, 150, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 0, 75), finger(1, 200, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 400, 75), finger(1, 600, 75)]);
  expect(StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style)).toMatchObject({ width: 400, left: 0 });
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, -400, 75), finger(1, -200, 75)]);
  expect(StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style)).toMatchObject({ left: -200 });
  expect(f.controller.input).not.toHaveBeenCalled(); await f.view.unmount();
});

test("an off-center pinch keeps its target and moves an otherwise hidden cursor into the visible image", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 15, 75), finger(1, 35, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, -15, 75), finger(1, 65, 75)]);
  expect(StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style)).toMatchObject({ width: 800, left: -75 });
  const cursor = StyleSheet.flatten(f.view.getByTestId("browser-control-cursor").props.style);
  expect(cursor.left).toBeCloseTo(176); expect(cursor.top).toBeCloseTo(75); expect(f.controller.input).not.toHaveBeenCalled();
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, -15, 75), finger(1, 65, 75)], undefined, 0); await f.state("pan", State.END, State.ACTIVE);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]); await f.click();
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "down", x: 251 / 800, y: 0.5 }, 1], ["one", { type: "up", x: 251 / 800, y: 0.5 }, 1]]);
  expect(f.controller.watch).toHaveBeenCalledTimes(1); expect(f.controller.command).toHaveBeenCalledTimes(1);
  await f.view.unmount();
});

test("small pointer movements immediately pan the zoomed view around its center", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75), finger(1, 150, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 0, 75), finger(1, 200, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 0, 75), finger(1, 200, 75)], undefined, 0); await f.state("pan", State.END, State.ACTIVE);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 40)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 60, 55)]);
  const image = StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style);
  const cursor = StyleSheet.flatten(f.view.getByTestId("browser-control-cursor").props.style);
  expect(image.left).toBeCloseTo(-110); expect(image.top).toBeCloseTo(-90);
  expect(cursor.left).toBeCloseTo(100); expect(cursor.top).toBeCloseTo(75);
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "move", x: 0.525, y: 0.55 }, 1]]);
  expect(f.controller.watch).toHaveBeenCalledTimes(1); expect(f.controller.command).toHaveBeenCalledTimes(1);
  await f.view.unmount();
});

test("center-follow stops at page boundaries while horizontal page scrolling remains a wheel", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75), finger(1, 150, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 0, 75), finger(1, 200, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 0, 75), finger(1, 200, 75)], undefined, 0); await f.state("pan", State.END, State.ACTIVE);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 40)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 150, 140)]);
  expect(f.controller.input.mock.calls[0][1]).toMatchObject({ type: "move", x: 0.75 });
  let image = StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style);
  expect(image.left).toBeCloseTo(-200); expect(image.top).toBeCloseTo(-150);
  const cursor = StyleSheet.flatten(f.view.getByTestId("browser-control-cursor").props.style);
  expect(cursor.left).toBeCloseTo(100); expect(cursor.top).toBeCloseTo(100);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 150, 140)], undefined, 0); await f.state("pan", State.END, State.ACTIVE);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75), finger(1, 150, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 25, 75), finger(1, 125, 75)]);
  expect(f.controller.input.mock.calls[1][1]).toMatchObject({ type: "scroll", x: 0.75, deltaX: 50, deltaY: 0 });
  image = StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style);
  expect(image.left).toBeCloseTo(-200); expect(image.top).toBeCloseTo(-150);
  expect(f.controller.watch).toHaveBeenCalledTimes(1); expect(f.controller.command).toHaveBeenCalledTimes(1);
  await f.view.unmount();
});

test("keyboard layout changes keep the pointer visible without input or another connection", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75), finger(1, 150, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 0, 75), finger(1, 200, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 0, 75), finger(1, 200, 75)], undefined, 0); await f.state("pan", State.END, State.ACTIVE);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 40)]); await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 50, 91)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 50, 91)], undefined, 0); await f.state("pan", State.END, State.ACTIVE); f.controller.input.mockClear();
  await fireEvent(f.view.getByTestId("browser-control-screen"), "layout", { nativeEvent: { layout: { width: 200, height: 30 } } });
  const cursor = StyleSheet.flatten(f.view.getByTestId("browser-control-cursor").props.style);
  expect(cursor.top).toBeGreaterThan(0); expect(cursor.top).toBeLessThan(30); expect(f.controller.input).not.toHaveBeenCalled();
  expect(f.controller.watch).toHaveBeenCalledTimes(1); expect(f.controller.command).toHaveBeenCalledTimes(1);
  await f.view.unmount();
});

test("parallel two-finger scrolling uses the displayed scale and keyboard layout preserves zoom", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75), finger(1, 150, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 0, 75), finger(1, 200, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 0, 75), finger(1, 200, 75)], undefined, 0); await f.state("pan", State.END, State.ACTIVE);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75), finger(1, 150, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 50, 50), finger(1, 150, 50)]);
  expect(f.controller.input).toHaveBeenCalledTimes(1);
  expect(f.controller.input.mock.calls[0][1]).toMatchObject({ type: "scroll", deltaX: 0, deltaY: 50 });
  await fireEvent(f.view.getByTestId("browser-control-screen"), "layout", { nativeEvent: { layout: { width: 200, height: 100 } } });
  const imageStyle = StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style);
  expect(imageStyle.width).toBeCloseTo(800 / 3); expect(imageStyle.height).toBeCloseTo(200);
  await f.view.unmount();
});

test("adding a pinching finger releases a remote drag once and never clicks or scrolls", async () => {
  const f = await touchFixture();
  await armDrag(f); await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 75, 75)]);
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 75, 75), finger(1, 125, 75)], [finger(1, 125, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 50, 75), finger(1, 150, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 50, 75), finger(1, 150, 75)], [finger(1, 150, 75)], 1);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 100, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 100, 75)], undefined, 0); await f.state("pan", State.END, State.ACTIVE); await f.click();
  expect(f.controller.input.mock.calls.map((call) => call[1].type)).toEqual(["down", "move", "up"]);
  await f.view.unmount();
});

test("fullscreen retains one controller, fences the old display, and maps the fitted image instead of letterboxing", async () => {
  const f = await touchFixture();
  await act(async () => f.emitFocus({ editable: true, multiline: false, kind: "text", focusRevision: "field" }));
  const oldLoad = f.view.getByLabelText("Macのメイン画面").props.onLoad;
  const oldError = f.view.getByLabelText("Macのメイン画面").props.onError;
  const oldInput = f.view.getByTestId("browser-control-keyboard").props.onInput;
  await fireEvent.press(f.view.getByLabelText("全画面"));
  expect(f.view.getByTestId("browser-control-fullscreen").props.presentationStyle).toBe("fullScreen");
  expect(f.view.getAllByLabelText("Macのメイン画面")).toHaveLength(1); expect(f.view.getAllByTestId("browser-control-keyboard")).toHaveLength(1);
  expect(f.controller.watch).toHaveBeenCalledTimes(1); expect(f.controller.command).toHaveBeenCalledTimes(1);
  const ackCount = f.controller.ack.mock.calls.length;
  await act(async () => { oldLoad(); oldError(); oldInput({ nativeEvent: { focusRevision: "field", text: "old private commit" } }); });
  expect(f.controller.ack).toHaveBeenCalledTimes(ackCount); expect(f.controller.failDisplay).not.toHaveBeenCalled(); expect(f.controller.input).not.toHaveBeenCalled();
  await fireEvent(f.view.getByTestId("browser-control-screen"), "layout", { nativeEvent: { layout: { width: 400, height: 600 } } });
  await fireEvent(f.view.getByLabelText("Macのメイン画面"), "load");
  expect(StyleSheet.flatten(f.view.getByLabelText("Macのメイン画面").props.style)).toMatchObject({ width: 400, height: 300, left: 0, top: 150 });
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 100, 50)]); await f.click(true, 100, 50);
  expect(f.controller.input).not.toHaveBeenCalled();
  holdClickAnimation();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 100, 300)]); await f.click(true, 100, 300);
  expect(StyleSheet.flatten(f.view.getByTestId("browser-control-click").props.style)).toMatchObject({ left: 200, top: 300 });
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "down", x: 0.5, y: 0.5 }, 1], ["one", { type: "up", x: 0.5, y: 0.5 }, 1]]);
  await fireEvent.press(f.view.getByLabelText("インラインに戻す"));
  expect(f.view.queryByTestId("browser-control-click")).toBeNull();
  expect(f.view.queryByTestId("browser-control-fullscreen")).toBeNull(); expect(f.view.getAllByLabelText("Macのメイン画面")).toHaveLength(1);
  expect(f.controller.watch).toHaveBeenCalledTimes(1); expect(f.controller.command).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(f.view.toJSON())).not.toContain("old private commit");
  await f.view.unmount();
});

test("fullscreen switch releases a held drag and suppresses stale input until its new image loads", async () => {
  const f = await touchFixture();
  await armDrag(f); await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 75, 75)]);
  await fireEvent.press(f.view.getByLabelText("全画面"));
  expect(f.controller.input.mock.calls.map((call) => call[1].type)).toEqual(["down", "move", "up"]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 100, 75)]); await f.click();
  expect(f.controller.input).toHaveBeenCalledTimes(3); await f.view.unmount();
});

test("browser typing is scoped to the original conversation without exposing focus metadata", async () => {
  const f = fixture(); f.controller.typingRequestId = "one";
  function Composer({ selected }: { selected: string }) {
    const requests = useBrowserControlRequests({ kind: "orchestrator", orchestratorId: selected });
    return <Text>{useBrowserControlTyping(requests) ? "hidden" : "composer"}</Text>;
  }
  const content = (selected: string) => <BrowserControlContext.Provider value={f.controller}><Composer selected={selected} /></BrowserControlContext.Provider>;
  const view = await render(content("main")); expect(view.getByText("hidden")).toBeTruthy();
  await view.rerender(content("other")); expect(view.getByText("composer")).toBeTruthy();
  f.controller.typingRequestId = null; await view.rerender(content("main")); expect(view.getByText("composer")).toBeTruthy();
  await view.unmount();
});


test("finishing retains the view until queued input and the finish command settle", async () => {
  const f = await touchFixture(); let finish: (() => void) | undefined;
  f.controller.command.mockImplementation(async (_id: string, action: string) => { if (action === "finish") await new Promise<void>((resolve) => { finish = resolve; }); });
  await fireEvent.press(f.view.getByLabelText("操作を完了"));
  expect(f.view.getByLabelText("Macのメイン画面")).toBeTruthy();
  expect(f.controller.watch).toHaveBeenCalledTimes(1);
  await act(async () => finish?.());
  expect(f.view.queryByLabelText("Macのメイン画面")).toBeNull();
  await f.view.unmount();
});

test("a reconnectable card shows the uncertainty warning before reopening", async () => {
  const f = fixture(); const view = await render(<BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...card, inputStatusUnknown: true }} /></BrowserControlContext.Provider>);
  expect(view.getByText("直前の操作が反映されたか確認してください。")).toBeTruthy();
  expect(view.getByText("リモート操作")).toBeTruthy();
  await view.unmount();
});


test("the chat card drains private typing before finish and reopens through PIN without another tap", async () => {
  const previous = AppState.currentState; AppState.currentState = "active";
  jest.spyOn(AppState, "addEventListener").mockImplementation(() => ({ remove: jest.fn() }));
  const handlers = new Map<string, (message: any) => void>();
  let finishInput: (() => void) | undefined;
  const request = jest.fn(async (message: any) => {
    const action = message.payload.action;
    if (action === "input") await new Promise<void>((resolve) => { finishInput = resolve; });
    return { channel: "control", op: "browser.control.command.result", payload: { status: action === "finish" ? "completed" : "active" } };
  });
  const send = jest.fn();
  const manager = { request, send, connect: jest.fn(async () => {}), getSnapshot: () => ({ url: "wss://example.com/runner-ws", connected: true, generation: 1, connectionOptionsGeneration: 1 }),
    subscribe: ({ op }: { op: string }, listener: (message: any) => void) => { handlers.set(op, listener); return () => handlers.delete(op); },
    subscribeSnapshot: () => () => {},
  } as unknown as RunnerWebSocketManager;
  function Chat() { const controller = useBrowserControl(manager); return <BrowserControlContext.Provider value={controller}>{controller.requests.map((entry) => <BrowserControlCard key={entry.requestId} request={entry} />)}</BrowserControlContext.Provider>; }
  const view = await render(<Chat />);
  const emit = (op: string, payload: unknown) => handlers.get(`browser.control.${op}`)?.({ channel: "control", op: `browser.control.${op}`, payload });
  await act(async () => emit("request", card));
  await fireEvent.press(view.getByText("リモート操作"));
  const controlId = request.mock.calls[0][0].payload.controlId;
  await act(async () => emit("frame", { requestId: "one", controlId, ...frame }));
  await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  await act(async () => emit("focus", { requestId: "one", controlId, editable: true, multiline: false, kind: "text", focusRevision: "field-1" }));
  await fireEvent.press(view.getByLabelText("文字入力"));
  const localRevision = view.getByTestId("browser-control-keyboard").props.focusRevision;
  await fireEvent(view.getByTestId("browser-control-keyboard"), "input", { nativeEvent: { text: "private queued text", focusRevision: localRevision } });
  await fireEvent.press(view.getByLabelText("操作を完了"));
  expect(request.mock.calls.map(([message]) => message.payload.action)).toEqual(["startRemote", "input"]);
  expect(view.getByLabelText("Macのメイン画面")).toBeTruthy();
  await act(async () => finishInput?.());
  expect(request.mock.calls.map(([message]) => message.payload.action)).toEqual(["startRemote", "input", "finish"]);
  expect(view.queryByLabelText("Macのメイン画面")).toBeNull();
  expect(view.getByText("Macの操作を終了しました")).toBeTruthy();
  expect(send.mock.calls.some(([message]) => message.payload?.action === "pause")).toBe(false);
  expect(JSON.stringify(view.toJSON())).not.toContain("private queued text");
  expect(view.queryByText("キャンセル")).toBeNull();
  const pinKey = "B".repeat(87) + "=";
  request.mockImplementationOnce(async () => ({ channel: "control", op: "browser.control.command.result", payload: { status: "active", pinKey } }));
  await fireEvent.press(view.getByText("リモート操作"));
  expect(request.mock.calls.at(-1)![0].payload).toMatchObject({ action: "startRemote", target: card.target });
  expect(view.queryByTestId("browser-control-screen")).toBeNull();
  expect(view.getByText(/手元のMac/)).toBeTruthy();
  await fireEvent(view.getByTestId("desktop-pin"), "sealed", { nativeEvent: { sealed: "A".repeat(120) } });
  expect(view.queryByTestId("desktop-unlock")).toBeNull();
  expect(view.getByTestId("browser-control-screen")).toBeTruthy();
  await fireEvent.press(view.getByLabelText("操作を完了"));
  await fireEvent.press(view.getByText("リモート操作"));
  expect(request.mock.calls.slice(3).map(([message]) => message.payload.action)).toEqual(["startRemote", "submitPIN", "finish", "startRemote"]);
  await view.unmount(); AppState.currentState = previous;
});


test("an old finish result cannot close a newly reopened browser view", async () => {
  const f = fixture();
  const content = (status: BrowserControlRequest["status"]) => <BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={{ ...card, status }} /></BrowserControlContext.Provider>;
  const view = await render(content("pending")); await fireEvent.press(view.getByText("リモート操作")); await view.rerender(content("active"));
  await act(async () => f.emit(frame)); await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  let finish: (() => void) | undefined;
  f.controller.command.mockImplementation(async (_id: string, action: string) => { if (action === "finish") await new Promise<void>((resolve) => { finish = resolve; }); });
  await fireEvent.press(view.getByLabelText("操作を完了"));
  await fireEvent.press(view.getByLabelText("閉じる")); await view.rerender(content("pending"));
  await fireEvent.press(view.getByText("リモート操作")); await view.rerender(content("active"));
  await act(async () => f.emit({ ...frame, frameId: 2 })); await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  await act(async () => finish?.());
  expect(view.getByLabelText("Macのメイン画面")).toBeTruthy();
  expect(f.controller.watch).toHaveBeenCalledTimes(2);
  await view.unmount();
});

test("loading retains the last image without stale ACK/input; identical recovery pixels render immediately", async () => {
  const f = fixture();
  const content = (request: BrowserControlRequest) => <BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={request} /></BrowserControlContext.Provider>;
  const view = await render(content(card)); await fireEvent.press(view.getByText("リモート操作")); await view.rerender(content({ ...card, status: "active" }));
  await act(async () => f.emit(frame)); await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  const oldLoad = view.getByLabelText("Macのメイン画面").props.onLoad;
  await act(async () => f.invalidate()); await view.rerender(content({ ...card, status: "pending", viewState: "reconnecting" }));
  expect(view.getByLabelText("Macのメイン画面").props.source.uri).toContain(frame.data);
  expect(view.getByTestId("browser-control-loading")).toBeTruthy(); expect(view.queryByTestId("browser-control-cursor")).toBeNull();
  await act(async () => oldLoad()); expect(f.controller.ack).toHaveBeenCalledTimes(1);
  await view.rerender(content({ ...card, status: "active", viewState: "reconnecting" }));
  await act(async () => f.emit({ ...frame, frameId: 1 }));
  expect(f.controller.ack).toHaveBeenCalledTimes(2);
  await act(async () => oldLoad()); expect(f.controller.ack).toHaveBeenCalledTimes(2);
  await view.rerender(content({ ...card, status: "active" })); expect(view.queryByTestId("browser-control-loading")).toBeNull();
  expect(view.getByTestId("browser-control-cursor")).toBeTruthy();
  await fireEvent.press(view.getByLabelText("閉じる")); expect(view.queryByLabelText("Macのメイン画面")).toBeNull(); await view.unmount();
});

test("backgrounding clears pixels while preserving the same fullscreen viewer for recovery", async () => {
  const f = fixture(); const content = (request: BrowserControlRequest) => <BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={request} /></BrowserControlContext.Provider>;
  const view = await render(content(card)); await fireEvent.press(view.getByText("リモート操作")); await view.rerender(content({ ...card, status: "active" }));
  await act(async () => f.emit(frame)); await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  await fireEvent.press(view.getByLabelText("全画面"));
  await act(async () => f.emit(null)); await view.rerender(content({ ...card, viewState: "reconnecting" }));
  expect(view.queryByText("リモート操作")).toBeNull(); expect(view.getByTestId("browser-control-screen")).toBeTruthy();
  expect(view.getByTestId("browser-control-fullscreen")).toBeTruthy();
  expect(view.queryByLabelText("Macのメイン画面")).toBeNull();
  expect(view.getByTestId("browser-control-spinner")).toBeTruthy();
  expect(f.controller.watch).toHaveBeenCalledTimes(1);
  await view.unmount();
});

test.each([false, true])("navigation during a pending decode restores its source (early native load: %s)", async (earlyLoad) => {
  const f = fixture(); const content = (request: BrowserControlRequest) => <BrowserControlContext.Provider value={f.controller}><BrowserControlCard request={request} /></BrowserControlContext.Provider>;
  const view = await render(content(card)); await fireEvent.press(view.getByText("リモート操作")); await view.rerender(content({ ...card, status: "active" }));
  await act(async () => f.emit(frame)); await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  await act(async () => f.emit({ ...frame, frameId: 2, data: "Yg==" })); const oldLoad = view.getByLabelText("Macのメイン画面").props.onLoad;
  await act(async () => f.invalidate()); await view.rerender(content({ ...card, status: "active", viewState: "loading" }));
  expect(view.getByLabelText("Macのメイン画面").props.source.uri).toContain(frame.data);
  if (earlyLoad) await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  expect(f.controller.ack).toHaveBeenCalledTimes(1);
  await act(async () => f.emit({ ...frame, frameId: 3 })); expect(f.controller.ack).toHaveBeenCalledTimes(earlyLoad ? 2 : 1);
  await act(async () => oldLoad()); expect(f.controller.ack).toHaveBeenCalledTimes(earlyLoad ? 2 : 1);
  if (!earlyLoad) await fireEvent(view.getByLabelText("Macのメイン画面"), "load");
  expect(f.controller.ack).toHaveBeenLastCalledWith("one", 3);
  await view.unmount();
});


test("a stationary desktop long press right-clicks the cursor once without a trailing left click", async () => {
  const f = await touchFixture({ ...card, scope: "desktop" });
  expect(f.longPress().config).toMatchObject({ enabled: true, minDurationMs: 500, maxDist: 5, numberOfPointers: 1, runOnJS: true });
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 30, 50)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 50, 65)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 50, 65)], undefined, 0);
  await f.state("pan", State.END, State.ACTIVE); f.controller.input.mockClear();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 150, 100)]);
  // Tap may time out before the long-press native recognizer activates.
  await f.state("tap", State.FAILED, State.BEGAN);
  await f.state("longPress", State.ACTIVE, State.BEGAN, 150, 100);
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "contextmenu", x: 0.6, y: 0.6 }, 1]]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 150, 100)], undefined, 0);
  await f.state("longPress", State.END, State.ACTIVE, 150, 100); await f.click(true, 150, 100);
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "contextmenu", x: 0.6, y: 0.6 }, 1]]);
  await f.view.unmount();
});

test("the same finger moves the cursor after a right click without a freeze or initial jitter jump", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]);
  // Small finger jitter is allowed while recognizing a stationary long press.
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 53, 75)]);
  await f.state("tap", State.FAILED, State.BEGAN);
  await f.state("longPress", State.ACTIVE, State.BEGAN, 53, 75);
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "contextmenu", x: 0.5, y: 0.5 }, 1]]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 54, 75)]);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 64, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 64, 75)], undefined, 0);
  await f.state("longPress", State.FAILED, State.ACTIVE, 64, 75);
  await f.state("pan", State.END, State.ACTIVE); await f.click(true, 64, 75);
  expect(f.controller.input.mock.calls).toEqual([
    ["one", { type: "contextmenu", x: 0.5, y: 0.5 }, 1],
    ["one", { type: "move", x: expect.closeTo(0.505), y: 0.5 }, 1],
    ["one", { type: "move", x: expect.closeTo(0.555), y: 0.5 }, 1],
  ]);
  await f.view.unmount();
});

test("gradual cursor movement cancels a delayed long press even after the finger stops", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]);
  for (const x of [51, 52, 53, 54, 55, 56]) await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, x, 75)]);
  await f.state("longPress", State.ACTIVE, State.BEGAN, 56, 75);
  await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 66, 75)]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 66, 75)], undefined, 0);
  await f.state("pan", State.END, State.ACTIVE); await f.click(true, 66, 75);
  expect(f.controller.input.mock.calls.map(([, input]) => input.type)).toEqual(["move", "move", "move"]);
  expect(f.controller.input.mock.calls.at(-1)?.[1]).toMatchObject({ type: "move", y: 0.5 });
  expect((f.controller.input.mock.calls.at(-1)![1] as { x: number }).x).toBeCloseTo(0.58);
  await f.view.unmount();
});

test("duplicate activation and release callbacks never repeat a right click", async () => {
  const f = await touchFixture();
  await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]);
  const start = f.longPress().handlers.onStart!, end = f.longPress().handlers.onEnd!;
  await f.state("longPress", State.ACTIVE, State.BEGAN);
  await act(async () => start({ x: 50, y: 75 } as Parameters<typeof start>[0]));
  expect(f.controller.input.mock.calls).toEqual([["one", { type: "contextmenu", x: 0.5, y: 0.5 }, 1]]);
  await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 50, 75)], undefined, 0);
  await f.state("longPress", State.END, State.ACTIVE);
  await act(async () => end({ x: 50, y: 75 } as Parameters<typeof end>[0], true));
  await f.click();
  expect(f.controller.input).toHaveBeenCalledTimes(1);
  await f.view.unmount();
});

test.each(["move", "multitouch", "drag", "cancel", "release", "outside", "invalidate", "background", "fullscreen", "close"])("a desktop long press is suppressed after %s", async (reason) => {
  const f = await touchFixture({ ...card, scope: "desktop" });
  const oldStart = f.longPress().handlers.onStart!;
  const oldEnd = f.longPress().handlers.onEnd!;
  if (reason === "drag") await armDrag(f); else await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75)]);
  if (reason === "drag") await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 70, 75)]);
  if (reason === "move") await f.touch(TouchEventType.TOUCHES_MOVE, [finger(0, 60, 75)]);
  if (reason === "multitouch") {
    await f.touch(TouchEventType.TOUCHES_DOWN, [finger(0, 50, 75), finger(1, 100, 75)], [finger(1, 100, 75)]);
    await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 50, 75), finger(1, 100, 75)], [finger(1, 100, 75)], 1);
  }
  if (reason === "cancel") await f.state("pan", State.CANCELLED, State.ACTIVE);
  if (reason === "release") await f.touch(TouchEventType.TOUCHES_UP, [finger(0, 50, 75)], undefined, 0);
  if (reason === "invalidate") await act(async () => f.invalidate());
  if (reason === "background") await act(async () => f.emit(null));
  if (reason === "fullscreen") await fireEvent.press(f.view.getByLabelText("全画面"));
  if (reason === "close") await fireEvent.press(f.view.getByLabelText("閉じる"));
  // Exercise a delayed native callback as well as recognizer cancellation.
  if (["fullscreen", "close"].includes(reason)) {
    await act(async () => oldStart({ x: 50, y: 75 } as Parameters<typeof oldStart>[0]));
  } else await f.state("longPress", State.ACTIVE, State.BEGAN, reason === "outside" ? 300 : 50, 75);
  await act(async () => oldEnd({ x: reason === "outside" ? 300 : 50, y: 75 } as Parameters<typeof oldEnd>[0], true));
  expect(f.controller.input.mock.calls.filter(([, input]) => input.type === "contextmenu")).toEqual([]);
  await f.view.unmount();
});

test("approved unlock mounts a private PIN view only after Mac preflight, never the remote desktop", async () => {
  const f = fixture();
  const renderCard = (status: BrowserControlRequest["status"], fields: Partial<BrowserControlRequest> = {}) =>
    <BrowserControlContext.Provider value={f.controller}>
      <BrowserControlCard initiallyOpened request={{ ...card, status, developmentUnlock: "pin", ...fields }} />
    </BrowserControlContext.Provider>;
  const view = await render(renderCard("pending"));
  expect(f.controller.command).toHaveBeenCalledWith("one", "start");
  expect(view.queryByText("リモート操作")).toBeNull();
  expect(view.queryByTestId("desktop-pin")).toBeNull();
  await view.rerender(renderCard("active", { pinKey: "key" }));
  expect(view.queryByTestId("browser-control-keyboard")).toBeNull();
  expect(view.queryByLabelText("Macのメイン画面")).toBeNull();
  const form = view.getByTestId("desktop-pin");
  expect(form.props.pinKey).toBe("key");
  await fireEvent(form, "sealed", { nativeEvent: { sealed: "ciphertext" } });
  expect(f.controller.input).not.toHaveBeenCalled();
  await view.rerender(renderCard("active", { pinSent: true }));
  expect(view.queryByTestId("desktop-pin")).toBeNull();
  await fireEvent.press(view.getByText("中止"));
  expect(f.controller.command.mock.calls).toEqual([["one", "start"], ["one", "submitPIN", "ciphertext"], ["one", "cancel"]]);
  await view.rerender(renderCard("failed", { pinSent: true }));
  expect(view.getByText(/再送しません/)).toBeTruthy();
  await view.rerender(renderCard("failed", { failureCode: "desktop_pin_unavailable" }));
  expect(view.getByText(/PINを送信せずに/)).toBeTruthy();
  await view.unmount();
});
