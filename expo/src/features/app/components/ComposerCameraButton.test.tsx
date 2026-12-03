import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import { NativeModules, Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as ImagePicker from "expo-image-picker";
import { ComposerCameraButton } from "./ComposerCameraButton";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("expo-image-picker", () => ({ requestCameraPermissionsAsync: jest.fn(), launchCameraAsync: jest.fn() }));
jest.mock("expo-file-system/legacy", () => ({ cacheDirectory: "file:///cache/", deleteAsync: jest.fn(async () => {}) }));
const os = Object.getOwnPropertyDescriptor(Platform, "OS");
const image = { uri: "file:///documents/chat-media-staging/normalized", mimeType: "image/jpeg", width: 3024, height: 4032 };
const asset = { canceled: false, assets: [{ uri: "file:///cache/camera.jpg" }] };
const permission = ImagePicker.requestCameraPermissionsAsync as jest.Mock;
const camera = ImagePicker.launchCameraAsync as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(Platform, "OS", { configurable: true, value: "ios" });
  permission.mockResolvedValue({ granted: true });
  camera.mockResolvedValue(asset);
  NativeModules.BittyComposerPaste = { stageImage: jest.fn(async () => image), releaseStagedImage: jest.fn() };
});
afterEach(() => { if (os) Object.defineProperty(Platform, "OS", os); });

async function press(view: Awaited<ReturnType<typeof render>>) {
  await act(async () => { fireEvent.press(view.getByLabelText("カメラで撮影して添付")); });
}

test("camera output is normalized natively and enters the shared attachment flow as a file reference", async () => {
  const onImage = jest.fn(); const onError = jest.fn();
  const view = await render(<ComposerCameraButton scope="chat-a" onImage={onImage} onError={onError} />);
  await press(view);
  expect(permission).toHaveBeenCalledTimes(1);
  expect(camera).toHaveBeenCalledWith({ mediaTypes: ["images"], quality: 1 });
  expect(NativeModules.BittyComposerPaste.stageImage).toHaveBeenCalledWith("file:///cache/camera.jpg");
  expect(onImage).toHaveBeenCalledWith(image);
  expect(onError).not.toHaveBeenCalled();
  expect(NativeModules.BittyComposerPaste.releaseStagedImage).not.toHaveBeenCalled();
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith("file:///cache/camera.jpg", { idempotent: true });
});

test("denied permission explains settings and cancellation leaves the draft alone", async () => {
  const onImage = jest.fn(); const onError = jest.fn();
  const view = await render(<ComposerCameraButton onImage={onImage} onError={onError} />);
  permission.mockResolvedValueOnce({ granted: false });
  await press(view);
  expect(camera).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledWith(expect.stringContaining("設定"));
  camera.mockResolvedValueOnce({ canceled: true, assets: null });
  await press(view);
  expect(onImage).not.toHaveBeenCalled();
  expect(NativeModules.BittyComposerPaste.stageImage).not.toHaveBeenCalled();
});

test("scope changes during permission prevent launching the camera", async () => {
  let finish!: (value: unknown) => void;
  permission.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const onImage = jest.fn(); const onError = jest.fn();
  const view = await render(<ComposerCameraButton scope="one" onImage={onImage} onError={onError} />);
  await press(view);
  await view.rerender(<ComposerCameraButton scope="two" onImage={onImage} onError={onError} />);
  await act(async () => { finish({ granted: true }); });
  expect(camera).not.toHaveBeenCalled();
  expect(onImage).not.toHaveBeenCalled();
});

test("a camera result after changing chats is discarded without entering either draft", async () => {
  let finish!: (value: unknown) => void;
  camera.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const onImage = jest.fn(); const onError = jest.fn();
  const view = await render(<ComposerCameraButton scope="one" onImage={onImage} onError={onError} />);
  await press(view);
  await view.rerender(<ComposerCameraButton scope="two" onImage={onImage} onError={onError} />);
  await act(async () => { finish(asset); });
  expect(onImage).not.toHaveBeenCalled();
  expect(NativeModules.BittyComposerPaste.stageImage).not.toHaveBeenCalled();
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith("file:///cache/camera.jpg", { idempotent: true });
});

test.each(["chat switch", "unmount"])("staging completed after %s releases its file", async (action) => {
  let finish!: (value: unknown) => void;
  NativeModules.BittyComposerPaste.stageImage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const onImage = jest.fn(); const onError = jest.fn();
  const view = await render(<ComposerCameraButton scope="one" onImage={onImage} onError={onError} />);
  await press(view);
  if (action === "unmount") await view.unmount();
  else {
    await view.rerender(<ComposerCameraButton scope="two" onImage={onImage} onError={onError} />);
    await view.rerender(<ComposerCameraButton scope="one" onImage={onImage} onError={onError} />);
  }
  await act(async () => { finish(image); });
  expect(onImage).not.toHaveBeenCalled();
  expect(NativeModules.BittyComposerPaste.releaseStagedImage).toHaveBeenCalledWith(image.uri);
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith(image.uri, { idempotent: true });
});

test("disabled or busy camera cannot launch twice, and macOS has no camera button", async () => {
  let finish!: (value: unknown) => void;
  camera.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const props = { onImage: jest.fn(), onError: jest.fn() };
  const view = await render(<ComposerCameraButton {...props} disabled />);
  await press(view);
  expect(permission).not.toHaveBeenCalled();
  await view.rerender(<ComposerCameraButton {...props} />);
  await press(view); await press(view);
  expect(camera).toHaveBeenCalledTimes(1);
  await act(async () => { finish({ canceled: true, assets: null }); });
  Object.defineProperty(Platform, "OS", { configurable: true, value: "macos" });
  await view.rerender(<ComposerCameraButton {...props} />);
  expect(view.queryByLabelText("カメラで撮影して添付")).toBeNull();
});
