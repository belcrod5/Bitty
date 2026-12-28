import { Alert, DeviceEventEmitter } from "react-native";
import { formatMessageTimestampLabel } from "../app/utils/formatting";
import { CALLER_SYNC_FINISHED, callerDirectory, type AutomaticCallerStatus } from "./callerDirectory";

type Entry = AutomaticCallerStatus["entries"][number];
type Candidate = Entry & { lookedUpAt: number };
type Choice = "chat" | "cancel";

function chooseNumber(entries: Candidate[], name: string) {
  return new Promise<Candidate | Choice>((resolve) => {
    Alert.alert(entries.length ? `「${name}」に変更する番号` : "変更できる番号がありません",
      "直近1時間に自動調査した「不明」の番号だけが対象です。", [
        ...entries.map(entry => ({
          text: `${formatMessageTimestampLabel(new Date(entry.lookedUpAt).toISOString())}  ${entry.phone}`,
          onPress: () => resolve(entry),
        })),
        { text: "通常のチャットに送信", onPress: () => resolve("chat") },
        { text: "キャンセル", style: "cancel", onPress: () => resolve("cancel") },
      ]);
  });
}

function recentUnknown(entry: Entry): entry is Candidate {
  if (!entry.lookedUpAt) return false;
  const age = Date.now() - entry.lookedUpAt;
  return entry.automatic === true && entry.name === "不明" && age >= 0 && age < 3_600_000;
}

// Match a standalone statement only. Never interpret quotes, questions or an AI response as an edit.
export function renameCallerFromChat(text: string, current: () => boolean) {
  const directory = callerDirectory;
  if (!directory?.renameEntry) return;
  const statement = text.trim();
  // Without an explicit phone reference, accept only the exact shorthand
  // and a simple name, not a description such as 私のお母さん.
  const shorthand = /^この人は([一-鿿々ノヶ]{1,6}|[ぁ-んァ-ヶー]{1,8}|[a-zA-Z]{1,16})(さん)でした[。！!]?$/.exec(statement);
  const match = shorthand ?? /^(?:(?:さっき|先ほど|今)の(?:電話|着信)(?:の(?:相手|人))?|この番号)は?[、,， 　]*([一-鿿々ぁ-んァ-ヶーa-zA-Z]{1,16})(さん|様|先生|くん)(?:でした|です|だった)[。！!]?$/.exec(statement);
  if (!match || /さん|様|先生|くん|たぶん|多分|おそらく|かも|だった|じゃなく|ではなく/.test(match[1])) return;
  const name = match[1] + match[2];
  return directory.getAutomaticStatus().then(async (status): Promise<Choice | { message: string }> => {
    if (!current()) return "cancel";
    const entries = status.enabled && !status.error ? status.entries.filter(recentUnknown) : [];
    if (!entries.length && shorthand) return "chat";
    const definite = !status.pending && entries.length === 1 && entries[0] === status.entries[0];
    const selected = definite ? entries[0] : await chooseNumber(entries, name);
    if (!current()) return "cancel";
    if (typeof selected === "string") return selected;
    if (!recentUnknown(selected)) throw new Error("expired");
    await directory.renameEntry(selected.phone, selected.name, name);
    DeviceEventEmitter.emit(CALLER_SYNC_FINISHED);
    return { message: `末尾${selected.phone.slice(-4)}の着信名を「${name}」に変更しました。` };
  });
}
