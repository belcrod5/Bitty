import { StyleSheet, Text, View } from "react-native";
import type { ReplyQuestion } from "../../agent/questions";
import { useVisualTheme } from "../theme/VisualThemeContext";

export function ReplyQuestions({ questions }: { questions: ReplyQuestion[] }) {
  const { theme } = useVisualTheme();
  return <View style={styles.questions}>
    {questions.map((question, index) => <View key={index} style={styles.question}>
      <Text selectable style={[theme.typography.body, { color: theme.colors.textPrimary }]}>{question.title}</Text>
      {!!question.options?.length && <Text selectable style={[theme.typography.body, { color: theme.colors.textSecondary }]}>
        {question.options.join(" ・ ")}
      </Text>}
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  questions: { gap: 10, marginTop: 8 },
  question: { gap: 6 },
});
