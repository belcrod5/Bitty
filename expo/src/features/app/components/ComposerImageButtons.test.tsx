import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import { NativeModules, Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as ImagePicker from "expo-image-picker";
import { ComposerImageButtons, useComposerImageInput } from "./ComposerImageButtons";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-image-picker", () => ({ requestCameraPermissionsAsync: jest.fn(), launchCameraAsync: jest.fn(), launchImageLibraryAsync: jest.fn() }));
jest.mock("expo-file-system/legacy", () => ({ cacheDirectory: "file:///cache/", deleteAsync: jest.fn(async () => {}) }));
const os = Object.getOwnPropertyDescriptor(Platform, "OS");
const image = { uri: "file:///documents/chat-media-staging/normalized", mimeType: "image/jpeg", width: 3024, height: 4032 };
const asset = { canceled: false, assets: [{ uri: "file:///cache/camera.jpg" }] };
const permission = ImagePicker.requestCameraPermissionsAsync as jest.Mock;
const camera = ImagePicker.launchCameraAsync as jest.Mock;
const library = ImagePicker.launchImageLibraryAsync as jest.Mock;
const input = { scope: "chat-a", selectionLimit: 2 };

function TestComposer({ input }: { input: Parameters<typeof useComposerImageInput>[0] }) {
  const images = useComposerImageInput(input);
  return <ComposerImageButtons input={images} />;
}

beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(Platform, "OS", { configurable: true, value: "ios" });
  permission.mockResolvedValue({ granted: true });
  camera.mockResolvedValue(asset);
  NativeModules.BittyComposerPaste = { stageImage: jest.fn(async () => image), releaseStagedImage: jest.fn() };
});
afterEach(() => { if (os) Object.defineProperty(Platform, "OS", os); });

async function press(view: Awaited<ReturnType<typeof render>>, label = "カメラで撮影して添付") {
  await act(async () => { fireEvent.press(view.getByLabelText(label)); });
}

test("camera output is normalized natively and enters the shared attachment flow as a file reference", async () => {
  const paste = jest.fn(); const onError = jest.fn();
  const view = await render(<TestComposer input={{ ...input, paste, onError }} />);
  await press(view);
  expect(permission).toHaveBeenCalledTimes(1);
  expect(camera).toHaveBeenCalledWith({ mediaTypes: ["images"], quality: 1 });
  expect(NativeModules.BittyComposerPaste.stageImage).toHaveBeenCalledWith("file:///cache/camera.jpg");
  expect(paste).toHaveBeenCalledWith(image);
  expect(onError).not.toHaveBeenCalled();
  expect(NativeModules.BittyComposerPaste.releaseStagedImage).not.toHaveBeenCalled();
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith("file:///cache/camera.jpg", { idempotent: true });
});

test("denied permission explains settings and cancellation leaves the draft alone", async () => {
  const paste = jest.fn(); const onError = jest.fn();
  const view = await render(<TestComposer input={{ ...input, paste, onError }} />);
  permission.mockResolvedValueOnce({ granted: false });
  await press(view);
  expect(camera).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledWith(expect.stringContaining("設定"));
  camera.mockResolvedValueOnce({ canceled: true, assets: null });
  await press(view);
  expect(paste).not.toHaveBeenCalled();
  expect(NativeModules.BittyComposerPaste.stageImage).not.toHaveBeenCalled();
});

test("scope changes during permission prevent launching the camera", async () => {
  let finish!: (value: unknown) => void;
  permission.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const paste = jest.fn(); const onError = jest.fn();
  const view = await render(<TestComposer input={{ ...input, paste, onError, scope: "one" }} />);
  await press(view);
  await view.rerender(<TestComposer input={{ ...input, paste, onError, scope: "two" }} />);
  await act(async () => { finish({ granted: true }); });
  expect(camera).not.toHaveBeenCalled();
  expect(paste).not.toHaveBeenCalled();
});

test("a camera result after changing chats is discarded without entering either draft", async () => {
  let finish!: (value: unknown) => void;
  camera.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const paste = jest.fn(); const onError = jest.fn();
  const view = await render(<TestComposer input={{ ...input, paste, onError, scope: "one" }} />);
  await press(view);
  await view.rerender(<TestComposer input={{ ...input, paste, onError, scope: "two" }} />);
  await act(async () => { finish(asset); });
  expect(paste).not.toHaveBeenCalled();
  expect(NativeModules.BittyComposerPaste.stageImage).not.toHaveBeenCalled();
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith("file:///cache/camera.jpg", { idempotent: true });
});

test.each(["chat switch", "unmount"])("staging completed after %s releases its file", async (action) => {
  let finish!: (value: unknown) => void;
  NativeModules.BittyComposerPaste.stageImage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const paste = jest.fn(); const onError = jest.fn();
  const view = await render(<TestComposer input={{ ...input, paste, onError, scope: "one" }} />);
  await press(view);
  if (action === "unmount") await view.unmount();
  else {
    await view.rerender(<TestComposer input={{ ...input, paste, onError, scope: "two" }} />);
    await view.rerender(<TestComposer input={{ ...input, paste, onError, scope: "one" }} />);
  }
  await act(async () => { finish(image); });
  expect(paste).not.toHaveBeenCalled();
  expect(NativeModules.BittyComposerPaste.releaseStagedImage).toHaveBeenCalledWith(image.uri);
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith(image.uri, { idempotent: true });
});

