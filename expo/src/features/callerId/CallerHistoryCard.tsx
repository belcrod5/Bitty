import { useState } from "react";
import { Alert, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useAppStyles } from "../app/styles";
import { useVisualTheme } from "../app/theme/VisualThemeContext";
import { type AutomaticCallerStatus, callerDirectory } from "./callerDirectory";

type Props = {
  entry: AutomaticCallerStatus["entries"][number];
  enabled: boolean;
  lookup: (phone: string) => Promise<string>;
  refresh: () => Promise<void>;
};

const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

export function CallerHistoryCard({ entry, enabled, lookup, refresh }: Props) {
  const styles = useAppStyles();
  const { theme: { typography, colors } } = useVisualTheme();
  const [draft, setDraft] = useState<string | null>(null);
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { phone, name, lookedUpAt } = entry;
  const canEdit = enabled && !!callerDirectory?.renameEntry && !busy;
  const button = { minHeight: 48, justifyContent: "center" } as const;

  async function run(action: "rename" | "lookup" | "apply" | "remove") {
    if (!callerDirectory || busy) return;
    setBusy(true);
    setError("");
    try {
      if (action === "lookup") {
        setResult(await lookup(phone));
        return;
      }
      if (action === "remove") await callerDirectory.removeEntry(phone, name);
      if (action === "apply") await callerDirectory.setEntry(phone, result, name);
      if (action === "rename" && draft?.trim()) await callerDirectory.renameEntry(phone, name, draft.trim());
      setDraft(null);
      setResult("");
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "処理に失敗しました。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.settingsGroup}>
      <View style={[styles.settingsRowDivider, { gap: 5, paddingVertical: 14 }]}>
        <Text style={[styles.settingsRowDescription, typography.input]}>
          {lookedUpAt ? `調査日時　${dateFormat.format(lookedUpAt)}` : "調査日時の記録なし"}
        </Text>
        <Text selectable style={[styles.settingsRowLabel, typography.headline, name === "不明" && { color: colors.warningText }]}>{name}</Text>
        <Text selectable style={[styles.settingsRowLabel, typography.sectionTitle, { fontWeight: "400", fontVariant: ["tabular-nums"] }]}>{phone}</Text>
      </View>
      {draft !== null || result ? <>
        {draft !== null ? <TextInput accessibilityLabel="着信時の表示名" autoFocus maxLength={80}
          style={[styles.settingsInlineInput, { fontSize: typography.title.fontSize, minHeight: 46, marginTop: 12 }]}
          editable={!busy} value={draft} placeholder="着信時の表示名" placeholderTextColor={colors.groupedTextMuted}
          onChangeText={setDraft} /> :
          <Text style={[styles.settingsRowLabel, typography.subtitle, { marginTop: 12 }]}>再調査の結果　{result}</Text>}
        <View style={[styles.settingsButtonRow, { justifyContent: "space-between", flexWrap: "wrap" }]}>
          <TouchableOpacity accessibilityRole="button" style={button} disabled={busy}
            onPress={() => { setDraft(null); setResult(""); setError(""); }}>
            <Text style={styles.settingsActionText}>キャンセル</Text>
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" disabled={!canEdit || draft?.trim() === ""}
            style={[button, (!canEdit || draft?.trim() === "") && styles.buttonDisabled]}
            onPress={() => run(draft === null ? "apply" : "rename")}>
            <Text style={styles.settingsActionText}>{draft === null ? "着信に反映" : "名前を保存"}</Text>
          </TouchableOpacity>
        </View>
      </> : <View style={[styles.settingsButtonRow, { justifyContent: "space-between", flexWrap: "wrap" }]}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${phone} の名前を編集`} style={[button, !canEdit && styles.buttonDisabled]}
          disabled={!canEdit} onPress={() => { setDraft(name === "不明" ? "" : name); setError(""); }}>
          <Text style={[styles.settingsActionText, typography.control]}>名前を編集</Text>
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${phone} を再調査`} style={[button, !canEdit && styles.buttonDisabled]}
          disabled={!canEdit} onPress={() => Alert.alert("この番号を再調査しますか？",
            `${phone} をRunner経由でCodexとWeb検索に送信します。登録名は「着信に反映」を押すまで変わりません。`,
            [{ text: "キャンセル", style: "cancel" }, { text: "再調査", onPress: () => void run("lookup") }])}>
          <Text style={[styles.settingsActionText, typography.control]}>再調査</Text>
        </TouchableOpacity>
        {callerDirectory?.removeEntry && <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${phone} の登録を解除`} style={button}
          disabled={busy} onPress={() => Alert.alert("この登録を解除しますか？", `${name}（${phone}）\n自動調査がオンの場合、連絡先にない番号は調査の対象になります。`,
            [{ text: "キャンセル", style: "cancel" }, { text: "解除する", style: "destructive", onPress: () => void run("remove") }])}>
          <Text style={[styles.settingsDangerText, typography.control]}>削除</Text>
        </TouchableOpacity>}
      </View>}
      {busy && <Text style={[styles.settingsRowLabel, { paddingBottom: 12 }]}>処理中…</Text>}
      {!!error && <Text accessibilityRole="alert" style={[styles.settingsErrorText, typography.input, { paddingBottom: 12 }]}>{error}</Text>}
    </View>
  );
}
