import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ReplyQuestion } from "../../agent/questions";
import { useVisualTheme } from "../theme/VisualThemeContext";

export function ReplyQuestions({ questions, onSelect }: {
  questions: ReplyQuestion[];
  onSelect: (answer: string) => void;
}) {
  const { theme } = useVisualTheme();
  return <View style={styles.questions}>
    {questions.map((question, index) => <View key={index} style={styles.question}>
      <Text selectable style={{ color: theme.colors.textPrimary, fontSize: theme.typography.body.fontSize }}>{question.title}</Text>
      <View style={styles.options}>
        {question.options?.map((option, optionIndex) => <Pressable key={optionIndex} accessibilityRole="button"
          accessibilityLabel={`${question.title}: ${option}`}
          onPress={() => onSelect(`${question.title}: ${option}`)}
          style={[styles.option, { borderColor: theme.colors.borderStrong, backgroundColor: theme.colors.surface }]}>
          <Text style={{ color: theme.colors.textPrimary }}>{option}</Text>
        </Pressable>)}
      </View>
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  questions: { gap: 10, marginTop: 8 },
  question: { gap: 6 },
  options: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  option: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 },
});
