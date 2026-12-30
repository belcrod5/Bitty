import { act, fireEvent, render } from "@testing-library/react-native";
import { ImageViewer } from "./ImageViewer";

jest.mock("../networkState");
jest.mock("react-native-gesture-handler", () => ({ GestureHandlerRootView: require("react-native").View }));

let mockViewerProps: Record<string, any> = {};
jest.mock("react-native-gesture-image-viewer", () => ({
  GestureViewer: (props: Record<string, any>) => {
    mockViewerProps = props;
    return props.renderItem(props.data[0], 0);
  },
}));

test("fits the popup viewport, preserves authentication, enables zoom and closes", async () => {
  const source = { uri: "https://runner.test/image.png", headers: { authorization: "Bearer token" } };
  const onRequestClose = jest.fn();
  const view = await render(<ImageViewer source={source} onRequestClose={onRequestClose} />);
  const viewport = view.getByTestId("image-viewer-content");
  expect(viewport).toHaveStyle({ overflow: "hidden" });
  await fireEvent(viewport, "layout", { nativeEvent: { layout: { width: 400, height: 600 } } });
  expect(mockViewerProps).toMatchObject({
    width: 400, height: 600, enablePinchZoom: true, enableDoubleTapZoom: true, enablePanWhenZoomed: true,
    dismiss: { enabled: true, direction: "down" }, onDismiss: onRequestClose,
  });
  jest.useFakeTimers();
  const image = view.getByLabelText("拡大画像");
  expect(image.props.source).toBe(source);
  expect(image.props.resizeMode).toBe("contain");
  for (const delay of [1000, 3000, 10000]) {
    const current = view.getByLabelText("拡大画像");
    await fireEvent(current, "error", { nativeEvent: { responseCode: 503 } });
    await act(() => jest.advanceTimersByTimeAsync(delay));
    expect(view.getByLabelText("拡大画像")).not.toBe(current);
    expect(view.getByLabelText("拡大画像").props.source).toBe(source);
  }
  await fireEvent(view.getByLabelText("拡大画像"), "error", { nativeEvent: { responseCode: 503 } });
  await fireEvent.press(view.getByText("タップして再読み込み"));
  expect(view.queryByText("タップして再読み込み")).toBeNull();
  jest.useRealTimers();
  await fireEvent.press(view.getByLabelText("画像ビューアーを閉じる"));
  expect(onRequestClose).toHaveBeenCalledTimes(1);
});

test.each([{ responseCode: 403 }, { error: "HTTP 404" }, { error: "unknown" }])("offers manual reload without automatic retries for %j", async (nativeEvent) => {
  jest.useFakeTimers();
  const view = await render(<ImageViewer source={{ uri: "https://runner.test/image.png" }} onRequestClose={jest.fn()} />);
  await fireEvent(view.getByTestId("image-viewer-content"), "layout", { nativeEvent: { layout: { width: 300, height: 600 } } });
  const image = view.getByLabelText("拡大画像");
  await fireEvent(image, "error", { nativeEvent });
  await act(() => jest.advanceTimersByTimeAsync(30000));
  expect(view.getByLabelText("拡大画像")).toBe(image);
  expect(view.getByText("タップして再読み込み")).toBeTruthy();
  await view.unmount();
  jest.useRealTimers();
});
