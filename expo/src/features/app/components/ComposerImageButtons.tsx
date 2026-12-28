import { useEffect, useMemo, useRef, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import { NativeModules, Platform, TouchableOpacity, type StyleProp, type ViewStyle } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import type { PastedImage } from "../hooks/useComposerImagePaste";
import { useVisualTheme } from "../theme/VisualThemeContext";

// Keep selection alive when the user switches between inline and fullscreen editors.
export function useComposerImageInput({ scope, paste, onError, selectionLimit }: {
  scope: string;
  paste: (image: PastedImage) => Promise<void>;
  onError: (message: string) => void;
  selectionLimit: number;
}) {
  const requestScope = useMemo(() => ({}), [scope]);
  const [busyScope, setBusyScope] = useState<object | null>(null);
  const pending = useRef<object | null>(null);
  const busy = busyScope === requestScope;
  const disabled = busy || selectionLimit <= 0;
  const currentScope = useRef<object | null>(requestScope);
  currentScope.current = requestScope;
  useEffect(() => {
    currentScope.current = requestScope;
    return () => { currentScope.current = null; };
  }, [requestScope]);
  const current = () => currentScope.current === requestScope;
  const reportError = (error: unknown) => {
    if (current()) onError(error instanceof Error ? error.message : String(error));
  };
  const onImage = async (image: PastedImage) => {
    try {
      await paste(image);
    } catch (error) {
      if (image.uri.startsWith(`${FileSystem.documentDirectory}chat-media-staging/`)) {
        await FileSystem.deleteAsync(image.uri, { idempotent: true }).catch(() => {});
      }
      reportError(error);
    }
  };

  const pick = async (source: "camera" | "photos" | string[]) => {
    const pasted = Array.isArray(source);
    if (!current() || (!pasted && disabled)) return;
    if (pending.current === requestScope) {
      if (pasted) onError("画像の準備中です。完了後にもう一度貼り付けてください。");
      return;
    }
    pending.current = requestScope;
    setBusyScope(requestScope);
    const native = NativeModules.BittyComposerPaste;
    const mac = Platform.OS === "macos";
    let uris: string[] = [];
    try {
      if (!native?.stageImage || (mac && !pasted && !native.pickImages)) throw new Error("画像の添付にはアプリの再ビルドが必要です。");
      if (pasted) {
        uris = source;
      } else if (mac) {
        uris = await native.pickImages(selectionLimit);
      } else {
        const ImagePicker: typeof import("expo-image-picker") = require("expo-image-picker");
        if (source === "camera") {
          const permission = await ImagePicker.requestCameraPermissionsAsync();
          if (!current()) return;
          if (!permission.granted) throw new Error("カメラへのアクセスを許可してください。iPhoneの設定から変更できます。");
        }
        const result = source === "camera"
          ? await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 1 })
          : await ImagePicker.launchImageLibraryAsync({
              mediaTypes: ["images"], quality: 1, allowsMultipleSelection: true, orderedSelection: true, selectionLimit,
            });
        if (result.canceled) return;
        uris = result.assets.map((asset) => asset.uri);
      }

      for (const uri of uris) {
        if (!current()) return;
        try {
          if (uri.startsWith("data:")) throw new Error("画像の貼り付けにはアプリの再ビルドが必要です。");
          const staged: PastedImage = await native.stageImage(uri);
          if (!current()) {
            native.releaseStagedImage?.(staged.uri);
            await FileSystem.deleteAsync(staged.uri, { idempotent: true });
            return;
          }
          await onImage(staged);
        } catch (error) {
          reportError(error);
        }
      }
    } catch (error) {
      reportError(error);
    } finally {
      if (!mac && FileSystem.cacheDirectory) {
        for (const uri of uris) {
          if (uri.startsWith(FileSystem.cacheDirectory)) {
            await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
          }
        }
      }
      if (current()) {
        pending.current = null;
        setBusyScope(null);
      }
    }
  };

  return { scope, onImage, onError, busy, disabled, pick };
}

export type ComposerImageInput = ReturnType<typeof useComposerImageInput>;

export function ComposerImageButtons({ input, style }: { input: ComposerImageInput; style?: StyleProp<ViewStyle> }) {
  const { theme } = useVisualTheme();
  if (Platform.OS !== "ios" && Platform.OS !== "macos") return null;
  const { busy, disabled, pick } = input;
  const buttonProps = {
    style: [style, disabled && { opacity: 0.5 }],
    accessibilityRole: "button" as const,
    accessibilityState: { disabled, busy },
    disabled,
  };
  return <>
    {Platform.OS === "ios" && <TouchableOpacity {...buttonProps} accessibilityLabel="カメラで撮影して添付"
      onPress={() => void pick("camera")}>
      <Ionicons name="camera-outline" size={24} color={theme.colors.textSecondary} />
    </TouchableOpacity>}
    <TouchableOpacity {...buttonProps} accessibilityLabel={Platform.OS === "macos" ? "画像ファイルを選択して添付" : "写真を選択して添付"}
      onPress={() => void pick("photos")}>
      <Ionicons name="image-outline" size={22} color={theme.colors.textSecondary} />
    </TouchableOpacity>
  </>;
}
