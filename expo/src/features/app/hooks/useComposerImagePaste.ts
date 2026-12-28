import { useEffect, useId, useRef } from "react";
import { NativeEventEmitter, NativeModules, Platform } from "react-native";
import type { ComposerImageInput } from "../components/ComposerImageButtons";

export type PastedImage = { uri: string; mimeType: string; size?: number; width?: number; height?: number };

// Both native editors hand off file references. The macOS paste event contains
// only a pasteboard change-count marker until native staging completes.
export function useComposerImagePaste(input?: ComposerImageInput) {
  const componentId = useId();
  const inputId = `bitty-composer-image-paste:${componentId}:${input?.scope ?? ""}`;
  const currentId = useRef(inputId); currentId.current = inputId;
  const callback = useRef(input); callback.current = input;
  useEffect(() => {
    currentId.current = inputId;
    return () => { currentId.current = ""; };
  }, [inputId]);
  useEffect(() => {
    if (Platform.OS !== "ios" || !input || !NativeModules.BittyComposerPaste) return;
    const subscription = new NativeEventEmitter(NativeModules.BittyComposerPaste)
      .addListener("BittyComposerImagePaste", (event) => {
        if (event.inputId !== inputId || currentId.current !== inputId) return;
        if (event.error) callback.current?.onError(String(event.error));
        else if (typeof event.uri === "string" && event.uri.startsWith("file://")) void callback.current?.onImage(event);
      });
    return () => subscription.remove();
  }, [inputId, Boolean(input)]);

  if (!input) return {};
  if (Platform.OS === "ios") return { nativeID: inputId };
  if (Platform.OS !== "macos") return {};
  return {
    nativeID: inputId,
    pastedTypes: ["image", "fileUrl"],
    onPaste: (event: { nativeEvent: { dataTransfer: { files: (PastedImage & { type?: string })[] } } }) => {
      if (currentId.current !== inputId) return;
      const uris = event.nativeEvent.dataTransfer.files.slice(0, 8)
        .filter((image) => (image.type || image.mimeType)?.startsWith("image/"))
        .map((image) => image.uri);
      if (uris.length) return input.pick(uris);
    },
  };
}
