import { useEffect, useId, useRef } from "react";
import { NativeEventEmitter, NativeModules, Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";

export type PastedImage = { uri: string; mimeType: string; size?: number; width?: number; height?: number };
const MAX_BYTES = 25 * 1024 * 1024;

// Both native editors use one ingress. A data URI from macOS exists only while
// converting the paste event to a file; it never becomes composer state.
export function useComposerImagePaste(onPaste?: (image: PastedImage) => void, onError?: (message: string) => void, scope = "") {
  const componentId = useId();
  const inputId = `bitty-composer-image-paste:${componentId}:${scope}`;
  const currentId = useRef(inputId); currentId.current = inputId;
  const callback = useRef({ onPaste, onError });
  callback.current = { onPaste, onError };
  useEffect(() => {
    currentId.current = inputId;
    return () => { currentId.current = ""; };
  }, [inputId]);
  useEffect(() => {
    if (Platform.OS !== "ios" || !onPaste || !NativeModules.BittyComposerPaste) return;
    const subscription = new NativeEventEmitter(NativeModules.BittyComposerPaste)
      .addListener("BittyComposerImagePaste", (event) => {
        if (event.inputId !== inputId || currentId.current !== inputId) return;
        if (event.error) callback.current.onError?.(String(event.error));
        else if (typeof event.uri === "string" && event.uri.startsWith("file://")) callback.current.onPaste?.(event);
      });
    return () => subscription.remove();
  }, [inputId, Boolean(onPaste)]);

  if (!onPaste) return {};
  if (Platform.OS === "ios") return { nativeID: inputId };
  if (Platform.OS !== "macos") return {};
  return {
    pastedTypes: ["image", "fileUrl"],
    onPaste: async (event: { nativeEvent: { dataTransfer: { files: PastedImage[] } } }) => {
      if (currentId.current !== inputId) return;
      for (const file of event.nativeEvent.dataTransfer.files.slice(0, 8)) {
        try {
          const image = file as PastedImage & { type?: string };
          const mimeType = image.type || image.mimeType;
          if (!mimeType?.startsWith("image/")) continue;
          if ((image.size || 0) > MAX_BYTES) throw new Error("画像は25MB以下にしてください。");
          const isData = image.uri.startsWith("data:image/") && image.uri.indexOf(";base64,") > 0;
          let uri = image.uri;
          if (isData) {
            if (image.uri.length > Math.ceil(MAX_BYTES / 3) * 4 + 128) throw new Error("画像は25MB以下にしてください。");
            if (!NativeModules.BittyComposerPaste?.stageImage) throw new Error("画像の貼り付けにはアプリの再ビルドが必要です。");
            const staged: PastedImage = await NativeModules.BittyComposerPaste.stageImage(image.uri, mimeType);
            if (currentId.current !== inputId) {
              NativeModules.BittyComposerPaste?.releaseStagedImage?.(staged.uri);
              await FileSystem.deleteAsync(staged.uri, { idempotent: true });
              return;
            }
            callback.current.onPaste?.(staged);
            continue;
          } else if (!uri.startsWith("file://")) uri = `file://${uri}`;
          if (currentId.current === inputId) callback.current.onPaste?.({ ...image, uri, mimeType });
        } catch (error) {
          callback.current.onError?.(error instanceof Error ? error.message : String(error));
        }
      }
    },
  };
}
