import { useEffect, useMemo, useRef, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import { NativeModules, Platform, TouchableOpacity, type StyleProp, type ViewStyle } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import type { PastedImage } from "../hooks/useComposerImagePaste";
import { useVisualTheme } from "../theme/VisualThemeContext";

export function ComposerCameraButton({ scope = "", onImage, onError, disabled, style }: {
  scope?: string; onImage: (image: PastedImage) => void; onError?: (message: string) => void;
  disabled?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const { theme } = useVisualTheme();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const requestScope = useMemo(() => ({}), [scope]);
  const currentScope = useRef<object | null>(requestScope);
  currentScope.current = requestScope;
  useEffect(() => {
    currentScope.current = requestScope;
    return () => { currentScope.current = null; };
  }, [requestScope]);
  if (Platform.OS !== "ios") return null;

  const capture = async () => {
    if (pending.current || disabled) return;
    pending.current = true;
    setBusy(true);
    let sourceUri: string | undefined;
    let staged: PastedImage | undefined;
    const current = () => currentScope.current === requestScope;
    try {
      if (!NativeModules.BittyComposerPaste?.stageImage) throw new Error("撮影画像の添付にはアプリの再ビルドが必要です。");
      const ImagePicker: typeof import("expo-image-picker") = require("expo-image-picker");
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!current()) return;
      if (!permission.granted) throw new Error("カメラへのアクセスを許可してください。iPhoneの設定から変更できます。");
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 1 });
      sourceUri = result.assets?.[0]?.uri;
      if (result.canceled || !sourceUri || !current()) return;
      staged = await NativeModules.BittyComposerPaste.stageImage(sourceUri);
      if (!current()) return;
      onImage(staged!);
      staged = undefined; // The shared attachment flow now owns the staged file.
    } catch (error) {
      if (current()) onError?.(error instanceof Error ? error.message : String(error));
    } finally {
      if (staged) {
        NativeModules.BittyComposerPaste.releaseStagedImage?.(staged.uri);
        await FileSystem.deleteAsync(staged.uri, { idempotent: true }).catch(() => {});
      }
      if (sourceUri && FileSystem.cacheDirectory && sourceUri.startsWith(FileSystem.cacheDirectory)) {
        await FileSystem.deleteAsync(sourceUri, { idempotent: true }).catch(() => {});
      }
      pending.current = false;
      if (currentScope.current) setBusy(false);
    }
  };

  return <TouchableOpacity style={[style, (disabled || busy) && { opacity: 0.5 }]}
    accessibilityRole="button" accessibilityLabel="カメラで撮影して添付"
    accessibilityState={{ disabled: Boolean(disabled || busy), busy }} disabled={disabled || busy}
    onPress={() => void capture()}>
    <Ionicons name="camera-outline" size={20} color={theme.colors.textSecondary} />
  </TouchableOpacity>;
}
