import { act, renderHook } from "@testing-library/react-native";
import { NativeModules, Platform } from "react-native";
import { useComposerImagePaste } from "./useComposerImagePaste";

const mockListeners = new Set<(event: any) => void>();
jest.mock("react-native/Libraries/EventEmitter/NativeEventEmitter", () => ({ __esModule: true, default: jest.fn().mockImplementation(() => ({
  addListener: (_name: string, cb: (event: any) => void) => {
    mockListeners.add(cb); return { remove: () => mockListeners.delete(cb) };
  },
})) }));
jest.mock("expo-file-system/legacy", () => ({ deleteAsync: jest.fn(async () => {}) }));
beforeEach(() => { mockListeners.clear(); (Platform as any).OS = "ios"; NativeModules.BittyComposerPaste = {}; });

test("native input IDs scope both editors and stale input events cannot enter the next chat", async () => {
  const paste = jest.fn();
  const hook = await renderHook(({ scope }: { scope: string }) => useComposerImagePaste(paste, undefined, scope), { initialProps: { scope: "one" } });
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

test("mac native staging that completes after a scope switch is released", async () => {
  (Platform as any).OS = "macos";
  let finish!: (value: any) => void;
  NativeModules.BittyComposerPaste = { stageImage: jest.fn(() => new Promise((resolve) => { finish = resolve; })), releaseStagedImage: jest.fn() };
  const paste = jest.fn();
  const hook = await renderHook(({ scope }: { scope: string }) => useComposerImagePaste(paste, undefined, scope), { initialProps: { scope: "one" } });
  const pending = hook.result.current.onPaste!({ nativeEvent: { dataTransfer: { files: [{ uri: "data:image/png;base64,AAAA", mimeType: "image/png" }] } } });
  await hook.rerender({ scope: "two" });
  finish({ uri: "file:///staging", mimeType: "image/png" });
  await act(async () => { await pending; });
  expect(paste).not.toHaveBeenCalled();
  expect(NativeModules.BittyComposerPaste.releaseStagedImage).toHaveBeenCalledWith("file:///staging");
  await hook.unmount();
});
