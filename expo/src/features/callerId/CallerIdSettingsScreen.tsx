import { useEffect, useState } from "react";
import { AppState, ScrollView, Text, TextInput, TouchableOpacity, View } from "react-native";
import { CodexModelSettings } from "../app/components/CodexModelSettings";
import { useAppSettings } from "../app/contexts/AppSettingsContext";
import { KeyboardAvoidingView } from "../app/keyboardController";
import { useAppStyles } from "../app/styles";
import { CALLER_LOOKUP_SETTINGS_FIELD, mutatePersistedSettings, readPersistedSettingsField } from "../app/utils/persistedSettingsFile";
import { runnerSettingsRequest } from "../app/utils/runnerSettingsRequest";
import { parseReasoningEffort, type ReasoningEffort } from "../app/utils/settingsParsers";
import { callerDirectory } from "./callerDirectory";

type LookupSettings = { model: string; effort: ReasoningEffort; systemPrompt: string };
const DEFAULTS: LookupSettings = {
  model: "gpt-5.4-mini",
  effort: "low",
  systemPrompt: "{TEL}この番号webで検索して名前だけを教えて",
};
const STATUS = { enabled: "有効", disabled: "無効", unknown: "状態不明" };

function parseSettings(raw: unknown): LookupSettings {
  if (!raw || typeof raw !== "object") return DEFAULTS;
  const { model, effort, systemPrompt } = raw as Partial<LookupSettings>;
  return {
    model: typeof model === "string" && model.trim() ? model : DEFAULTS.model,
    effort: parseReasoningEffort(effort, DEFAULTS.effort),
    systemPrompt: typeof systemPrompt === "string" && systemPrompt.includes("{TEL}") && systemPrompt.length <= 4000
      ? systemPrompt : DEFAULTS.systemPrompt,
  };
}

