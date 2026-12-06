import { UserInputForm } from "./UserInputForm";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import type { UserInputRequest, UserInputResponse } from "../../codex/userInput";
import { AppModal } from "./AppModal";
import { useVisualTheme } from "../theme/VisualThemeContext";
import { createStylesByTheme, type VisualTheme } from "../theme/visualThemes";

export function UserInputModal(props: {
  request: UserInputRequest | null;
  onDecide: (response: UserInputResponse | null) => void;
}) {
  const { themeId } = useVisualTheme();
  const styles = stylesByTheme[themeId];
  const [now, setNow] = useState(Date.now());
  const request = props.request;
  useEffect(() => {
    setNow(Date.now());
    if (!request) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= request.startedAtMs + 60_000) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, [request]);
  const remaining = request ? Math.max(0, Math.ceil((request.startedAtMs + 60_000 - now) / 1000)) : 0;
  return (
    <AppModal visible={!!request && remaining > 0} transparent animationType="fade"
      onRequestClose={() => props.onDecide({ answers: {} })}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={styles.card}>
          <Text style={styles.title}>質問 · 残り{remaining}秒</Text>
          <ScrollView keyboardShouldPersistTaps="handled">
            {request ? <UserInputForm key={request.requestId} questions={request.questions}
              onDecide={props.onDecide} disabled={remaining === 0} /> : null}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </AppModal>
  );
}

function createStyles(theme: VisualTheme) {
  return StyleSheet.create({
    backdrop: { flex: 1, justifyContent: "center", padding: 24, backgroundColor: theme.approval.backdrop },
    card: { maxHeight: "80%", padding: 20, gap: 16, borderRadius: 12, backgroundColor: theme.colors.surface },
    title: { color: theme.colors.textPrimary, fontSize: theme.typography.title.fontSize, fontWeight: "700" },
  });
}

const stylesByTheme = createStylesByTheme(createStyles);
