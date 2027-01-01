import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { ReplyQuestion } from "../../agent/questions";
import type { UserInputQuestion, UserInputResponse } from "../../codex/userInput";
import { useVisualTheme } from "../theme/VisualThemeContext";

type Props = { disabled: boolean } & (
  | { mode: "blocking"; questions: UserInputQuestion[]; onSubmit: (response: UserInputResponse) => Promise<void> }
  | { mode: "async" | "followup"; questions: ReplyQuestion[]; onSubmit: (text: string) => Promise<void>; onSkip: (() => void) | undefined }
);

export function ChatQuestionPanel(props: Props) {
  const { theme: { colors, typography } } = useVisualTheme();
  const [collapsed, setCollapsed] = useState(false);
  const [showFreeInput, setShowFreeInput] = useState(false);
  const [answers, setAnswers] = useState<{ value: string; option?: number }[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const count = props.questions.length;
  if (!count) return null;

  const answered = answers.filter((entry) => entry?.value.trim()).length;
  const blocked = sending || props.disabled;
  const disabled = blocked || answered !== count;
  const status = props.mode === "blocking" ? "回答待ち・作業停止中" : props.mode === "async" ? "作業中・回答は任意" : "新しいメッセージとして送信";
  const action = sending ? "送信中…" : "回答を送信";
  const muted = { color: colors.textSecondary, ...typography.compact };
  const update = (index: number, value: string, option?: number) => setAnswers((prev) => {
    const next = [...prev];
    next[index] = { value, option };
    return next;
  });
  const submit = async (skip = false) => {
    if (skip ? blocked : disabled) return;
    setSending(true);
    setError("");
    try {
      if (props.mode === "blocking") {
        await props.onSubmit({ answers: skip ? {} : Object.fromEntries(
          props.questions.map(({ id }, index) => [id, { answers: [answers[index].value.trim()] }]),
        ) });
      } else {
        await props.onSubmit(props.questions.map(({ title }, index) => `${title}: ${answers[index].value.trim()}`).join("\n"));
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "回答を送信できませんでした");
    } finally {
      setSending(false);
    }
  };

  return <View testID="chat-question-panel" style={[styles.panel, { backgroundColor: colors.surface, borderColor: colors.border }]}>
    <View style={styles.row}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: !collapsed }}
        onPress={() => setCollapsed(!collapsed)} style={[styles.row, styles.fill]}>
        <View style={[styles.dot, { backgroundColor: props.mode === "blocking" ? colors.warningText : colors.primaryAction }]} />
        <Text style={[muted, styles.fill]}>{status}</Text>
        {count > 1 && <Text style={muted}>{answered}/{count} 回答済み</Text>}
        <Ionicons name={collapsed ? "chevron-up" : "chevron-down"} size={18} color={muted.color} />
      </Pressable>
      {props.mode !== "blocking" && (
        <Pressable accessibilityRole="button" accessibilityLabel={count > 1 ? "回答せずすべて閉じる" : "回答せず閉じる"}
          disabled={sending || !props.onSkip} style={[styles.row, styles.center, styles.close]}
          onPress={() => Alert.alert(count > 1 ? "回答せずにすべて閉じますか？" : "回答せずに閉じますか？", undefined, [
            { text: "キャンセル", style: "cancel" },
            { text: "閉じる", style: "destructive", onPress: props.onSkip },
          ])}>
          <Ionicons name="close" size={22} color={muted.color} />
        </Pressable>
      )}
    </View>
    {!collapsed && <>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        {props.questions.map((question, index) => {
          const title = "question" in question ? question.question : question.title;
          const [heading, ...detail] = title.split("\n");
          const secret = "isSecret" in question && question.isSecret;
          const answer = answers[index];
          const clearChoice = answer?.option === undefined || sending ? undefined : () => update(index, "");
          const pair = count > 1 && question.options?.length === 2;
          return <View key={index} style={[styles.question, index > 0 && styles.divider, { borderColor: colors.borderSubtle }]}>
            <Text accessibilityLiveRegion="polite" style={[count > 1 ? typography.control : typography.subtitle, styles.bold,
              { color: colors.textPrimary }]}>{heading}</Text>
            {!!detail.length && <Text style={muted}>{detail.join("\n")}</Text>}
            {!!question.options?.length && <View style={pair ? styles.pair : styles.question}>
              {question.options.map((option, optionIndex) => {
                const label = typeof option === "string" ? option : option.label;
                const description = typeof option === "string" ? "" : option.description;
                const selected = answer?.option === optionIndex;
                return <Pressable key={optionIndex} accessibilityRole="radio" accessibilityState={{ checked: selected }}
                  accessibilityLabel={`${title}: ${label}`} accessibilityHint={description || undefined} disabled={sending}
                  onPress={() => update(index, label, optionIndex)}
                  style={[styles.row, styles.box, pair && styles.half, { borderColor: selected ? colors.primaryAction : colors.border,
                    backgroundColor: selected ? colors.surfaceActionSoft : colors.surface }]}>
                  <Ionicons name={selected ? "checkmark-circle" : "ellipse-outline"} size={22}
                    color={selected ? colors.primaryAction : colors.textMuted} />
                  <View style={styles.fill}>
                    <Text style={[typography.input, selected && styles.bold,
                      { color: selected ? colors.primaryActionStrong : colors.textPrimary }]}>{label}</Text>
                    {!!description && <Text style={muted}>{description}</Text>}
                  </View>
                </Pressable>;
              })}
            </View>}
            {(showFreeInput || !question.options?.length) && (
              <TextInput accessibilityLabel={title} editable={!sending} secureTextEntry={secret} autoCorrect={!secret} autoCapitalize="none"
                style={[styles.box, typography.control, { color: colors.textPrimary, borderColor: colors.border }]}
                placeholder="回答を入力" placeholderTextColor={colors.textMuted}
                onFocus={clearChoice} onPress={clearChoice}
                value={answer?.option === undefined ? answer?.value ?? "" : ""} onChangeText={(value) => update(index, value)} />
            )}
          </View>;
        })}
        {!showFreeInput && props.questions.some((question) => question.options?.length) && (
          <Pressable accessibilityRole="button" disabled={sending} style={[styles.row, styles.center]} onPress={() => {
            if (count === 1) setAnswers([]);
            setShowFreeInput(true);
          }}>
            <Ionicons name="pencil-outline" size={16} color={muted.color} />
            <Text style={[typography.body, { color: muted.color }]}>自由に入力</Text>
          </Pressable>
        )}
        {props.mode === "blocking" && <Pressable accessibilityRole="button" disabled={blocked}
          style={[styles.row, styles.center]} onPress={() => void submit(true)}>
          <Text style={muted}>{count > 1 ? "すべて見送る" : "見送る"}</Text>
        </Pressable>}
      </ScrollView>
      {!!error && <Text accessibilityRole="alert" style={{ color: colors.dangerTextStrong }}>{error}</Text>}
      <Pressable accessibilityRole="button" accessibilityLabel={props.mode === "async" && !sending ? "質問パネルの回答を送信" : action}
        disabled={disabled} onPress={() => void submit()}
        style={[styles.row, styles.center, styles.button, { backgroundColor: colors.primaryAction }, disabled && styles.disabled]}>
        <Text style={[typography.control, styles.bold, { color: colors.textOnAccent }]}>{action}</Text>
      </Pressable>
    </>}
  </View>;
}

const styles = StyleSheet.create({
  panel: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 14, marginBottom: 8, maxHeight: 420, flexShrink: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
  close: { width: 44 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  content: { gap: 8, paddingBottom: 8 },
  question: { gap: 8 },
  divider: { borderTopWidth: 1, paddingTop: 12 },
  pair: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  half: { flex: 1, minWidth: 130 },
  box: { borderWidth: 1, borderRadius: 11, minHeight: 48, paddingHorizontal: 10, paddingVertical: 8 },
  center: { justifyContent: "center" },
  button: { borderRadius: 11, minHeight: 46, marginBottom: 14 },
  fill: { flex: 1 },
  bold: { fontWeight: "700" },
  disabled: { opacity: 0.4 },
});
