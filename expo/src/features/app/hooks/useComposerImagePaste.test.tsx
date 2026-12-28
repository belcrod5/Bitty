import { act, renderHook } from "@testing-library/react-native";
import { NativeModules, Platform } from "react-native";
import { useComposerImagePaste } from "./useComposerImagePaste";
import { useComposerImageInput } from "../components/ComposerImageButtons";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
const mockListeners = new Set<(event: any) => void>();
jest.mock("react-native/Libraries/EventEmitter/NativeEventEmitter", () => ({ __esModule: true, default: jest.fn().mockImplementation(() => ({
  addListener: (_name: string, cb: (event: any) => void) => {
    mockListeners.add(cb); return { remove: () => mockListeners.delete(cb) };
  },
})) }));
jest.mock("expo-file-system/legacy", () => ({ deleteAsync: jest.fn(async () => {}) }));
beforeEach(() => { mockListeners.clear(); (Platform as any).OS = "ios"; NativeModules.BittyComposerPaste = {}; });

function usePaste(paste: jest.Mock, onError = jest.fn(), scope = "") {
  return useComposerImagePaste(useComposerImageInput({ scope, selectionLimit: 8, paste, onError }));
}

test("native input IDs scope both editors and stale input events cannot enter the next chat", async () => {
  const paste = jest.fn();
  const hook = await renderHook(({ scope }: { scope: string }) => usePaste(paste, undefined, scope), { initialProps: { scope: "one" } });
  const oldId = hook.result.current.nativeID;
  const oldListener = [...mockListeners][0];
  await act(async () => { oldListener({ inputId: oldId, uri: "file:///first", mimeType: "image/png" }); });
  expect(paste).toHaveBeenCalledTimes(1);
  await hook.rerender({ scope: "two" });
  await act(async () => { oldListener({ inputId: oldId, uri: "file:///stale", mimeType: "image/png" }); });
  expect(paste).toHaveBeenCalledTimes(1);
  await act(async () => { [...mockListeners][0]({ inputId: hook.result.current.nativeID, uri: "file:///second", mimeType: "image/png" }); });
  expect(paste).toHaveBeenCalledTimes(2);
  await hook.unmount();
  oldListener({ inputId: oldId, uri: "file:///unmounted", mimeType: "image/png" });
  expect(paste).toHaveBeenCalledTimes(2);
});

test("mac multi-file paste stays busy through the last native stage and durable copy", async () => {
  (Platform as any).OS = "macos";
  let staged!: () => void, copied!: () => void;
  const files = ["a", "b"].map((name) => ({ uri: `file:///${name}.png`, mimeType: "image/png" }));
  NativeModules.BittyComposerPaste = { stageImage: jest.fn().mockResolvedValueOnce(files[0])
    .mockImplementationOnce(() => new Promise((resolve) => { staged = () => resolve(files[1]); })) };
  const paste = jest.fn().mockResolvedValueOnce(undefined)
    .mockImplementationOnce(() => new Promise<void>((resolve) => { copied = resolve; }));
  const hook = await renderHook(() => {
    const input = useComposerImageInput({ scope: "session", selectionLimit: 8, paste, onError: jest.fn() });
    return { input, handlers: useComposerImagePaste(input) };
  });
  await act(async () => { void hook.result.current.handlers.onPaste!({ nativeEvent: { dataTransfer: { files } } }); });
  expect(paste).toHaveBeenCalledTimes(1);
  expect(hook.result.current.input.busy).toBe(true);
  await act(async () => { staged(); });
  expect(paste).toHaveBeenCalledTimes(2);
  expect(hook.result.current.input.busy).toBe(true);
  await act(async () => { copied(); });
  expect(hook.result.current.input.busy).toBe(false);
  await hook.unmount();
});

test("mac native staging that completes after a scope switch is released", async () => {
  (Platform as any).OS = "macos";
  let finish!: (value: any) => void;
  NativeModules.BittyComposerPaste = { stageImage: jest.fn(() => new Promise((resolve) => { finish = resolve; })), releaseStagedImage: jest.fn() };
  const paste = jest.fn();
  const hook = await renderHook(({ scope }: { scope: string }) => usePaste(paste, undefined, scope), { initialProps: { scope: "one" } });
  const pending = hook.result.current.onPaste!({ nativeEvent: { dataTransfer: { files: [{ uri: "bitty-clipboard-image:11", mimeType: "image/png" }] } } });
  await hook.rerender({ scope: "two" });
  finish({ uri: "file:///staging", mimeType: "image/png" });
  await act(async () => { await pending; });
  expect(paste).not.toHaveBeenCalled();
  expect(NativeModules.BittyComposerPaste.releaseStagedImage).toHaveBeenCalledWith("file:///staging");
  await hook.unmount();
});


test("mac clipboard handoff carries only a change-count marker and normalized file reference", async () => {
  (Platform as any).OS = "macos";
  const staged = { uri: "file:///staging/normalized.png", mimeType: "image/png", size: 162442, width: 4000, height: 2250 };
  NativeModules.BittyComposerPaste = { stageImage: jest.fn(async () => staged) };
  const paste = jest.fn(); const error = jest.fn();
  const hook = await renderHook(() => usePaste(paste, error));
  expect(hook.result.current.nativeID).toMatch(/^bitty-composer-image-paste:/);
  await act(async () => { await hook.result.current.onPaste!({ nativeEvent: { dataTransfer: { files: [
    { uri: "bitty-clipboard-image:12", mimeType: "image/tiff" },
  ] } } }); });
  expect(NativeModules.BittyComposerPaste.stageImage).toHaveBeenCalledWith("bitty-clipboard-image:12");
  expect(paste).toHaveBeenCalledWith(staged);
  expect(error).not.toHaveBeenCalled();
  await hook.unmount();
});

test("an old mac byte-bearing paste event requests an app rebuild instead of retaining image bytes", async () => {
  (Platform as any).OS = "macos";
  const paste = jest.fn(); const error = jest.fn();
  NativeModules.BittyComposerPaste = { stageImage: jest.fn() };
  const hook = await renderHook(() => usePaste(paste, error));
  await act(async () => { await hook.result.current.onPaste!({ nativeEvent: { dataTransfer: { files: [
    { uri: "data:image/png;base64,AAAA", mimeType: "image/png" },
  ] } } }); });
  expect(error).toHaveBeenCalledWith(expect.stringContaining("再ビルド"));
  expect(paste).not.toHaveBeenCalled();
  expect(NativeModules.BittyComposerPaste.stageImage).not.toHaveBeenCalled();
  await hook.unmount();
});


test("mac image file pastes use native resizing without rejecting their pre-resize byte count", async () => {
  (Platform as any).OS = "macos";
  const normalized = { uri: "file:///staging/resized.png", mimeType: "image/png", size: 1234, width: 4096, height: 3072 };
  NativeModules.BittyComposerPaste = { stageImage: jest.fn(async () => normalized) };
  const paste = jest.fn(); const error = jest.fn();
  const hook = await renderHook(() => usePaste(paste, error));
  const original = "/tmp/大きい画像 # 50%.png";
  await act(async () => { await hook.result.current.onPaste!({ nativeEvent: { dataTransfer: { files: [
    { uri: original, mimeType: "image/png", size: 30 * 1024 * 1024 },
  ] } } }); });
  expect(NativeModules.BittyComposerPaste.stageImage).toHaveBeenCalledWith(original);
  expect(paste).toHaveBeenCalledWith(normalized);
  expect(error).not.toHaveBeenCalled();
  await hook.unmount();
});
