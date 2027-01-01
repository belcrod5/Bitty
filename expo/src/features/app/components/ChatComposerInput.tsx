import { useComposerImagePaste } from "../hooks/useComposerImagePaste";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Ionicons } from "@expo/vector-icons";
import {
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  type NativeSyntheticEvent,
  type TextInputEndEditingEventData,
  type TextInputSubmitEditingEventData,
} from "react-native";
import Reanimated, { useAnimatedStyle, withTiming } from "react-native-reanimated";
import { ComposerImageButtons, type ComposerImageInput } from "./ComposerImageButtons";
import { useAppStyles } from "../styles";
import { useVisualTheme } from "../theme/VisualThemeContext";

export const MACOS_CHAT_SUBMIT_KEY_EVENTS = [{ key: "Enter", metaKey: true }];

type ChatComposerInputProps = {
  imageInput: ComposerImageInput;
  onOpenSlashCommands: () => void;
  fastModeActive: boolean;
  inputRef: RefObject<TextInput | null>;
  value: string;
  showFullscreenButton: boolean;
  onChangeText: (value: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  onSubmit: (value: string, onAccepted: () => void) => Promise<void>;
  submitRequest?: { target: string };
  submitTarget: string;
  onOpenFullscreen: () => void;
  editable?: boolean;
};

export function ChatComposerInput({
  imageInput,
  onOpenSlashCommands,
  fastModeActive,
  inputRef,
  value,
  showFullscreenButton,
  onChangeText,
  onFocus,
  onBlur,
  onSubmit,
  submitRequest,
  submitTarget,
  onOpenFullscreen,
  editable = true,
}: ChatComposerInputProps) {
  const pasteProps = useComposerImagePaste(imageInput);
  const styles = useAppStyles();
  const { theme } = useVisualTheme();
  const latestValueRef = useRef(value);
  const [focused, setFocused] = useState(false);
  const pendingSubmitTarget = useRef<string | null>(null);
  const submitInFlightRef = useRef(false);
  const handledSubmitRequestRef = useRef(submitRequest);

  const expanded = !focused;
  const preview = !focused && value ? value.replace(/[\r\n]+/g, " ") : "";
  const inputStyle = [styles.chatInput, showFullscreenButton && styles.chatComposerInputWithExpandButton];
  // IME変換中に透明な文字色が残らないよう、プレビューの背景で入力内容を覆う。
  const inputBackground = fastModeActive ? styles.chatComposerBackgroundFast : styles.chatComposerBackground;
  const imageButtonsWidth = styles.chatIconButton.width * (Platform.OS === "ios" ? 2 : 1);
  const revealStyle = useAnimatedStyle(() => ({
    maxWidth: withTiming(expanded ? imageButtonsWidth : 0, { duration: 200 }),
    opacity: withTiming(expanded ? 1 : 0, { duration: 160 }),
  }));

  useEffect(() => {
    latestValueRef.current = value;
  }, [value]);

  useEffect(() => {
    if (handledSubmitRequestRef.current === submitRequest) return;
    handledSubmitRequestRef.current = submitRequest;
    if (submitRequest?.target !== submitTarget) return;
    if (Platform.OS === "macos" && focused) {
      pendingSubmitTarget.current = submitTarget;
      inputRef.current?.blur();
      return;
    }
    submit(latestValueRef.current);
  }, [focused, inputRef, onSubmit, submitRequest, submitTarget]);

  const changeText = (next: string) => {
    latestValueRef.current = next;
    onChangeText(next);
  };

  const submit = (
    valueOrEvent?: string | NativeSyntheticEvent<TextInputSubmitEditingEventData>
  ) => {
    if (submitInFlightRef.current) return;
    const submittedValue = typeof valueOrEvent === "string"
      ? valueOrEvent
      : valueOrEvent?.nativeEvent.text ?? value;
    if (submittedValue !== latestValueRef.current) changeText(submittedValue);
    submitInFlightRef.current = true;
    void onSubmit(submittedValue, () => {
      if (latestValueRef.current === submittedValue) changeText("");
    }).finally(() => {
      submitInFlightRef.current = false;
    });
  };

  return (
    <>
      <TouchableOpacity
        style={styles.chatIconButton}
        accessibilityRole="button"
        accessibilityLabel={expanded ? "スラッシュコマンドを開く" : "入力ツールを表示"}
        onPress={expanded ? onOpenSlashCommands : Keyboard.dismiss}
      >
        {expanded
          ? <Ionicons name="code-slash-outline" size={22} color={theme.colors.textSecondary} />
          : <Ionicons name="chevron-forward" size={24} color={theme.colors.textSecondary} />}
      </TouchableOpacity>
      <Reanimated.View
        style={[styles.chatComposerIconRow, revealStyle]}
        pointerEvents={expanded ? "auto" : "none"}
        accessibilityElementsHidden={!expanded}
        importantForAccessibility={expanded ? "auto" : "no-hide-descendants"}
      >
        <ComposerImageButtons input={imageInput} style={styles.chatIconButton} />
      </Reanimated.View>
      <View
        testID="chat-composer-input-wrapper"
        style={[styles.chatComposerInputArea, inputBackground]}
      >
        <TextInput
          {...pasteProps}
          testID="chat-composer-input"
          ref={inputRef}
          style={[inputStyle, preview ? { maxHeight: styles.chatInput.minHeight } : null]}
          value={value}
          editable={editable}
          onChangeText={changeText}
          onSubmitEditing={Platform.OS === "macos" ? submit : undefined}
          {...(Platform.OS === "macos" ? { submitKeyEvents: MACOS_CHAT_SUBMIT_KEY_EVENTS } : {})}
          placeholder="メッセージ"
          placeholderTextColor={theme.colors.textMuted}
          multiline
          textAlignVertical="top"
          onFocus={() => {
            setFocused(true);
            // blur経由の送信予約がonEndEditing未達で残留した場合に、後続の
            // 無関係な編集終了で誤送信しないよう、再フォーカス時に破棄する。
            pendingSubmitTarget.current = null;
            onFocus();
          }}
          onBlur={() => {
            setFocused(false);
            onBlur();
          }}
          onEndEditing={(event: NativeSyntheticEvent<TextInputEndEditingEventData>) => {
            setFocused(false);
            changeText(event.nativeEvent.text);
            const target = pendingSubmitTarget.current;
            pendingSubmitTarget.current = null;
            // IME確定待ちの間にターンが終了しても、次のターンには送らない。
            if (target === submitTarget) submit(event.nativeEvent.text);
          }}
        />
        {preview ? (
          <Text pointerEvents="none" accessible={false} numberOfLines={1} style={[inputStyle, StyleSheet.absoluteFill, inputBackground]}>
            {preview}
          </Text>
        ) : null}
        {showFullscreenButton ? (
          <TouchableOpacity
            style={styles.chatComposerExpandButton}
            onPress={onOpenFullscreen}
            accessibilityRole="button"
            accessibilityLabel="入力欄を全画面表示"
          >
            <Ionicons name="expand-outline" size={16} color={theme.colors.textSecondary} />
          </TouchableOpacity>
        ) : null}
      </View>
    </>
  );
}
