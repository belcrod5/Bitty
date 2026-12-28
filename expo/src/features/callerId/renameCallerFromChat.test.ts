import { Alert } from "react-native";
import { renameCallerFromChat } from "./renameCallerFromChat";

const mockStatus = jest.fn();
const mockRename = jest.fn();
jest.mock("./callerDirectory", () => ({
  CALLER_SYNC_FINISHED: "BittyCallerSyncFinished",
  callerDirectory: {
    getAutomaticStatus: () => mockStatus(),
    renameEntry: (...args: unknown[]) => mockRename(...args),
  },
}));

const current = () => true;
const explicit = "先ほどの着信は田中さんでした。";
const unknown = { name: "不明", phone: "09000000001", automatic: true, lookedUpAt: Date.now() };

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it.each([
  "この人は私の先生です", "この人は私のお母さんでした", "この人はお父さんです",
  "この人はお父さんでした", "この人は田中さんです", "この人田中さんでした", "この人は田中先生でした",
  "さっきの電話は田中さんでしたか？", "さっきの電話、田中さんではなく鈴木さんでした",
  "さっきの電話はたぶん田中さんです", "「この人は田中さんでした」", "> さっきの電話、田中さんでした",
  "さっきの電話、田中さんでした。\nよろしく", "田中さんでした",
])("ignores unrelated or ambiguous text without accessing the directory: %s", text => {
  expect(renameCallerFromChat(text, current)).toBeUndefined();
  expect(mockStatus).not.toHaveBeenCalled();
});

it("offers only recent automatic unknowns with their times and uses the selected number", async () => {
  const other = { ...unknown, phone: "09000000002" };
  mockStatus.mockResolvedValue({ enabled: true, entries: [
    unknown, other, { ...unknown, name: "既存" }, { ...unknown, automatic: false },
    { ...unknown, lookedUpAt: undefined }, { ...unknown, lookedUpAt: Date.now() - 3_600_000 },
    { ...unknown, lookedUpAt: Date.now() + 60_000 },
  ] });
  const alert = jest.spyOn(Alert, "alert").mockImplementation((_, __, buttons) => {
    expect(buttons?.map(button => button.text)).toEqual([
      expect.stringMatching(/\d\d:\d\d +09000000001/), expect.stringMatching(/\d\d:\d\d +09000000002/),
      "通常のチャットに送信", "キャンセル",
    ]);
    buttons![1].onPress!();
  });
  await renameCallerFromChat(explicit, current);
  expect(alert).toHaveBeenCalledTimes(1);
  expect(mockRename).toHaveBeenCalledWith(other.phone, "不明", "田中さん");
});

it.each(["田中", "はるか", "しのぶ"])("resolves この人は%sさんでした to the sole latest unknown", async name => {
  mockStatus.mockResolvedValue({ enabled: true, entries: [unknown] });
  await renameCallerFromChat(`この人は${name}さんでした`, current);
  expect(mockRename).toHaveBeenCalledWith(unknown.phone, "不明", `${name}さん`);
});

it.each(["chat", "cancel"])("allows %s when この人 could mean multiple callers", async action => {
  mockStatus.mockResolvedValue({ enabled: true, entries: [unknown, { ...unknown, phone: "09000000002" }] });
  jest.spyOn(Alert, "alert").mockImplementation((_, __, buttons) => buttons![action === "chat" ? 2 : 3].onPress!());
  expect(await renameCallerFromChat("この人は田中さんでした", current)).toBe(action);
  expect(mockRename).not.toHaveBeenCalled();
});

it("leaves この人 in the conversation if there is no recent unknown", async () => {
  mockStatus.mockResolvedValue({ enabled: true, entries: [] });
  expect(await renameCallerFromChat("この人は田中さんでした", current)).toBe("chat");
});

it.each([
  { pending: 1, entries: [unknown] }, { entries: [{ ...unknown, name: "会社" }, unknown] },
  { enabled: false, entries: [unknown] }, { error: "接続エラー", entries: [unknown] },
])("does not guess a target when status is incomplete or ambiguous", async status => {
  mockStatus.mockResolvedValue({ enabled: true, ...status });
  jest.spyOn(Alert, "alert").mockImplementation((_, __, buttons) => buttons!.at(-1)!.onPress!());
  expect(await renameCallerFromChat(explicit, current)).toBe("cancel");
  expect(mockRename).not.toHaveBeenCalled();
});

it("cancels on switching drafts and never forwards a failed update to chat", async () => {
  mockStatus.mockResolvedValue({ enabled: true, entries: [unknown] });
  expect(await renameCallerFromChat(explicit, () => false)).toBe("cancel");
  expect(mockRename).not.toHaveBeenCalled();
  mockRename.mockRejectedValueOnce(new Error("conflict"));
  await expect(renameCallerFromChat(explicit, current)).rejects.toThrow("conflict");
});
