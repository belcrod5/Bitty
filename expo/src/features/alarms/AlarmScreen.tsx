import { useEffect, useState } from "react";
import { Alert, Linking, ScrollView, Switch, Text, TextInput, TouchableOpacity, View } from "react-native";
import DateTimePicker from "../app/components/DateTimePicker";
import { SettingsSelect } from "../app/components/SettingsSelect";
import { KeyboardAvoidingView } from "../app/keyboardController";
import { useAppShell } from "../app/contexts/AppShellContext";
import { useAppSettings } from "../app/contexts/AppSettingsContext";
import { useAppStyles } from "../app/styles";
import { useVisualTheme } from "../app/theme/VisualThemeContext";
import { AlarmError, dayNames, defaults, repeatLabel, sounds, type Alarm, type AlarmGroup, type AlarmView } from "./alarmModel";
import { observeAlarms, syncAlarms } from "./alarmService";

type Draft = { snapshot: AlarmView; group: boolean; value: Alarm };

export function AlarmScreen() {
  const { openSettingsScreen } = useAppShell();
  const { runnerUrl, runnerToken } = useAppSettings();
  const styles = useAppStyles();
  const { theme } = useVisualTheme();
  const [snapshot, setSnapshot] = useState<AlarmView>();
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let mounted = true;
    setDraft(undefined);
    setSnapshot(undefined);
    setError("");
    const auth = { runnerUrl, runnerToken };
    const unsubscribe = observeAlarms(auth, current => {
      setSnapshot(current);
      setError(current.warning ?? "");
    });
    void syncAlarms(auth, undefined, () => !mounted).catch(failure => {
      if (mounted) setError(failure instanceof AlarmError ? failure.message : "アラームを読み込めませんでした。");
    });
    return () => { mounted = false; unsubscribe(); };
  }, [runnerUrl, runnerToken]);

  function edit(group: boolean, item?: AlarmGroup | Alarm, groupId: string | null = null) {
    if (snapshot) setDraft({ snapshot, group, value: { ...defaults, groupId, id: "", ...item } });
  }

  function submit(input: Record<string, unknown>) {
    if (!snapshot || busy) return;
    const baseRevision = (draft?.snapshot ?? snapshot).revision;
    const save = async () => {
      setBusy(true);
      try {
        await syncAlarms({ runnerUrl, runnerToken }, { baseRevision, ...input });
        setDraft(undefined);
      } catch (failure) {
        Alert.alert("操作できませんでした", failure instanceof AlarmError ? failure.message : "アラームの状態を確認してください。");
      } finally { setBusy(false); }
    };
    if (input.action === "delete" || input.action === "delete_group") {
      Alert.alert("削除しますか？", input.action === "delete_group"
        ? "アラームは残り、現在鳴らないものはオフになります。" : draft?.value.label || draft?.value.time, [
        { text: "キャンセル", style: "cancel" }, { text: "削除", style: "destructive", onPress: save },
      ]);
    } else void save();
  }

  function editor({ group, value: item, snapshot: original }: Draft) {
    const { id, label, enabled, ...fields } = item;
    const change = (patch: Partial<Alarm>) => setDraft({ snapshot: original, group, value: { ...item, ...patch } });
    const [hour, minute] = item.time.split(":").map(Number);
    const name = group ? "グループ名" : "ラベル";
    const action = (id ? "update" : "create") + (group ? "_group" : "");
    return <>
      <View style={styles.settingsGroup}>
        {!group && <View style={[styles.settingsRow, styles.settingsRowDivider]}>
          <Text style={[styles.settingsRowLabel, styles.settingsRowLabelWrap]}>時刻</Text>
          <DateTimePicker mode="time" display="compact" accessibilityLabel="時刻" value={new Date(2000, 0, 1, hour, minute)}
            onChange={(_, date) => { if (date) change({ time: date.toTimeString().slice(0, 5) }); }} />
        </View>}
        <View style={[styles.settingsRow, styles.settingsRowDivider]}>
          <Text style={styles.settingsRowLabel}>{name}</Text>
          <TextInput accessibilityLabel={name} maxLength={64} value={label} onChangeText={label => change({ label })}
            placeholder={group ? "例：夏休み" : "アラーム"} placeholderTextColor={theme.colors.textMuted}
            style={[styles.settingsInlineInput, styles.settingsRowLabelWrap]} />
        </View>
        <View style={styles.settingsRow}>
          <Text style={[styles.settingsRowLabel, styles.settingsRowLabelWrap]}>有効</Text>
          <Switch accessibilityLabel="有効" value={enabled} onValueChange={enabled => change({ enabled })} />
        </View>
      </View>
      {!group && <>
        <View style={styles.settingsGroup}>
          <View style={styles.settingsRow}>
            <Text style={[styles.settingsRowLabel, styles.settingsRowLabelWrap]}>繰り返し</Text>
            <Text style={styles.settingsRowDescription}>{repeatLabel(item.weekdays)}</Text>
          </View>
          <View style={[styles.settingsButtonRow, { paddingBottom: 14, gap: 4 }]}>
            {dayNames.map((day, index) => {
              const selected = item.weekdays.includes(index);
              return <TouchableOpacity key={day} accessibilityRole="checkbox" accessibilityLabel={day + "曜日"} accessibilityState={{ checked: selected }}
                style={{ flex: 1, alignItems: "center", justifyContent: "center", minHeight: 42, borderRadius: 16,
                  backgroundColor: selected ? theme.colors.controlAccent : theme.colors.surfaceGrouped }}
                onPress={() => change({ weekdays: selected ? item.weekdays.filter(n => n !== index) : [...item.weekdays, index].sort() })}>
                <Text style={selected ? styles.settingsPrimaryButtonText : styles.settingsRowLabel}>{day}</Text>
              </TouchableOpacity>;
            })}
          </View>
        </View>
        <View style={styles.settingsGroup}>
          <SettingsSelect icon="albums-outline" label="グループ" selectedValue={item.groupId ?? ""}
            options={[{ label: "なし", value: "" }, ...original.groups.map(g => ({ value: g.id, label: g.label + (g.enabled ? "" : "（オフ）") }))]}
            onSelect={id => change({ groupId: id || null })} />
          <SettingsSelect icon="musical-note-outline" label="サウンド" selectedValue={item.sound}
            options={Object.entries(sounds).map(([value, label]) => ({ value, label }))}
            onSelect={sound => change({ sound: sound as Alarm["sound"] })} />
          <SettingsSelect icon="time-outline" label="スヌーズ" selectedValue={String(item.snoozeMinutes ?? 0)} showDivider={false}
            options={Array.from({ length: 16 }, (_, i) => ({ value: String(i), label: i ? i + "分" : "オフ" }))}
            onSelect={value => change({ snoozeMinutes: Number(value) || null })} />
        </View>
      </>}
      <View style={[styles.settingsButtonRow, { justifyContent: "space-between" }]}>
        <TouchableOpacity accessibilityRole="button" disabled={busy} style={styles.settingsPrimaryButton}
          onPress={() => submit({ action, ...(id ? { id } : {}), label, enabled, ...(group ? {} : fields) })}>
          <Text style={styles.settingsPrimaryButtonText}>保存</Text>
        </TouchableOpacity>
        {!!id && <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={() => submit({ action: group ? "delete_group" : "delete", id })}>
          <Text style={styles.settingsDangerText}>削除</Text>
        </TouchableOpacity>}
      </View>
    </>;
  }

  function section(current: AlarmView, group?: AlarmGroup) {
    const alarms = current.alarms.filter(item => item.groupId === (group?.id ?? null)).sort((a, b) => a.time.localeCompare(b.time));
    return <View key={group?.id ?? "ungrouped"} style={styles.settingsGroup}>
      {group && <View style={[styles.settingsRow, styles.settingsRowDivider]}>
        <TouchableOpacity accessibilityRole="button" style={styles.settingsRowLabelWrap} onPress={() => edit(true, group)}>
          <Text style={styles.settingsRowLabel}>{group.label} ›</Text>
          <Text style={styles.settingsRowDescription}>{alarms.length}件 ・ {group.enabled ? "有効" : "グループ停止中"}</Text>
        </TouchableOpacity>
        <Switch accessibilityLabel={group.label + "を一括切替"} disabled={busy} value={group.enabled}
          onValueChange={enabled => submit({ action: "update_group", id: group.id, enabled })} />
      </View>}
      {alarms.map(item => {
        const state = current.states[item.id];
        const title = item.label || "アラーム";
        return <View key={item.id} style={styles.settingsRowDivider}>
          <View style={styles.settingsRow}>
            <TouchableOpacity accessibilityRole="button" style={[styles.settingsRowLabelWrap, { opacity: item.enabled && (!group || group.enabled) ? 1 : 0.55 }]}
              onPress={() => edit(false, item)}>
              <Text style={{ color: theme.colors.textPrimary, fontSize: 34, fontWeight: "400", fontVariant: ["tabular-nums"] }}>{item.time}</Text>
              <Text style={styles.settingsRowDescription}>{title} ・ {repeatLabel(item.weekdays)}</Text>
            </TouchableOpacity>
            <Switch accessibilityLabel={item.time + title} disabled={busy} value={item.enabled}
              onValueChange={enabled => submit({ action: "update", id: item.id, enabled })} />
          </View>
          {state && state !== "scheduled" && <View style={styles.settingsRow}>
            <TouchableOpacity accessibilityRole="button" onPress={() => submit({ action: "stop", id: item.id })}>
              <Text style={styles.settingsDangerText}>{state === "alerting" ? "停止" : "スヌーズを停止"}</Text>
            </TouchableOpacity>
            {state === "alerting" && !!item.snoozeMinutes && <TouchableOpacity accessibilityRole="button" onPress={() => submit({ action: "snooze", id: item.id })}>
              <Text style={styles.settingsActionText}>スヌーズ（{item.snoozeMinutes}分）</Text>
            </TouchableOpacity>}
          </View>}
        </View>;
      })}
      <TouchableOpacity accessibilityRole="button" style={styles.settingsRow} onPress={() => edit(false, undefined, group?.id)}>
        <Text style={styles.settingsActionText}>＋ {group ? "このグループに追加" : "アラームを追加"}</Text>
      </TouchableOpacity>
    </View>;
  }

  return <KeyboardAvoidingView style={styles.settingsScreen} behavior="padding" automaticOffset>
    <ScrollView key={draft ? "edit" : "list"} contentContainerStyle={styles.settingsContent} keyboardShouldPersistTaps="handled">
      <TouchableOpacity accessibilityRole="button" style={styles.settingsBackButton} onPress={draft ? () => setDraft(undefined) : openSettingsScreen}>
        <Text style={styles.settingsBackButtonText}>{draft ? "‹ キャンセル" : "‹ 設定"}</Text>
      </TouchableOpacity>
      <Text style={styles.settingsTitle}>{draft?.group ? "グループ" : "アラーム"}{draft ? draft.value.id ? "を編集" : "を追加" : ""}</Text>
      {!!error && <Text accessibilityRole="alert" style={styles.settingsErrorText}>{error}</Text>}
      {draft ? editor(draft) : snapshot && <>
        {!snapshot.authorized && <TouchableOpacity accessibilityRole="button" onPress={() => Linking.openSettings()}>
          <Text style={styles.settingsFooterText}>初回の予約時にアラームを許可してください。拒否した場合は設定を開いて許可してください。 ›</Text>
        </TouchableOpacity>}
        {section(snapshot)}
        <TouchableOpacity accessibilityRole="button" onPress={() => edit(true)}>
          <Text style={styles.settingsActionText}>＋ グループを追加</Text>
          <Text style={styles.settingsRowDescription}>「登校日」「夏休み」など、個別のオン・オフを残してまとめて切り替えられます。</Text>
        </TouchableOpacity>
        {snapshot.groups.map(group => section(snapshot, group))}
      </>}
    </ScrollView>
  </KeyboardAvoidingView>;
}
