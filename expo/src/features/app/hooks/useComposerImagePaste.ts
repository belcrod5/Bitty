import { useEffect, useId, useRef } from "react";
import { NativeEventEmitter, NativeModules, Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";

export type PastedImage = { uri: string; mimeType: string; size?: number; width?: number; height?: number };
const MAX_BYTES = 25 * 1024 * 1024;

// Both native editors hand off file references. The macOS paste event contains
// only a pasteboard change-count marker until native staging completes.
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
    nativeID: inputId,
    pastedTypes: ["image", "fileUrl"],
    onPaste: async (event: { nativeEvent: { dataTransfer: { files: PastedImage[] } } }) => {
      if (currentId.current !== inputId) return;
      for (const file of event.nativeEvent.dataTransfer.files.slice(0, 8)) {
        try {
          const image = file as PastedImage & { type?: string };
          const mimeType = image.type || image.mimeType;
          if (!mimeType?.startsWith("image/")) continue;
          let uri = image.uri;
          if (uri.startsWith("bitty-clipboard-image:")) {
            if (!NativeModules.BittyComposerPaste?.stageImage) throw new Error("画像の貼り付けにはアプリの再ビルドが必要です。");
            const staged: PastedImage = await NativeModules.BittyComposerPaste.stageImage(uri);
            if (currentId.current !== inputId) {
              NativeModules.BittyComposerPaste?.releaseStagedImage?.(staged.uri);
              await FileSystem.deleteAsync(staged.uri, { idempotent: true });
              return;
            }
            callback.current.onPaste?.(staged);
            continue;
          }
          if (uri.startsWith("data:")) throw new Error("画像の貼り付けにはアプリの再ビルドが必要です。");
          if ((image.size || 0) > MAX_BYTES) throw new Error("画像は25MB以下にしてください。");
          if (!uri.startsWith("file://")) uri = `file://${uri}`;
          if (currentId.current === inputId) callback.current.onPaste?.({ ...image, uri, mimeType });
        } catch (error) {
          callback.current.onError?.(error instanceof Error ? error.message : String(error));
        }
      }
    },
  };
}
