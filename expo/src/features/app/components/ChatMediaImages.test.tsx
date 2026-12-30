import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { ChatMediaImages } from "./ChatMediaImages";

const mockAcquire = jest.fn();
jest.mock("../networkState");
jest.mock("../utils/chatMediaThumbnailCache", () => ({ acquireChatThumbnail: (...args: unknown[]) => mockAcquire(...args) }));
jest.mock("./ImageViewer", () => ({ ImageViewer: ({ source }: { source: { uri: string } }) => {
  const { View } = require("react-native"); return <View testID="original-viewer" source={source} />;
} }));
const connection = { runnerUrl: "https://runner", runnerToken: "token" };
const identity = { storeId: "store", subjectId: "owner" };
const image = { type: "image" as const, mediaId: "image", revision: 1, status: "ready" as const,
  mimeType: "image/png", width: 20, height: 10, byteSize: 100 };

test("history keeps thumbnail-only loading and closes its original viewer when deactivated", async () => {
  const release = jest.fn();
  mockAcquire.mockResolvedValue({ uri: "file:///cache/thumbnail", release });
  const view = await render(<ChatMediaImages images={[image]} identity={identity} connection={connection} />);
  await waitFor(() => expect(JSON.stringify(view.toJSON())).toContain("file:///cache/thumbnail"));
  expect(view.queryByTestId("original-viewer")).toBeNull();
  await fireEvent.press(view.getByLabelText("画像を拡大"));
  expect(view.getByTestId("original-viewer").props.source.uri).toContain("variant=original");
  await view.rerender(<ChatMediaImages images={[image]} identity={identity} connection={connection} active={false} />);
  expect(view.queryByTestId("original-viewer")).toBeNull();
  expect(JSON.stringify(view.toJSON())).not.toContain("file:///cache/thumbnail"); expect(release).toHaveBeenCalledTimes(1);
  await view.unmount();
});

test("decode failure discards the bad preview and tap reloads the thumbnail without opening the original", async () => {
  jest.useFakeTimers();
  const release = jest.fn(), invalidate = jest.fn();
  mockAcquire.mockReset().mockResolvedValueOnce({ uri: "file:///corrupt", release, invalidate })
    .mockRejectedValueOnce({ status: 403 }).mockResolvedValue({ uri: "file:///repaired", release: jest.fn() });
  const view = await render(<ChatMediaImages images={[image]} identity={identity} connection={connection} />);
  await fireEvent(view.getByLabelText("画像プレビュー"), "error");
  expect(release).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledTimes(1);
  await act(() => jest.advanceTimersByTimeAsync(1000));
  await fireEvent.press(view.getByText("タップして再読み込み"));
  expect(view.getByLabelText("画像プレビュー").props.source.uri).toBe("file:///repaired");
  expect(view.queryByTestId("original-viewer")).toBeNull();
  await view.unmount();
  jest.useRealTimers();
});
