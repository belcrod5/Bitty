import { useEffect, useState } from "react";
import { Alert, AppState, DeviceEventEmitter, ScrollView, Switch, Text, TextInput, TouchableOpacity, View } from "react-native";
import { CodexModelSettings } from "../app/components/CodexModelSettings";
import { useAppSettings } from "../app/contexts/AppSettingsContext";
import { KeyboardAvoidingView } from "../app/keyboardController";
import { useAppStyles } from "../app/styles";
import { useVisualTheme } from "../app/theme/VisualThemeContext";
import { CallerHistoryCard } from "./CallerHistoryCard";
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
  const { theme: { typography, colors } } = useVisualTheme();
  const [details, setDetails] = useState(false);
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
      "オンにした後の国内からの着信を、Macに同期された履歴で確認します。連絡先へのフルアクセスを許可すると、iPhone内で登録済みの番号を除外します。\n\n未登録の番号をRunner経由でCodexとWeb検索に送信し、設定したプロンプトで調べます。調査した番号と事業者名をこの端末に保存し、次回の着信に表示します。特定できない場合は「不明」で登録します。",
      [{ text: "キャンセル", style: "cancel" }, { text: "オンにする", onPress: () => void toggleAutomatic(true) }]);
  }

  async function lookup(number: string) {
    if (!settings || !validPrompt) throw new Error("調査設定のプロンプトを確認してください。");
    const { name } = await runnerSettingsRequest(runnerUrl, runnerToken, "/caller-id/lookup", {
      method: "POST",
      body: JSON.stringify({ phone: number, ...settings, systemPrompt }),
    });
    if (typeof name !== "string" || !name.trim()) throw new Error("調査結果を読み取れませんでした。");
    return /^unknown$/i.test(name.trim()) ? "不明" : name.trim();
  }

  async function run(action: "lookup" | "apply" | "clear") {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      if (action === "lookup") {
        setCandidate("");
        setCandidate(await lookup(phone.trim()));
      } else if (callerDirectory) {
        if (action === "clear") {
          await callerDirectory.setEntry("", "");
          setMessage("すべての登録を解除しました。");
          setAutomaticError("");
        } else {
          if (typeof callerDirectory.renameEntry === "function") await callerDirectory.setEntry(phone.trim(), candidate, "");
          else await callerDirectory.setEntry(phone.trim(), candidate);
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
  const canRegister = canUpdate && status === "enabled";
  const entries = [...(automatic?.entries ?? [])].sort((a, b) => (b.lookedUpAt ?? 0) - (a.lookedUpAt ?? 0));
  const canLookup = validPrompt && !busy && !!phone.trim();
  if (details) return (
    <KeyboardAvoidingView style={styles.settingsScreen} behavior="padding" automaticOffset>
      <ScrollView key="details" contentContainerStyle={styles.settingsContent} keyboardShouldPersistTaps="handled">
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="着信識別に戻る" style={styles.settingsBackButton}
          onPress={() => { savePrompt(); setDraftPrompt(null); setDetails(false); }}>
          <Text style={styles.settingsBackButtonText}>‹ 着信識別</Text>
        </TouchableOpacity>
        <Text style={styles.settingsTitle}>調査設定</Text>
        {settings ? <View style={styles.settingsGroup}>
          <CodexModelSettings purpose="番号調査" model={settings.model} effort={settings.effort}
            onChange={(model, effort) => save({ ...settings, model, effort })} />
          <View style={[styles.settingsInputRow, styles.settingsRowDivider]}>
            <View style={styles.settingsInputContent}>
              <Text style={styles.settingsRowLabel}>システムプロンプト</Text>
              <TextInput accessibilityLabel="システムプロンプト" style={[styles.settingsInlineInput, typography.input]}
                multiline maxLength={4000} autoCorrect={false} autoCapitalize="none"
                value={systemPrompt} onChangeText={setDraftPrompt} onBlur={() => savePrompt()} />
              <Text style={[validPrompt ? styles.settingsRowDescription : styles.settingsErrorText, typography.input]}>
                {validPrompt ? "{TEL} を調査対象の電話番号に置き換えます。" : "{TEL} が必要です。プロンプトは保存されません。"}
              </Text>
            </View>
          </View>
          <TouchableOpacity accessibilityRole="button" style={styles.settingsRow} onPress={() => savePrompt(DEFAULTS.systemPrompt)}>
            <Text style={styles.settingsActionText}>デフォルトに戻す</Text>
          </TouchableOpacity>
        </View> : null}
        {!!settingsError && <Text accessibilityRole="alert" style={[styles.settingsErrorText, typography.input]}>{settingsError}</Text>}
        <Text style={[styles.settingsFooterText, typography.input]}>
          Macの通話履歴に着信が届くと、連絡先とBittyに未登録の番号を調査します。バックグラウンドで更新できなかった場合はBittyを開くと再試行します。
        </Text>
        <Text style={[styles.settingsFooterText, typography.input]}>
          登録した名前は次回の着信に表示されます。iPhoneの連絡先が優先されます。
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );

  return (
    <KeyboardAvoidingView style={styles.settingsScreen} behavior="padding" automaticOffset>
      <ScrollView key="history" contentContainerStyle={styles.settingsContent} keyboardShouldPersistTaps="handled">
        <View style={[styles.settingsButtonRow, { justifyContent: "space-between" }]}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="設定に戻る" style={styles.settingsBackButton} onPress={onBack}>
            <Text style={styles.settingsBackButtonText}>‹ 設定</Text>
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="調査設定" style={styles.settingsBackButton} onPress={() => setDetails(true)}>
            <Text style={styles.settingsBackButtonText}>調査設定 ›</Text>
          </TouchableOpacity>
        </View>
        <Text style={styles.settingsTitle}>着信識別</Text>
        {autoError || settingsError ? <Text accessibilityRole="alert" style={[styles.settingsErrorText, typography.input]}>{autoError || settingsError}</Text> : null}
        {automatic && <View style={styles.settingsSection}>
          <View style={styles.settingsSectionHeader}>
            <Text style={[styles.settingsRowLabel, typography.sectionTitle]}>調査履歴（{entries.length}件）</Text>
          </View>
          {!!automatic.pending && <Text style={[styles.settingsActionText, typography.subtitle]}>{automatic.pending}件を調査中…</Text>}
          {!automatic.pending && automatic.enabled && !!automatic.lastResult &&
            <Text style={[styles.settingsFooterText, typography.input]}>{automatic.lastResult}</Text>}
          {!entries.length && !automatic.pending && <View style={styles.settingsGroup}>
            <Text style={[styles.settingsRowLabel, typography.subtitle, { paddingVertical: 18 }]}>
              登録された番号はありません
            </Text>
          </View>}
          {entries.slice(0, showAll ? undefined : 3).map(entry => (
            <CallerHistoryCard key={JSON.stringify([entry.phone, entry.name, entry.lookedUpAt])} entry={entry}
              enabled={canRegister} lookup={lookup} refresh={refreshAutomatic} />
          ))}
          {entries.length > 3 && <TouchableOpacity accessibilityRole="button" style={styles.settingsRow} onPress={() => setShowAll(!showAll)}>
            <Text style={styles.settingsActionText}>{showAll ? "閉じる" : "すべて表示"}</Text>
          </TouchableOpacity>}
          {entries.some(entry => entry.automatic && entry.name === "不明") && <Text style={[styles.settingsFooterText, typography.input]}>
            直近1時間に自動調査した番号は、チャットで「さっきの電話は田中さんでした」と伝えて名前を変更できます。
          </Text>}
        </View>}

        <View style={styles.settingsSection}>
          <View style={styles.settingsGroup}>
            {automatic && <View style={[styles.settingsRow, styles.settingsRowDivider]}>
              <View style={styles.settingsRowLabelWrap}>
                <Text style={[styles.settingsRowLabel, typography.subtitle]}>未登録の番号を自動調査</Text>
                <Text style={[styles.settingsRowDescription, typography.input]}>{changing ? "設定中…" : automatic.enabled ? "オン・Macの通話履歴と連携" : "オフ"}</Text>
              </View>
              <Switch accessibilityLabel="未登録の番号を自動調査" value={automatic.enabled}
                disabled={changing || busy || (!automatic.enabled && (status !== "enabled" || !validPrompt || !settings))}
                onValueChange={confirmAutomatic} />
            </View>}
            <TouchableOpacity accessibilityRole="button" disabled={!callerDirectory}
              style={[styles.settingsRow, !callerDirectory && styles.buttonDisabled]} onPress={() => {
                void callerDirectory?.openSettings().catch(() => setAutomaticError("iOSの着信識別設定を開けませんでした。"));
              }}>
              <Text style={[styles.settingsRowLabelWrap, styles.settingsRowLabel]}>iOSの着信識別・{callerDirectory ? STATUS[status] : "未対応"}</Text>
              <Text style={styles.settingsActionText}>設定を開く ›</Text>
            </TouchableOpacity>
          </View>
          {!callerDirectory && <Text style={[styles.settingsFooterText, typography.input]}>このバージョンでは手動調査のみ利用できます。</Text>}
        </View>

        <View style={styles.settingsSection}>
          <View style={styles.settingsSectionHeader}><Text style={[styles.settingsRowLabel, typography.sectionTitle]}>手動で調査</Text></View>
          <View style={styles.settingsGroup}>
            <View style={styles.settingsInputRow}>
              <View style={styles.settingsInputContent}>
                <Text style={styles.settingsRowLabel}>電話番号</Text>
                <TextInput accessibilityLabel="電話番号" keyboardType="phone-pad" style={[styles.settingsInlineInput, { fontSize: typography.title.fontSize, minHeight: 46 }]}
                  placeholder="090-0000-0000" placeholderTextColor={colors.groupedTextMuted} editable={!busy} value={phone} onChangeText={(value) => {
                    setPhone(value);
                    setCandidate("");
                    setMessage("");
                    setError("");
                  }} />
                <Text style={[styles.settingsRowDescription, typography.input]}>「番号を調査」を押すと、入力した番号をRunner経由でCodexとWeb検索に送信します。</Text>
              </View>
            </View>
            <TouchableOpacity accessibilityRole="button" style={[styles.settingsRow, styles.settingsRowDivider, !canLookup && styles.buttonDisabled]}
              disabled={!canLookup} onPress={() => run("lookup")}>
              <Text style={styles.settingsActionText}>番号を調査</Text>
            </TouchableOpacity>
            {candidate ? <View style={[styles.settingsRow, styles.settingsRowDivider]}>
              <View style={styles.settingsRowLabelWrap}>
                <Text style={[styles.settingsRowDescription, typography.input]}>調査結果</Text>
                <Text selectable style={[styles.settingsRowLabel, typography.title]}>{candidate}</Text>
              </View>
              <TouchableOpacity accessibilityRole="button" disabled={!canRegister} onPress={() => run("apply")} style={!canRegister && styles.buttonDisabled}>
                <Text style={styles.settingsActionText}>着信に反映</Text>
              </TouchableOpacity>
            </View> : null}
          </View>
          {busy ? <Text style={[styles.settingsFooterText, typography.input]}>処理中…</Text> : null}
          {message ? <Text style={[styles.settingsFooterText, typography.input]}>{message}</Text> : null}
          {error ? <Text accessibilityRole="alert" style={[styles.settingsErrorText, typography.input]}>{error}</Text> : null}
        </View>
        {!!entries.length && <TouchableOpacity accessibilityRole="button" style={styles.settingsRow} disabled={!canUpdate}
          onPress={() => Alert.alert("すべての登録を解除しますか？", "Bittyの着信識別に登録した名前をすべて削除し、自動調査もオフにします。",
            [{ text: "キャンセル", style: "cancel" }, { text: "解除する", style: "destructive", onPress: () => void run("clear") }])}>
          <Text style={styles.settingsDangerText}>すべての登録を解除</Text>
        </TouchableOpacity>}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