test("disabled or busy camera cannot launch twice, and macOS has no camera button", async () => {
  let finish!: (value: unknown) => void;
  camera.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const props = { ...input, paste: jest.fn(), onError: jest.fn() };
  const view = await render(<TestComposer input={{ ...props, selectionLimit: 0 }} />);
  await press(view);
  expect(permission).not.toHaveBeenCalled();
  await view.rerender(<TestComposer input={props} />);
  await press(view); await press(view);
  expect(camera).toHaveBeenCalledTimes(1);
  await act(async () => { finish({ canceled: true, assets: null }); });
  Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
  await view.rerender(<TestComposer input={props} />);
  expect(view.queryByLabelText("カメラで撮影して添付")).toBeNull();
});

test("the library uses the remaining slots, preserves order and clears only picker cache files", async () => {
  const paste = jest.fn(); const onError = jest.fn();
  const assets = [{ uri: "file:///cache/a.jpg" }, { uri: "file:///documents/b.jpg" }];
  library.mockResolvedValueOnce({ canceled: false, assets });
  NativeModules.BittyComposerPaste.stageImage.mockImplementation(async (uri: string) => ({ ...image, uri: uri + ".staged" }));
  const view = await render(<TestComposer input={{ ...input, paste, onError }} />);
  await press(view, "写真を選択して添付");
  expect(library).toHaveBeenCalledWith(expect.objectContaining({
    mediaTypes: ["images"], allowsMultipleSelection: true, orderedSelection: true, selectionLimit: 2,
  }));
  expect(permission).not.toHaveBeenCalled();
  expect(paste.mock.calls.map(([item]) => item.uri)).toEqual(assets.map(({ uri }) => uri + ".staged"));
  expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(1);
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith(assets[0].uri, { idempotent: true });
  expect(onError).not.toHaveBeenCalled();
});

test("a cancelled library selection and a stale result never enter a draft", async () => {
  const props = { ...input, paste: jest.fn(), onError: jest.fn() };
  const view = await render(<TestComposer input={props} />);
  library.mockResolvedValueOnce({ canceled: true, assets: null });
  await press(view, "写真を選択して添付");
  let finish!: (value: unknown) => void;
  library.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await press(view, "写真を選択して添付");
  await view.rerender(<TestComposer input={{ ...props, scope: "another" }} />);
  await act(async () => { finish({ canceled: false, assets: [{ uri: "file:///cache/a.jpg" }, { uri: "file:///cache/b.jpg" }] }); });
  expect(props.paste).not.toHaveBeenCalled();
  expect(props.onError).not.toHaveBeenCalled();
  expect(NativeModules.BittyComposerPaste.stageImage).not.toHaveBeenCalled();
  expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(2);
});

test("macOS file selection keeps original files and continues after a bad image", async () => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
  const props = { ...input, paste: jest.fn(), onError: jest.fn() };
  const native = NativeModules.BittyComposerPaste;
  native.pickImages = jest.fn(async () => ["file:///cache/bad.png", "file:///cache/good.png"]);
  native.stageImage.mockRejectedValueOnce(new Error("invalid image"));
  const view = await render(<TestComposer input={props} />);
  await press(view, "画像ファイルを選択して添付");
  expect(native.pickImages).toHaveBeenCalledWith(2);
  expect(native.stageImage).toHaveBeenCalledTimes(2);
  expect(props.paste).toHaveBeenCalledWith(image);
  expect(props.onError).toHaveBeenCalledWith("invalid image");
  expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
});

test("an old upload neither blocks another chat nor clears its active selection", async () => {
  const label = "写真を選択して添付";
  let finishA!: () => void;
  let finishB!: () => void;
  const paste = jest.fn()
    .mockImplementationOnce(() => new Promise<void>((resolve) => { finishA = resolve; }))
    .mockImplementationOnce(() => new Promise<void>((resolve) => { finishB = resolve; }));
  library.mockResolvedValueOnce(asset).mockResolvedValueOnce(asset);
  const props = { ...input, paste, onError: jest.fn() };
  const view = await render(<TestComposer input={props} />);
  await press(view, label);
  expect(view.getByLabelText(label)).toBeDisabled();

  await view.rerender(<TestComposer input={{ ...props, scope: "chat-b" }} />);
  expect(view.getByLabelText(label)).toBeEnabled();
  await press(view, label);
  expect(paste).toHaveBeenCalledTimes(2);
  await act(async () => { finishA(); });
  expect(view.getByLabelText(label)).toBeDisabled();
  await act(async () => { finishB(); });
  expect(view.getByLabelText(label)).toBeEnabled();
});
