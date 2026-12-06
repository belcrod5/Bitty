import { useState } from "react";
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import type { UserInputQuestion, UserInputResponse } from "../../codex/userInput";
import { useVisualTheme } from "../theme/VisualThemeContext";

export function UserInputForm({ questions, onDecide, disabled = false }: {
  questions: UserInputQuestion[];
  onDecide: (response: UserInputResponse) => void | Promise<void>;
  disabled?: boolean;
}) {
  const { theme } = useVisualTheme();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const text = { color: theme.colors.textPrimary, fontSize: theme.typography.body.fontSize };
  const ready = questions.length > 0 && questions.every((question) => answers[question.id]?.trim());
  const decide = async (response: UserInputResponse) => {
    if (disabled || sending) return;
    setSending(true); setError("");
    try { await onDecide(response); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "回答を送信できませんでした"); }
    finally { setSending(false); }
  };
  return <View style={styles.form}>
      {questions.map((question) => <View key={question.id} style={styles.question}>
        <Text style={text}>{question.question}</Text>
        {question.options?.map((option) => <TouchableOpacity key={option.label} accessibilityRole="radio"
          accessibilityState={{ checked: answers[question.id] === option.label }}
          onPress={() => setAnswers((current) => ({ ...current, [question.id]: option.label }))}
          style={[styles.option, { borderColor: answers[question.id] === option.label ? theme.colors.controlAccent : theme.colors.borderStrong }]}>
          <Text style={text}>{option.label}</Text>
          {!!option.description && <Text style={text}>{option.description}</Text>}
        </TouchableOpacity>)}
        <TextInput style={[styles.option, text, { borderColor: theme.colors.borderStrong }]}
          accessibilityLabel={question.question} placeholder="回答を入力" placeholderTextColor={theme.colors.textSecondary}
          secureTextEntry={question.isSecret} autoCorrect={!question.isSecret} autoCapitalize="none"
          value={answers[question.id] || ""} onChangeText={(value) => setAnswers((current) => ({ ...current, [question.id]: value }))} />
      </View>)}
    {!!error && <Text accessibilityRole="alert" style={text}>{error}</Text>}
    <View style={styles.actions}>
      <TouchableOpacity disabled={disabled || sending} onPress={() => void decide({ answers: {} })}><Text style={text}>見送る</Text></TouchableOpacity>
      <TouchableOpacity disabled={!ready || disabled || sending} onPress={() => void decide({ answers: Object.fromEntries(
        questions.map((question) => [question.id, { answers: [answers[question.id].trim()] }]),
      ) })}><Text style={[text, (!ready || disabled || sending) && styles.disabled]}>{sending ? "送信中…" : "回答する"}</Text></TouchableOpacity>
    </View>
  </View>;
}
const styles = StyleSheet.create({
  form: { gap: 12 }, question: { gap: 10, marginBottom: 16 },
  option: { borderWidth: 1, borderRadius: 8, padding: 12, gap: 4 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 20 }, disabled: { opacity: 0.4 },
});
