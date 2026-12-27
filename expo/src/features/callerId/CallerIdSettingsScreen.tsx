import { useEffect, useState } from "react";
import { Alert, AppState, DeviceEventEmitter, ScrollView, Switch, Text, TextInput, TouchableOpacity, View } from "react-native";
import { CodexModelSettings } from "../app/components/CodexModelSettings";
import { useAppSettings } from "../app/contexts/AppSettingsContext";
import { KeyboardAvoidingView } from "../app/keyboardController";
import { useAppStyles } from "../app/styles";
import { CALLER_LOOKUP_SETTINGS_FIELD, mutatePersistedSettings, readPersistedSettingsField } from "../app/utils/persistedSettingsFile";
import { runnerSettingsRequest } from "../app/utils/runnerSettingsRequest";
import { parseReasoningEffort, type ReasoningEffort } from "../app/utils/settingsParsers";
import { type AutomaticCallerStatus, CALLER_SYNC_FINISHED, callerDirectory } from "./callerDirectory";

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
  const [automatic, setAutomatic] = useState<AutomaticCallerStatus | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [changing, setChanging] = useState(false);
  const [automaticError, setAutomaticError] = useState("");
  const [phone, setPhone] = useState("");
  const [candidate, setCandidate] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [settingsError, setSettingsError] = useState("");

  async function refreshAutomatic() {
    if (!callerDirectory?.getAutomaticStatus) return;
    try {
      setAutomatic(await callerDirectory.getAutomaticStatus());
    } catch {
      setAutomaticError("自動調査の状態を確認できませんでした。");
    }
  }

  useEffect(() => {
    void readPersistedSettingsField(CALLER_LOOKUP_SETTINGS_FIELD)
      .then((raw) => setSettings(parseSettings(raw)))
      .catch(() => setSettingsError("調査設定を読み込めませんでした。"));
    const directory = callerDirectory;
    if (!directory) return;
    const refresh = () => {
      void directory.getStatus().then(setStatus).catch(() => setStatus("unknown"));
      void refreshAutomatic();
    };
    refresh();
    const synced = DeviceEventEmitter.addListener(CALLER_SYNC_FINISHED, refreshAutomatic);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => { subscription.remove(); synced.remove(); };
  }, []);

  async function save(next: LookupSettings) {
    setSettings(next);
    setSettingsError("");
    try {
      await mutatePersistedSettings((current) => ({ ...current, [CALLER_LOOKUP_SETTINGS_FIELD]: next }));
      return true;
    } catch {
      setSettingsError("調査設定を保存できませんでした。");
      return false;
    }
  }

  const systemPrompt = draftPrompt ?? settings?.systemPrompt;
  const validPrompt = systemPrompt?.includes("{TEL}") === true;

  function savePrompt(prompt = draftPrompt) {
    if (settings && prompt?.includes("{TEL}")) {
      save({ ...settings, systemPrompt: prompt });
      setDraftPrompt(null);
    }
  }

  async function toggleAutomatic(enabled: boolean) {
    if (!callerDirectory || changing) return;
    setChanging(true);
    setAutomaticError("");
    try {
      if (enabled) {
        if (!settings || !systemPrompt || !validPrompt) return;
        if (!(await save({ ...settings, systemPrompt }))) return;
        setDraftPrompt(null);
      }
      await callerDirectory.setAutomatic(enabled);
    } catch (failure) {
      setAutomaticError(failure instanceof Error ? failure.message : "自動調査の設定を変更できませんでした。");
    } finally {
      await refreshAutomatic();
      setChanging(false);
    }
  }

  function confirmAutomatic(enabled: boolean) {
    if (!enabled) return void toggleAutomatic(false);
    Alert.alert("未登録の番号を自動で調べますか？",
      "オンにした後の国内からの着信を、Macに同期された履歴で確認します。連絡先へのフルアクセスを許可すると、iPhone内で登録済みの番号を除外します。\n\n未登録の番号をRunner経由でCodexとWeb検索に送信し、設定したプロンプトで調べます。判明した事業者名はこの端末に保存し、次回の着信に表示します。",
      [{ text: "キャンセル", style: "cancel" }, { text: "オンにする", onPress: () => void toggleAutomatic(true) }]);
  }

  async function run(action: "lookup" | "apply" | "clear" | { remove: string; name: string }) {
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
        if (typeof action === "object") {
          await callerDirectory.removeEntry(action.remove, action.name);
        } else if (action === "clear") {
          await callerDirectory.setEntry("", "");
          setMessage("すべての登録を解除しました。");
          setAutomaticError("");
        } else {
          await callerDirectory.setEntry(phone.trim(), candidate);
          setMessage(`${phone.trim()} を「${candidate}」で登録しました。`);
        }
        setCandidate("");
        await refreshAutomatic();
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

  const canUpdate = !!callerDirectory && !busy && !changing;
  const autoError = automaticError || automatic?.error;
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
            {automatic && <View style={[styles.settingsRow, styles.settingsRowDivider]}>
              <View style={styles.settingsRowLabelWrap}>
                <Text style={styles.settingsRowLabel}>未登録の番号を自動調査</Text>
                <Text style={styles.settingsRowDescription}>{changing ? "設定中…" : automatic.pending
                  ? `${automatic.pending}件を調査中…` : "Macの通話履歴と連携"}</Text>
              </View>
              <Switch accessibilityLabel="未登録の番号を自動調査" value={automatic.enabled}
                disabled={changing || (!automatic.enabled && (status !== "enabled" || !validPrompt || !settings))}
                onValueChange={confirmAutomatic} />
            </View>}
          </View>
          {automatic?.enabled && automatic.lastResult
            ? <Text style={styles.settingsFooterText}>{automatic.lastResult}</Text> : null}
          {autoError ? <Text accessibilityRole="alert" style={styles.settingsErrorText}>{autoError}</Text> : null}
          <Text style={styles.settingsFooterText}>{callerDirectory
            ? "登録した名前は次回の着信に表示されます。連絡先の名前が優先されます。着信後に調査し、バックグラウンドで更新できなかった場合はBittyを開くと再試行します。"
            : "このバージョンでは番号の調査のみ利用できます。着信に名前を表示するには、対応するアプリが必要です。"}</Text>
        </View>

        {!!automatic?.entries.length && <View style={styles.settingsSection}>
          <View style={styles.settingsSectionHeader}>
            <Text style={styles.settingsSectionTitle}>登録済み（{automatic.entries.length}件）</Text>
          </View>
          <View style={styles.settingsGroup}>
            {automatic.entries.slice(0, showAll ? undefined : 3).map(({ phone, name }, index) => (
              <View key={phone} style={[styles.settingsRow, index > 0 && styles.settingsRowDivider]}>
                <View style={styles.settingsRowLabelWrap}>
                  <Text selectable style={styles.settingsRowLabel}>{name}</Text>
                  <Text selectable style={styles.settingsRowDescription}>{phone}</Text>
                </View>
                {callerDirectory?.removeEntry && <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${phone} の登録を解除`}
                  disabled={!canUpdate} onPress={() => Alert.alert("この登録を解除しますか？", `${name}（${phone}）\n自動調査がオンの場合、連絡先にない番号は調査の対象になります。`,
                    [{ text: "キャンセル", style: "cancel" }, { text: "解除する", style: "destructive", onPress: () => void run({ remove: phone, name }) }])}>
                  <Text style={styles.settingsDangerText}>解除</Text>
                </TouchableOpacity>}
              </View>
            ))}
            {automatic.entries.length > 3 && <TouchableOpacity accessibilityRole="button"
              style={[styles.settingsRow, styles.settingsRowDivider]} onPress={() => setShowAll(!showAll)}>
              <Text style={styles.settingsActionText}>{showAll ? "閉じる" : "すべて表示"}</Text>
            </TouchableOpacity>}
            <TouchableOpacity accessibilityRole="button" style={[styles.settingsRow, styles.settingsRowDivider]} disabled={!canUpdate}
              onPress={() => Alert.alert("すべての登録を解除しますか？", "Bittyの着信識別に登録した名前をすべて削除し、自動調査もオフにします。",
                [{ text: "キャンセル", style: "cancel" }, { text: "解除する", style: "destructive", onPress: () => void run("clear") }])}>
              <Text style={styles.settingsDangerText}>すべての登録を解除</Text>
            </TouchableOpacity>
          </View>
        </View>}

        <View style={styles.settingsSection}>
          <View style={styles.settingsSectionHeader}><Text style={styles.settingsSectionTitle}>手動で調査</Text></View>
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
                <Text style={styles.settingsRowDescription}>「番号を調査」を押すと、入力した番号をRunner経由でCodexとWeb検索に送信します。</Text>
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
                  {validPrompt ? "{TEL} を調査対象の電話番号に置き換えます。" : "{TEL} が必要です。プロンプトは保存されません。"}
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