export function CallerIdSettingsScreen({ onBack }: { onBack: () => void }) {
  const styles = useAppStyles();
  const { runnerUrl, runnerToken } = useAppSettings();
  const [settings, setSettings] = useState<LookupSettings | null>(null);
  const [draftPrompt, setDraftPrompt] = useState<string | null>(null);
  const [status, setStatus] = useState<keyof typeof STATUS>("unknown");
  const [phone, setPhone] = useState("");
  const [candidate, setCandidate] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [settingsError, setSettingsError] = useState("");

  useEffect(() => {
    void readPersistedSettingsField(CALLER_LOOKUP_SETTINGS_FIELD)
      .then((raw) => setSettings(parseSettings(raw)))
      .catch(() => setSettingsError("調査設定を読み込めませんでした。"));
    const directory = callerDirectory;
    if (!directory) return;
    const refresh = () => directory.getStatus().then(setStatus).catch(() => setStatus("unknown"));
    void refresh();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => subscription.remove();
  }, []);

  function save(next: LookupSettings) {
    setSettings(next);
    setSettingsError("");
    void mutatePersistedSettings((current) => ({ ...current, [CALLER_LOOKUP_SETTINGS_FIELD]: next }))
      .catch(() => setSettingsError("調査設定を保存できませんでした。"));
  }

  const systemPrompt = draftPrompt ?? settings?.systemPrompt;
  const validPrompt = systemPrompt?.includes("{TEL}") === true;

  function savePrompt(prompt = draftPrompt) {
    if (settings && prompt?.includes("{TEL}")) {
      save({ ...settings, systemPrompt: prompt });
      setDraftPrompt(null);
    }
  }

  async function run(action: "lookup" | "test" | "apply" | "clear") {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      if (action === "lookup") {
        if (!settings || !validPrompt) return;
        savePrompt();
        setCandidate("");
        const { name } = await runnerSettingsRequest(runnerUrl, runnerToken, "/caller-id/lookup", {
          method: "POST",
          body: JSON.stringify({ phone: phone.trim(), ...settings, systemPrompt }),
        });
        const result = typeof name === "string" ? name.trim() : "";
        if (!result || /^(不明|unknown)$/i.test(result)) {
          setMessage("発信元は不明です。登録は変更していません。");
        } else {
          setCandidate(result);
        }
      } else if (callerDirectory) {
        if (action === "clear") {
          await callerDirectory.setEntry("", "");
          setMessage("登録を解除しました。");
        } else {
          const label = action === "test" ? "Bitty テスト" : candidate;
          await callerDirectory.setEntry(phone.trim(), label);
          setMessage(`${phone.trim()} を「${label}」で登録しました。`);
        }
        setCandidate("");
      }
    } catch (failure) {
      if (failure && typeof failure === "object" && "status" in failure && failure.status === 400) {
        setError("電話番号の形式、モデル、推論レベルとプロンプトを確認してください。");
      } else {
        setError(failure instanceof Error ? failure.message : "処理に失敗しました。");
      }
    } finally {
      setBusy(false);
    }
  }

  const canUpdate = !!callerDirectory && !busy;
  const canRegister = canUpdate && status === "enabled" && !!phone.trim();
  const canLookup = validPrompt && !busy && !!phone.trim();
  return (
    <KeyboardAvoidingView style={styles.settingsScreen} behavior="padding" automaticOffset>
      <ScrollView contentContainerStyle={styles.settingsContent} keyboardShouldPersistTaps="handled">
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="設定に戻る" style={styles.settingsBackButton} onPress={() => { savePrompt(); onBack(); }}>
          <Text style={styles.settingsBackButtonText}>‹ 設定</Text>
        </TouchableOpacity>
        <Text style={styles.settingsTitle}>着信識別</Text>
        <View style={styles.settingsSection}>
          <View style={styles.settingsGroup}>
            <TouchableOpacity accessibilityRole="button" disabled={!callerDirectory}
              style={[styles.settingsRow, !callerDirectory && styles.buttonDisabled]} onPress={() => {
                void callerDirectory?.openSettings().catch(() => setError("iOSの着信識別設定を開けませんでした。"));
              }}>
              <View style={styles.settingsRowLabelWrap}>
                <Text style={styles.settingsRowLabel}>iOSの着信識別・{callerDirectory ? STATUS[status] : "未対応"}</Text>
              </View>
              <Text style={styles.settingsActionText}>設定を開く ›</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.settingsFooterText}>{callerDirectory
            ? "iOSでBittyを有効にすると、ここで登録した番号からの着信に名前を表示します。連絡先の名前が優先されます。登録できるのは最後の1件です。"
            : "このバージョンでは番号の調査のみ利用できます。着信に名前を表示するには、対応するアプリが必要です。"}</Text>
        </View>

        <View style={styles.settingsSection}>
          <View style={styles.settingsGroup}>
            <View style={styles.settingsInputRow}>
              <View style={styles.settingsInputContent}>
                <Text style={styles.settingsRowLabel}>電話番号</Text>
                <TextInput accessibilityLabel="電話番号" keyboardType="phone-pad" style={styles.settingsInlineInput}
                  placeholder="090-0000-0000" editable={!busy} value={phone} onChangeText={(value) => {
                    setPhone(value);
                    setCandidate("");
                    setMessage("");
                    setError("");
                  }} />
                <Text style={styles.settingsRowDescription}>「番号を調査」を押したときだけ、入力した番号をRunner経由でCodexとWeb検索に送信します。</Text>
              </View>
            </View>
            <TouchableOpacity accessibilityRole="button" style={[styles.settingsRow, styles.settingsRowDivider, !canLookup && styles.buttonDisabled]}
              disabled={!canLookup} onPress={() => run("lookup")}>
              <Text style={styles.settingsActionText}>番号を調査</Text>
            </TouchableOpacity>
            {candidate ? <View style={[styles.settingsRow, styles.settingsRowDivider]}>
              <View style={styles.settingsRowLabelWrap}>
                <Text style={styles.settingsRowDescription}>発信元の候補</Text>
                <Text selectable style={styles.settingsRowLabel}>{candidate}</Text>
              </View>
              <TouchableOpacity accessibilityRole="button" disabled={!canRegister} onPress={() => run("apply")} style={!canRegister && styles.buttonDisabled}>
                <Text style={styles.settingsActionText}>着信に反映</Text>
              </TouchableOpacity>
            </View> : null}
            <TouchableOpacity accessibilityRole="button" style={[styles.settingsRow, styles.settingsRowDivider, !canRegister && styles.buttonDisabled]}
              disabled={!canRegister} onPress={() => run("test")}>
              <Text style={styles.settingsActionText}>「Bitty テスト」で登録</Text>
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" style={[styles.settingsRow, !canUpdate && styles.buttonDisabled]} disabled={!canUpdate} onPress={() => run("clear")}>
              <Text style={styles.settingsDangerText}>登録を解除</Text>
            </TouchableOpacity>
          </View>
          {busy ? <Text style={styles.settingsFooterText}>処理中…</Text> : null}
          {message ? <Text style={styles.settingsFooterText}>{message}</Text> : null}
          {error ? <Text accessibilityRole="alert" style={styles.settingsErrorText}>{error}</Text> : null}
        </View>

        <View style={styles.settingsSection}>
          <View style={styles.settingsSectionHeader}><Text style={styles.settingsSectionTitle}>調査設定</Text></View>
          {settings ? <View style={styles.settingsGroup}>
            <CodexModelSettings purpose="番号調査" model={settings.model} effort={settings.effort}
              onChange={(model, effort) => save({ ...settings, model, effort })} />
            <View style={[styles.settingsInputRow, styles.settingsRowDivider]}>
              <View style={styles.settingsInputContent}>
                <Text style={styles.settingsRowLabel}>システムプロンプト</Text>
                <TextInput accessibilityLabel="システムプロンプト" style={styles.settingsInlineInput}
                  multiline maxLength={4000} autoCorrect={false} autoCapitalize="none"
                  value={systemPrompt} onChangeText={setDraftPrompt} onBlur={() => savePrompt()} />
                <Text style={validPrompt ? styles.settingsRowDescription : styles.settingsErrorText}>
                  {validPrompt ? "{TEL} を入力した電話番号に置き換えます。" : "{TEL} が必要です。プロンプトは保存されません。"}
                </Text>
              </View>
            </View>
            <TouchableOpacity accessibilityRole="button" style={styles.settingsRow} onPress={() => savePrompt(DEFAULTS.systemPrompt)}>
              <Text style={styles.settingsActionText}>デフォルトに戻す</Text>
            </TouchableOpacity>
          </View> : null}
          {settingsError ? <Text accessibilityRole="alert" style={styles.settingsErrorText}>{settingsError}</Text> : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
