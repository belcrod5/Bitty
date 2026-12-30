import { Ionicons } from "@expo/vector-icons";
import { useMemo, useState } from "react";
import { PanResponder, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { ReplyQuestion } from "../../agent/questions";
import type { UserInputQuestion, UserInputResponse } from "../../codex/userInput";
import { useVisualTheme } from "../theme/VisualThemeContext";

type Props = { disabled: boolean } & (
  | { mode: "blocking"; questions: UserInputQuestion[]; onSubmit: (response: UserInputResponse) => Promise<void> }
  | { mode: "async" | "draft"; questions: ReplyQuestion[]; onSubmit: (text: string) => void | Promise<void> }
);

export function ChatQuestionPanel(props: Props) {
  const { theme } = useVisualTheme();
  const [collapsed, setCollapsed] = useState(false);
  const [page, setPage] = useState(0);
  const [answers, setAnswers] = useState<{ value: string; option?: number }[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const count = props.questions.length;
  const current = Math.min(page, count - 1);
  const question = props.questions[current];
  const answer = answers[current];
  const answered = answers.filter((entry) => entry?.value.trim()).length;
  const last = current === count - 1;
  const blocked = sending || props.disabled;
  const swipe = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, { dx, dy }) => Math.abs(dx) > 15 && Math.abs(dx) > Math.abs(dy) * 2,
    onPanResponderRelease: (_, { dx }) => {
      if (Math.abs(dx) >= 44) setPage(Math.max(0, Math.min(count - 1, current + (dx < 0 ? 1 : -1))));
    },
  }), [count, current]);

  if (!question) return null;
  const title = "question" in question ? question.question : question.title;
  const secret = "isSecret" in question && question.isSecret;
  const tone = props.mode === "blocking" ? theme.tones.warning : theme.tones.info;
  const text = { color: theme.colors.textPrimary, fontSize: theme.typography.body.fontSize };
  const muted = { color: theme.colors.textSecondary, fontSize: theme.typography.compact.fontSize };
  const update = (value: string, option?: number) => setAnswers((prev) => {
    const next = [...prev];
    next[current] = { value, option };
    return next;
  });
  const submit = async (skip = false) => {
    if (blocked || (!skip && answered !== count)) return;
    setSending(true);
    setError("");
    try {
      if (props.mode === "blocking") {
        await props.onSubmit({ answers: skip ? {} : Object.fromEntries(
          props.questions.map(({ id }, index) => [id, { answers: [answers[index].value.trim()] }]),
        ) });
      } else {
        await props.onSubmit(props.questions.map(({ title }, index) => `${title}: ${answers[index].value.trim()}`).join("\n"));
        if (props.mode === "draft") setCollapsed(true);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "回答を送信できませんでした");
    } finally {
      setSending(false);
    }
  };
  const action = sending ? "送信中…" : !last ? "次へ" : props.mode === "draft" ? "入力欄に追加"
    : count > 1 ? "まとめて回答する" : "回答する";
  const disabled = last ? blocked || answered !== count : sending;

  return <View testID="chat-question-panel" style={[styles.panel, { backgroundColor: tone.background, borderColor: tone.foreground }]}
    {...(count > 1 && !collapsed && !sending ? swipe.panHandlers : {})}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: !collapsed }}
      onPress={() => setCollapsed(!collapsed)} style={styles.row}>
      <Ionicons name="help-circle" size={22} color={tone.foreground} />
      <Text style={[styles.bold, { color: tone.foreground }]}>{props.mode === "blocking" ? "回答待ち" : "回答可能"}</Text>
      <Text numberOfLines={1} style={[muted, styles.fill]}>
        {props.mode === "blocking" ? "作業停止中" : props.mode === "async" ? "作業継続中" : "次のメッセージ"}
      </Text>
      {count > 1 && <Text style={[styles.bold, { color: tone.foreground }]}>
        {collapsed ? `${answered}/${count} 回答済み` : `${current + 1} / ${count}`}
      </Text>}
      <Ionicons name={collapsed ? "chevron-up" : "chevron-down"} size={18} color={muted.color} />
    </Pressable>
    {!collapsed && <>
      <ScrollView key={current} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        <Text accessibilityLiveRegion="polite" style={[styles.bold, { color: text.color, fontSize: theme.typography.control.fontSize }]}>{title}</Text>
        {question.options?.map((option, index) => {
          const label = typeof option === "string" ? option : option.label;
          const selected = answer?.option === index;
          return <Pressable key={index} accessibilityRole="radio" accessibilityState={{ checked: selected }} disabled={sending}
            onPress={() => { update(label, index); if (!last) setPage(current + 1); }}
            style={[styles.row, styles.box, { backgroundColor: selected ? tone.background : theme.colors.surface,
              borderColor: selected ? tone.foreground : theme.colors.borderSubtle }]}>
            <Ionicons name={selected ? "radio-button-on" : "radio-button-off"} size={19}
              color={selected ? tone.foreground : muted.color} />
            <View style={styles.fill}>
              <Text style={[text, styles.bold]}>{label}</Text>
              {typeof option !== "string" && !!option.description && <Text style={muted}>{option.description}</Text>}
            </View>
          </Pressable>;
        })}
        <TextInput accessibilityLabel={title} editable={!sending} secureTextEntry={secret} autoCorrect={!secret} autoCapitalize="none"
          style={[text, styles.box, { backgroundColor: theme.colors.surface, borderColor: theme.colors.borderSubtle }]}
          placeholder={question.options?.length ? "その他（自由入力）" : "回答を入力"} placeholderTextColor={muted.color}
          value={answer?.option === undefined ? answer?.value ?? "" : ""}
          onChangeText={(value) => update(value)} />
        {props.mode === "blocking" && <Pressable accessibilityRole="button" disabled={blocked}
          style={styles.skip} onPress={() => void submit(true)}><Text style={muted}>{count > 1 ? "すべて見送る" : "見送る"}</Text></Pressable>}
      </ScrollView>
      {!!error && <Text accessibilityRole="alert" style={{ color: theme.tones.danger.foreground }}>{error}</Text>}
      <View style={styles.row}>
        {count > 1 && <>
          <Pressable accessibilityRole="button" disabled={sending || current === 0}
            onPress={() => setPage(current - 1)} style={[styles.button, styles.box, { backgroundColor: theme.colors.surface,
              borderColor: theme.colors.borderStrong }, current === 0 && styles.disabled]}>
            <Ionicons name="chevron-back" size={15} color={text.color} /><Text style={text}>戻る</Text>
          </Pressable>
          {count <= 5 && <View style={styles.row}>
            {props.questions.map((_, index) => <Ionicons key={index} size={13} color={tone.foreground}
              name={index === current ? "ellipse" : answers[index]?.value.trim() ? "checkmark-circle" : "ellipse-outline"} />)}
          </View>}
        </>}
        <Pressable accessibilityRole="button" disabled={disabled} onPress={() => last ? void submit() : setPage(current + 1)}
          style={[styles.button, styles.fill, { backgroundColor: tone.foreground }, disabled && styles.disabled]}>
          <Text style={[styles.bold, { color: tone.background }]}>{action}</Text>
          {!last && <Ionicons name="chevron-forward" size={15} color={tone.background} />}
        </Pressable>
      </View>
    </>}
  </View>;
}

const styles = StyleSheet.create({
  panel: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingBottom: 8, marginBottom: 8,
    maxHeight: 340, flexShrink: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 7, minHeight: 36 },
  content: { gap: 6, paddingBottom: 8 },
  box: { borderWidth: 1, borderRadius: 8, minHeight: 38, paddingHorizontal: 10, paddingVertical: 6 },
  button: { alignItems: "center", justifyContent: "center", flexDirection: "row", borderRadius: 8, minHeight: 38 },
  fill: { flex: 1 },
  bold: { fontWeight: "700" },
  skip: { alignSelf: "flex-end", padding: 5 },
  disabled: { opacity: 0.4 },
});
