import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { ComposerImageAttachment } from "./ComposerImageAttachment";

const mockAcquire = jest.fn();
jest.mock("../utils/chatMediaThumbnailCache", () => ({ acquireChatThumbnail: (...args: unknown[]) => mockAcquire(...args) }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
const connection = { runnerUrl: "https://runner", runnerToken: "token" };
const identity = { storeId: "store", subjectId: "owner" };
const image = { type: "image" as const, mediaId: "image", revision: 1, status: "ready" as const,
  mimeType: "image/png", width: 20, height: 10, byteSize: 100 };
const props = { connection, identity, label: "画像 1", disabled: false, onRemove: jest.fn() };
beforeEach(() => { mockAcquire.mockReset(); props.onRemove.mockReset(); });

test("a local image is visible before upload and stays preferred after upload", async () => {
  const view = await render(<ComposerImageAttachment {...props} uri="file:///draft/image.png" />);
  expect(view.getByLabelText("画像 1").props).toMatchObject({ source: { uri: "file:///draft/image.png" }, resizeMethod: "resize" });
  await view.rerender(<ComposerImageAttachment {...props} uri="file:///draft/image.png" image={image} />);
  expect(view.getByLabelText("画像 1").props.source).toEqual({ uri: "file:///draft/image.png" });
  expect(mockAcquire).not.toHaveBeenCalled();
  await fireEvent.press(view.getByLabelText("画像 1 を取り除く")); expect(props.onRemove).toHaveBeenCalledTimes(1);
  await view.rerender(<ComposerImageAttachment {...props} uri="file:///draft/image.png" disabled />);
  await fireEvent.press(view.getByLabelText("画像 1 を取り除く")); expect(props.onRemove).toHaveBeenCalledTimes(1);
  await view.unmount();
});

test("a restored remote draft uses only the scoped thumbnail cache and releases its reader", async () => {
  const release = jest.fn();
  mockAcquire.mockResolvedValue({ uri: "file:///cache/server-thumbnail", release });
  const view = await render(<ComposerImageAttachment {...props} image={image} />);
  await waitFor(() => expect(view.getByLabelText("画像 1").props.source).toEqual({ uri: "file:///cache/server-thumbnail" }));
  expect(mockAcquire).toHaveBeenCalledWith(connection, identity, image, expect.objectContaining({ aborted: false }));
  await view.unmount(); expect(release).toHaveBeenCalledTimes(1);
});

test("a missing local file falls back to the thumbnail after upload", async () => {
  mockAcquire.mockResolvedValue({ uri: "file:///cache/fallback", release: jest.fn() });
  const view = await render(<ComposerImageAttachment {...props} uri="file:///draft/missing.png" image={image} />);
  expect(mockAcquire).not.toHaveBeenCalled();
  await fireEvent(view.getByLabelText("画像 1"), "error", { nativeEvent: { error: "missing file" } });
  await waitFor(() => expect(view.getByLabelText("画像 1").props.source).toEqual({ uri: "file:///cache/fallback" }));
  await view.unmount();
});

test("local pixels disappear when the current connection or session identity is unverified", async () => {
  const view = await render(<ComposerImageAttachment {...props} uri="file:///draft/image.png" />);
  expect(view.getByLabelText("画像 1")).toBeTruthy();
  await view.rerender(<ComposerImageAttachment {...props} identity={undefined} uri="file:///draft/image.png" />);
  expect(view.queryByLabelText("画像 1")).toBeNull(); expect(mockAcquire).not.toHaveBeenCalled();
  await view.unmount();
});

test("a late server preview cannot replace a newly pasted local image", async () => {
  let finish!: (value: unknown) => void;
  const release = jest.fn();
  mockAcquire.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const view = await render(<ComposerImageAttachment {...props} image={image} />);
  await view.rerender(<ComposerImageAttachment {...props} uri="file:///draft/new.png" image={image} />);
  await act(async () => finish({ uri: "file:///cache/old", release }));
  expect(view.getByLabelText("画像 1").props.source).toEqual({ uri: "file:///draft/new.png" });
  expect(release).toHaveBeenCalledTimes(1); await view.unmount();
});


test("a new local source replaces a failed source and releases its server fallback", async () => {
  const release = jest.fn();
  mockAcquire.mockResolvedValue({ uri: "file:///cache/fallback", release });
  const view = await render(<ComposerImageAttachment {...props} uri="file:///draft/missing.png" image={image} />);
  await fireEvent(view.getByLabelText("画像 1"), "error", { nativeEvent: { error: "missing file" } });
  await waitFor(() => expect(view.getByLabelText("画像 1").props.source).toEqual({ uri: "file:///cache/fallback" }));
  await view.rerender(<ComposerImageAttachment {...props} uri="file:///draft/new.png" image={image} />);
  expect(view.getByLabelText("画像 1").props.source).toEqual({ uri: "file:///draft/new.png" });
  expect(release).toHaveBeenCalledTimes(1); await view.unmount();
});
