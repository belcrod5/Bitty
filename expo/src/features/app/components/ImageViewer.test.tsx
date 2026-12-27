import { fireEvent, render } from "@testing-library/react-native";
import { ImageViewer } from "./ImageViewer";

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
  const image = view.getByLabelText("拡大画像");
  expect(image.props.source).toBe(source);
  expect(image.props.resizeMode).toBe("contain");
  await fireEvent(image, "error", { nativeEvent: { error: "failed" } });
  expect(view.getByText("画像を表示できませんでした。")).toBeTruthy();
  await fireEvent.press(view.getByLabelText("画像ビューアーを閉じる"));
  expect(onRequestClose).toHaveBeenCalledTimes(1);
});
