import React from "react";
import { Alert, AppState, DeviceEventEmitter } from "react-native";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";

jest.mock("../keyboardController", () => ({
  KeyboardAvoidingView: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

import { SettingsScreen } from "./SettingsScreen";
import { CALLER_LOOKUP_SETTINGS_FIELD, PRESERVED_SETTINGS_FIELDS } from "../utils/persistedSettingsFile";
import { VisualThemeProvider } from "../theme/VisualThemeContext";

const mockDirectory = {
  getStatus: jest.fn(), openSettings: jest.fn(), setEntry: jest.fn(), renameEntry: jest.fn(), removeEntry: jest.fn(),
  getAutomaticStatus: jest.fn(), setAutomatic: jest.fn(),
};
const autoOff = { enabled: false, entries: [], pending: 0, error: "" };
let mockNativeAvailable = true;
const mockRequest = jest.fn();
let mockStored: Record<string, unknown>;
jest.mock("../../callerId/callerDirectory", () => ({
  CALLER_SYNC_FINISHED: "BittyCallerSyncFinished",
  get callerDirectory() { return mockNativeAvailable ? mockDirectory : null; },
}));
jest.mock("../utils/runnerSettingsRequest", () => ({
  runnerSettingsRequest: (...args: unknown[]) => args[2] === "/caller-id/lookup"
    ? mockRequest(...args)
    : Promise.resolve({}),
}));
jest.mock("../utils/persistedSettingsFile", () => ({
  ...jest.requireActual("../utils/persistedSettingsFile"),
  readPersistedSettingsField: async (field: string) => mockStored[field],
  mutatePersistedSettings: async (mutate: (current: typeof mockStored) => typeof mockStored) => {
    mockStored = mutate(mockStored);
  },
}));

jest.mock("./ICloudCalendarSettingsScreen", () => ({
  ICloudCalendarSettingsScreen: ({ onBack }: { onBack: () => void }) => {
    const { Text, TouchableOpacity } = require("react-native");
    return <TouchableOpacity accessibilityRole="button" accessibilityLabel="設定に戻る" onPress={onBack}><Text>iCloud認証画面</Text></TouchableOpacity>;
  },
}));

jest.mock("../components/CodexAccountSettings", () => ({ CodexAccountSettings: () => null }));
jest.mock("../components/GoogleCloudSettings", () => ({ GoogleCloudSettings: () => null }));
jest.mock("../components/RunnerLoginSettings", () => ({
  RunnerLoginSettings: () => { const { Text } = require("react-native"); return <Text>本人ログインと端末</Text>; },
}));

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
const mockSetStringAsync = jest.fn(async (_text: string) => true);
jest.mock("../clipboard", () => ({
  setStringAsync: (text: string) => mockSetStringAsync(text),
}));

const mockOpenSkiaBoardScreen = jest.fn();
const mockOpenDrawer = jest.fn();
const mockSetActiveScreen = jest.fn();
const mockOpenCloudflareTunnelMonitorScreen = jest.fn();
const mockChangeCloudflareRunnerUrl = jest.fn();
const mockChangeLocalRunnerUrl = jest.fn();
const mockToggleAutoReplyAfterStt = jest.fn();
const mockExportSettingsJson = jest.fn();
const mockSelectTtsProvider = jest.fn();
const mockSelectCodexApprovalPolicy = jest.fn();
const mockSelectModel = jest.fn();
const mockSelectTitleSettings = jest.fn();
const mockSelectThinkOption = jest.fn();
const mockLoadVoices = jest.fn();
const mockSelectVoiceId = jest.fn();
const mockSaveRunnerToken = jest.fn(async (_token: string) => undefined);

const mockSettings = {
  runnerUrl: "https://runner.example.com",
  cloudflareRunnerUrl: "https://runner.example.com",
  localRunnerUrl: "http://mac.local:8788",
  llmDirectory: "/work/bitty",
  llmBackend: "codex",
  modelRef: "gpt-5.5",
  runnerToken: "runner-secret",
  codexApprovalPolicy: "on-request",
  selectedModelLabel: "GPT-5.5",
  reasoningEffort: "high",
  modelOptions: [
    {
      selectionKey: "codex::gpt-5.5",
      label: "GPT-5.5",
      modelId: "gpt-5.5",
      backendId: "codex",
      supportsReasoningEffort: true,
    },
    { selectionKey: "codex::gpt-6-luna", label: "GPT-6 Luna", modelId: "gpt-6-luna", backendId: "codex", supportsReasoningEffort: true, effortOptions: ["low", "medium"] },
    { selectionKey: "codex::gpt-6.1-luna", label: "GPT-6.1 Luna", modelId: "gpt-6.1-luna", backendId: "codex", supportsReasoningEffort: true, effortOptions: ["low", "medium"] },
    { selectionKey: "codex::gpt-6.1-sol", label: "GPT-6.1 Sol", modelId: "gpt-6.1-sol", backendId: "codex", supportsReasoningEffort: true, effortOptions: ["high"] },
  ],
  titleModelId: "gpt-6-luna",
  titleReasoningEffort: "low",
  selectTitleSettings: mockSelectTitleSettings,
  thinkOptions: ["low", "medium", "high"],
  faceIdRequiredForApproval: true,
  ttsProvider: "aivisspeech",
  voicesLoading: false,
  filteredVoices: [{ voiceId: "voice-a", name: "Voice A" }],
  ttsSpeedInput: "1.2",
  ttsSpeed: 1.2,
  lightweightTtsOnCellular: false,
  voiceFilter: "",
  selectedVoiceId: "",
  autoReplyAfterStt: false,
  autoBargeInEnabled: false,
  autoSpeakerPriorityEnabled: true,
  autoSpeakAfterReply: true,
  toolAutoApprovalRuleCount: 2,
  changeCloudflareRunnerUrl: mockChangeCloudflareRunnerUrl,
  changeLocalRunnerUrl: mockChangeLocalRunnerUrl,
  changeLlmDirectory: jest.fn(),
  saveRunnerToken: mockSaveRunnerToken,
  selectCodexApprovalPolicy: mockSelectCodexApprovalPolicy,
  openModelSelect: jest.fn(),
  openThinkSelect: jest.fn(),
  toggleFaceIdRequiredForApproval: jest.fn(),
  selectTtsProvider: mockSelectTtsProvider,
  toggleLightweightTtsOnCellular: jest.fn(),
  loadVoices: mockLoadVoices,
  changeTtsSpeedInput: jest.fn(),
  commitTtsSpeedInput: jest.fn(),
  decreaseTtsSpeed: jest.fn(),
  increaseTtsSpeed: jest.fn(),
  changeVoiceFilter: jest.fn(),
  selectVoiceId: mockSelectVoiceId,
  toggleAutoReplyAfterStt: mockToggleAutoReplyAfterStt,
  toggleAutoBargeInEnabled: jest.fn(),
  toggleAutoSpeakerPriorityEnabled: jest.fn(),
  toggleAutoSpeakAfterReply: jest.fn(),
  exportSettingsJson: mockExportSettingsJson,
  importSettingsJson: jest.fn(),
  clearToolAutoApprovals: jest.fn(),
  selectModel: mockSelectModel,
  selectThinkOption: mockSelectThinkOption,
};

jest.mock("../contexts/AppShellContext", () => ({
  useAppShell: () => ({
    openSkiaBoardScreen: mockOpenSkiaBoardScreen,
    openDrawer: mockOpenDrawer,
    setActiveScreen: mockSetActiveScreen,
    openCloudflareTunnelMonitorScreen: mockOpenCloudflareTunnelMonitorScreen,
  }),
}));

jest.mock("../contexts/AppSettingsContext", () => ({
  useAppSettings: () => mockSettings,
}));

afterEach(() => { jest.restoreAllMocks(); });

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: jest.fn() });

  mockStored = {};
  mockNativeAvailable = true;
  mockDirectory.getStatus.mockResolvedValue("enabled");
  mockDirectory.getAutomaticStatus.mockResolvedValue(autoOff);
  mockDirectory.setAutomatic.mockResolvedValue(undefined);
  mockDirectory.openSettings.mockResolvedValue(undefined);
  mockDirectory.setEntry.mockResolvedValue(undefined);
  mockSettings.titleModelId = "gpt-6-luna";
  mockSettings.titleReasoningEffort = "low";
});

test("renders real settings and wires their actions securely", async () => {
  const screen = await render(<SettingsScreen />);

  expect(screen.getByText("接続")).toBeTruthy();
  expect(screen.getByText("通常チャット")).toBeTruthy();
  expect(screen.getByText("タイトル生成")).toBeTruthy();
  expect(screen.getByText("音声")).toBeTruthy();
  expect(screen.getByText("音声の動作")).toBeTruthy();
  expect(screen.getByText("設定の移行と承認ルール")).toBeTruthy();
  expect(screen.queryByText("作業ディレクトリ")).toBeNull();
  expect(screen.queryByDisplayValue("/work/bitty")).toBeNull();
  expect(screen.queryByText("変更内容はこの端末に自動保存されます。")).toBeNull();
  expect(screen.queryByText("Runnerへの接続先とCodexの実行設定")).toBeNull();
  expect(screen.getByText(/認証トークン.*保存済み承認ルールは移行に含まれません/)).toBeTruthy();
  expect(screen.queryByLabelText("Codexトークン")).toBeNull();
  expect(screen.queryByLabelText("Runnerトークン")).toBeNull();
  expect(screen.getByText("本人ログインと端末")).toBeTruthy();
  expect(screen.getAllByText(/^(本人ログインと端末|接続)$/).map((node) => node.props.children))
    .toEqual(["本人ログインと端末", "接続"]);

  expect(screen.queryByLabelText("Runner URL")).toBeNull();
  await fireEvent.changeText(screen.getByLabelText("ローカルURL"), "http://next.local:8788");
  await fireEvent.changeText(screen.getByLabelText("Cloudflare経由URL"), "https://next.example.com");
  await fireEvent(screen.getByLabelText("文字起こし後に送信"), "valueChange", true);
  await fireEvent.press(screen.getByText("設定をクリップボードへ書き出す"));
  await fireEvent.press(screen.getByLabelText("メニューに戻る"));

  expect(mockChangeLocalRunnerUrl).toHaveBeenCalledWith("http://next.local:8788");
  expect(mockChangeCloudflareRunnerUrl).toHaveBeenCalledWith("https://next.example.com");
  expect(mockToggleAutoReplyAfterStt).toHaveBeenCalledWith(true);
  expect(mockExportSettingsJson).toHaveBeenCalledTimes(1);
  expect(mockOpenSkiaBoardScreen).toHaveBeenCalledTimes(1);
  expect(mockOpenDrawer).toHaveBeenCalledTimes(1);
});

test("opens the dedicated Cloudflare Tunnel monitor from Settings", async () => {
  const screen = await render(<SettingsScreen />);

  expect(screen.getByText("Cloudflare Tunnel")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Cloudflare Tunnelを開く"));

  expect(mockOpenCloudflareTunnelMonitorScreen).toHaveBeenCalledTimes(1);
});

test("shows the build stamp and copies it to the clipboard", async () => {
  const screen = await render(<SettingsScreen />);

  expect(screen.getByText("アプリ情報")).toBeTruthy();
  expect(screen.getByText("ビルド")).toBeTruthy();
  const stampText = screen.getByText(/^dev$|^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \(.+\)$/);

  await fireEvent.press(screen.getByLabelText("ビルドIDをコピー"));

  expect(mockSetStringAsync).toHaveBeenCalledWith(stampText.props.children);
  expect(screen.getByText("コピーしました")).toBeTruthy();
  await screen.unmount();
});

test("uses dropdowns for selectable settings", async () => {
  const screen = await render(<SettingsScreen />);
  expect(screen.getByLabelText("タイトル生成モデル").props.accessibilityValue.text).toBe("GPT-6 Luna");

  await fireEvent.press(screen.getByLabelText("モデル"));
  await fireEvent.press(screen.getAllByText("GPT-5.5").at(-1)!);
  expect(mockSelectModel).toHaveBeenCalledWith("codex::gpt-5.5");

  await fireEvent.press(screen.getByLabelText("タイトル生成モデル"));
  expect(screen.queryByText("自動（Luna）")).toBeNull();
  expect(screen.getByText("GPT-6.1 Sol")).toBeTruthy();
  await fireEvent.press(screen.getByText("GPT-6.1 Luna"));
  expect(mockSelectTitleSettings).toHaveBeenCalledWith("gpt-6.1-luna", "low");
  expect(mockSelectModel).toHaveBeenCalledTimes(1);

  await fireEvent.press(screen.getByLabelText("タイトル生成の推論レベル"));
  await fireEvent.press(screen.getAllByText("中").at(-1)!);
  expect(mockSelectTitleSettings).toHaveBeenLastCalledWith("gpt-6-luna", "medium");

  await fireEvent.press(screen.getByLabelText("推論レベル"));
  await fireEvent.press(screen.getAllByText("低")[0]);
  expect(mockSelectThinkOption).toHaveBeenCalledWith("low");

  await fireEvent.press(screen.getByLabelText("読み上げサービス"));
  await fireEvent.press(screen.getByText("Google"));
  expect(mockSelectTtsProvider).toHaveBeenCalledWith("google");

  await fireEvent.press(screen.getByLabelText("声"));
  expect(mockLoadVoices).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByText("Voice A"));
  expect(mockSelectVoiceId).toHaveBeenCalledWith("voice-a");

  await fireEvent.press(screen.getByLabelText("承認ポリシー"));
  await fireEvent.press(screen.getByText("確認しない"));
  expect(mockSelectCodexApprovalPolicy).toHaveBeenCalledWith("never");
});

test("title effort follows only its selected model and resets with model changes", async () => {
  mockSettings.titleModelId = "gpt-6.1-luna";
  mockSettings.titleReasoningEffort = "medium";
  const screen = await render(<SettingsScreen />);

  await fireEvent.press(screen.getByLabelText("タイトル生成の推論レベル"));
  await fireEvent.press(screen.getAllByText("中").at(-1)!);
  expect(mockSelectTitleSettings).toHaveBeenLastCalledWith("gpt-6.1-luna", "medium");

  await fireEvent.press(screen.getByLabelText("タイトル生成モデル"));
  await fireEvent.press(screen.getByText("GPT-6.1 Sol"));
  expect(mockSelectTitleSettings).toHaveBeenLastCalledWith("gpt-6.1-sol", "high");
  await fireEvent.press(screen.getByLabelText("タイトル生成モデル"));
  await fireEvent.press(screen.getAllByText("GPT-6 Luna").at(-1)!);
  expect(mockSelectTitleSettings).toHaveBeenLastCalledWith("gpt-6-luna", "medium");
  expect(mockSelectThinkOption).not.toHaveBeenCalled();
});

test("switches the visual theme from the display settings", async () => {
  const selectTheme = jest.fn();
  const screen = await render(
    <VisualThemeProvider themeId="standard" onSelectTheme={selectTheme}>
      <SettingsScreen />
    </VisualThemeProvider>
  );

  await fireEvent.press(screen.getByLabelText("表示テーマ"));
  await fireEvent.press(screen.getByText("cyberpunk"));

  expect(selectTheme).toHaveBeenCalledWith("cyberpunk");
});

test("mobile lightweight audio switch changes the saved preference", async () => {
  const screen = await render(<SettingsScreen />);
  await fireEvent(screen.getByLabelText("モバイル通信中は軽量音声"), "valueChange", true);
  expect(mockSettings.toggleLightweightTtsOnCellular).toHaveBeenCalledWith(true);
});


test("opens a separate iCloud authentication screen and returns to settings", async () => {
  const screen = await render(<SettingsScreen />);
  await fireEvent.press(screen.getByLabelText("iCloudを認証"));
  expect(screen.getByText("iCloud認証画面")).toBeTruthy();
  expect(screen.queryByText("アプリ情報")).toBeNull();
  await fireEvent.press(screen.getByLabelText("設定に戻る"));
  expect(screen.getByText("アプリ情報")).toBeTruthy();
});

test("opens the same alarms screen as the lock screen widget", async () => {
  const screen = await render(<SettingsScreen />);
  await fireEvent.press(screen.getByLabelText("アラーム"));
  expect(mockSetActiveScreen).toHaveBeenCalledWith("alarms");
});

test("caller lookup settings persist independently and require the phone placeholder", async () => {
  const screen = await render(<SettingsScreen />);
  await fireEvent.press(screen.getByLabelText("着信識別"));
  expect(screen.queryByLabelText("番号調査モデル")).toBeNull();
  await fireEvent.press(screen.getByLabelText("調査設定"));
  const prompt = "番号 {TEL} の名前を調べる";
  await fireEvent.press(screen.getByLabelText("番号調査モデル"));
  await fireEvent.press(screen.getByText("GPT-6.1 Luna"));
  await fireEvent.press(screen.getByLabelText("番号調査の推論レベル"));
  await fireEvent.press(screen.getByText("中"));
  await fireEvent.changeText(screen.getByLabelText("システムプロンプト"), prompt);
  await fireEvent.press(screen.getByLabelText("着信識別に戻る"));
  await fireEvent.press(screen.getByLabelText("設定に戻る"));
  expect(PRESERVED_SETTINGS_FIELDS).toContain(CALLER_LOOKUP_SETTINGS_FIELD);
  expect(mockStored[CALLER_LOOKUP_SETTINGS_FIELD]).toEqual({ model: "gpt-6.1-luna", effort: "medium", systemPrompt: prompt });
  expect(mockSelectTitleSettings).not.toHaveBeenCalled();
  expect(mockSelectModel).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText("着信識別"));
  expect(screen.queryByLabelText("番号調査モデル")).toBeNull();
  await fireEvent.press(screen.getByLabelText("調査設定"));
  expect(screen.getByDisplayValue(prompt)).toBeTruthy();
  expect(screen.getByLabelText("番号調査モデル").props.accessibilityValue.text).toBe("GPT-6.1 Luna");
  expect(screen.getByLabelText("番号調査の推論レベル").props.accessibilityValue.text).toBe("中");
  await fireEvent.changeText(screen.getByLabelText("システムプロンプト"), "no placeholder");
  await fireEvent(screen.getByLabelText("システムプロンプト"), "blur");
  expect(screen.getByText(/{TEL} が必要/)).toBeTruthy();
  expect(screen.queryByText("番号を調査")).toBeNull();
  expect(mockRequest).not.toHaveBeenCalled();
  expect(mockStored[CALLER_LOOKUP_SETTINGS_FIELD]).toMatchObject({ systemPrompt: prompt });
  await fireEvent.press(screen.getByText("デフォルトに戻す"));
  expect(mockStored[CALLER_LOOKUP_SETTINGS_FIELD]).toEqual({
    model: "gpt-6.1-luna", effort: "medium", systemPrompt: "{TEL}この番号webで検索して名前だけを教えて",
  });
});

test("automatic lookup requires disclosure, persists the chosen prompt before activation and shows live status", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const screen = await render(<SettingsScreen />);
  await fireEvent.press(screen.getByLabelText("着信識別"));
  const systemPrompt = "{TEL} の事業者名を検索";
  await fireEvent.press(screen.getByLabelText("調査設定"));
  await fireEvent.changeText(screen.getByLabelText("システムプロンプト"), systemPrompt);
  await fireEvent.press(screen.getByLabelText("着信識別に戻る"));
  const toggle = screen.getByLabelText("未登録の番号を自動調査");
  expect(toggle.props.value).toBe(false);
  await fireEvent(toggle, "valueChange", true);
  expect(alert.mock.calls[0][1]).toMatch(/Mac.*連絡先.*\n\n.*Codex.*Web/);
  expect(mockDirectory.setAutomatic).not.toHaveBeenCalled();
  mockDirectory.setAutomatic.mockImplementationOnce(async () => {
    expect(mockStored[CALLER_LOOKUP_SETTINGS_FIELD]).toMatchObject({ systemPrompt });
    mockDirectory.getAutomaticStatus.mockResolvedValue({ ...autoOff, enabled: true, pending: 2 });
  });
  await act(async () => alert.mock.calls[0][2]![1].onPress!());
  expect(mockDirectory.setAutomatic).toHaveBeenCalledWith(true);
  expect(toggle.props.value).toBe(true);
  expect(screen.getByText("2件を調査中…")).toBeTruthy();
  mockDirectory.getAutomaticStatus.mockResolvedValue({
    ...autoOff, enabled: true, error: "Macの権限を確認してください。",
    entries: [{ phone: "0300000000", name: "例示株式会社" }, { phone: "09000000000", name: "Bitty テスト" }],
  });
  await act(async () => DeviceEventEmitter.emit("BittyCallerSyncFinished"));
  expect(screen.getByText("例示株式会社")).toBeTruthy();
  expect(screen.getByText("09000000000")).toBeTruthy();
  expect(screen.getByText("Macの権限を確認してください。")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("調査設定"));
  await fireEvent.changeText(screen.getByLabelText("システムプロンプト"), "invalid");
  await fireEvent.press(screen.getByLabelText("着信識別に戻る"));
  await fireEvent(screen.getByLabelText("未登録の番号を自動調査"), "valueChange", false);
  expect(mockDirectory.setAutomatic).toHaveBeenLastCalledWith(false);
  expect(mockRequest).not.toHaveBeenCalled();
});

test("shows an unknown caller result only while automatic investigation is enabled", async () => {
  const lastResult = "発信元は不明です。";
  mockDirectory.getAutomaticStatus.mockResolvedValue({ ...autoOff, enabled: true, lastResult });
  const screen = await render(<SettingsScreen />);
  await fireEvent.press(screen.getByLabelText("着信識別"));
  expect(screen.getByText(lastResult)).toBeTruthy();
  mockDirectory.getAutomaticStatus.mockResolvedValue({ ...autoOff, lastResult });
  await fireEvent(screen.getByLabelText("未登録の番号を自動調査"), "valueChange", false);
  expect(screen.queryByText(lastResult)).toBeNull();
});

test("no automatic activation after rejection by the native caller directory", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const screen = await render(<SettingsScreen />);
  await fireEvent.press(screen.getByLabelText("着信識別"));
  mockDirectory.setAutomatic.mockRejectedValueOnce(new Error("連絡先の権限が必要です。"));
  const toggle = screen.getByLabelText("未登録の番号を自動調査");
  await fireEvent(toggle, "valueChange", true);
  await act(async () => alert.mock.calls[0][2]![1].onPress!());
  expect(toggle.props.value).toBe(false);
  expect(screen.getByText("連絡先の権限が必要です。")).toBeTruthy();
});

test("removing a legacy test entry requires confirmation and preserves other entries and automatic lookup", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const keep = { phone: "0300000000", name: "例示株式会社" };
  const legacy = { phone: "09000000000", name: "Bitty テスト" };
  mockDirectory.getAutomaticStatus.mockResolvedValue({ ...autoOff, enabled: true, entries: [keep, legacy] });
  const screen = await render(<SettingsScreen />);
  await fireEvent.press(screen.getByLabelText("着信識別"));
  expect(screen.queryByText("「Bitty テスト」で登録")).toBeNull();
  await fireEvent.press(screen.getByLabelText("09000000000 の登録を解除"));
  expect(alert.mock.calls[0][1]).toContain("Bitty テスト（09000000000）");
  expect(mockDirectory.removeEntry).not.toHaveBeenCalled();
  mockDirectory.getAutomaticStatus.mockResolvedValue({ ...autoOff, enabled: true, entries: [keep] });
  await act(async () => alert.mock.calls[0][2]![1].onPress!());
  expect(mockDirectory.removeEntry).toHaveBeenCalledWith(legacy.phone, legacy.name);
  expect(mockDirectory.setEntry).not.toHaveBeenCalled();
  expect(mockDirectory.setAutomatic).not.toHaveBeenCalled();
  expect(screen.queryByText(legacy.name)).toBeNull();
  expect(screen.getByText(keep.name)).toBeTruthy();
  expect(screen.getByLabelText("未登録の番号を自動調査").props.value).toBe(true);
  expect(mockRequest).not.toHaveBeenCalled();
});

test("caller ID refreshes after iOS settings and only clears all entries after confirmation", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  mockDirectory.getStatus.mockResolvedValueOnce("disabled");
  const events = jest.mocked(AppState.addEventListener);
  const screen = await render(<SettingsScreen />);
  await fireEvent.press(screen.getByLabelText("着信識別"));
  await fireEvent.press(screen.getByText("設定を開く ›"));
  expect(mockDirectory.openSettings).toHaveBeenCalled();
  const handleChange = events.mock.calls.findLast(([event]) => event === "change")![1];
  expect(screen.getByLabelText("未登録の番号を自動調査").props.disabled).toBe(true);
  mockDirectory.getAutomaticStatus.mockResolvedValueOnce({
    ...autoOff, entries: [{ phone: "09000000000", name: "例示株式会社" }],
  });
  await act(async () => handleChange("active"));
  expect(screen.getByLabelText("未登録の番号を自動調査").props.disabled).toBe(false);
  await fireEvent.press(screen.getByText("すべての登録を解除"));
  expect(mockDirectory.setEntry).not.toHaveBeenCalled();
  await act(async () => alert.mock.calls[0][2]![1].onPress!());
  expect(mockDirectory.setEntry).toHaveBeenLastCalledWith("", "");
  expect(mockRequest).not.toHaveBeenCalled();
  expect(mockStored).toEqual({});
});

test("manual caller lookup only applies the confirmed name for the queried phone", async () => {
  const screen = await render(<SettingsScreen />);
  await fireEvent.press(screen.getByLabelText("着信識別"));
  await fireEvent.changeText(screen.getByLabelText("電話番号"), "09000000000");
  expect(mockRequest).not.toHaveBeenCalled();
  mockRequest.mockRejectedValueOnce(Object.assign(new Error("bad request"), { status: 400 }));
  await fireEvent.press(screen.getByText("番号を調査"));
  expect(screen.getByText(/電話番号の形式、モデル/)).toBeTruthy();
  mockRequest.mockResolvedValueOnce({ name: "不明" }).mockResolvedValue({ name: "例示株式会社" });
  await fireEvent.press(screen.getByText("番号を調査"));
  expect(mockRequest).toHaveBeenCalledWith(mockSettings.runnerUrl, mockSettings.runnerToken, "/caller-id/lookup", {
    method: "POST",
    body: JSON.stringify({ phone: "09000000000", model: "gpt-5.4-mini", effort: "low", systemPrompt: "{TEL}この番号webで検索して名前だけを教えて" }),
  });
  expect(screen.getByText("不明")).toBeTruthy();
  expect(mockDirectory.setEntry).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText("着信に反映"));
  expect(mockDirectory.setEntry).toHaveBeenCalledWith("09000000000", "不明", "");
  mockDirectory.setEntry.mockClear();
  await fireEvent.press(screen.getByText("番号を調査"));
  expect(screen.getByText("例示株式会社")).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("電話番号"), "0300000000");
  expect(screen.queryByText("着信に反映")).toBeNull();
  await fireEvent.press(screen.getByText("番号を調査"));
  expect(mockDirectory.setEntry).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText("着信に反映"));
  expect(mockDirectory.setEntry).toHaveBeenCalledWith("0300000000", "例示株式会社", "");
});

test("without a native caller directory, manual lookup works and directory actions are disabled", async () => {
  mockNativeAvailable = false;
  mockRequest.mockResolvedValueOnce({ name: "例示株式会社" });
  const screen = await render(<SettingsScreen />);
  await fireEvent.press(screen.getByLabelText("着信識別"));
  await fireEvent.changeText(screen.getByLabelText("電話番号"), "09000000000");
  await fireEvent.press(screen.getByText("番号を調査"));
  expect(screen.getByText("例示株式会社")).toBeTruthy();
  expect(screen.queryByLabelText("未登録の番号を自動調査")).toBeNull();
  for (const label of ["設定を開く ›", "着信に反映"]) {
    expect(screen.getByText(label)).toBeDisabled();
  }
  expect(mockDirectory.getStatus).not.toHaveBeenCalled();
});

test("caller cards sort by investigation date and rename without sending the number for another lookup", async () => {
  const phone = "09000000000";
  const recent = { phone, name: "不明", automatic: true, lookedUpAt: new Date(2026, 0, 1, 12, 34).getTime() };
  const old = { phone: "0300000000", name: "以前の登録" };
  mockDirectory.getAutomaticStatus.mockResolvedValue({ ...autoOff, entries: [old, recent] });
  const screen = await render(<SettingsScreen />);
  await fireEvent.press(screen.getByLabelText("着信識別"));
  expect(screen.getAllByText(/調査日時/)[0]).toHaveTextContent(/2026\/01\/01 12:34/);
  expect(screen.getByText("調査日時の記録なし")).toBeTruthy();
  expect(screen.getByText(/さっきの電話は田中さんでした/)).toBeTruthy();
  await fireEvent.press(screen.getByLabelText(phone + " の名前を編集"));
  const input = screen.getByLabelText("着信時の表示名");
  expect(input.props.value).toBe("");
  await fireEvent.changeText(input, "  ");
  expect(screen.getByText("名前を保存")).toBeDisabled();
  await fireEvent.changeText(input, "  田中さん  ");
  mockDirectory.getAutomaticStatus.mockResolvedValue({ ...autoOff, entries: [old, { ...recent, name: "田中さん" }] });
  await fireEvent.press(screen.getByText("名前を保存"));
  expect(mockDirectory.renameEntry).toHaveBeenCalledWith(phone, "不明", "田中さん");
  expect(mockRequest).not.toHaveBeenCalled();
  expect(screen.getByText("田中さん")).toBeTruthy();
  expect(screen.queryByText("不明")).toBeNull();
});

test("a repeat lookup discloses the web search and keeps the previous name until the user applies it", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const phone = "0300000000";
  mockDirectory.getAutomaticStatus.mockResolvedValue({ ...autoOff, entries: [{ phone, name: "田中さん" }] });
  mockRequest.mockResolvedValueOnce({ name: "不明" });
  const screen = await render(<SettingsScreen />);
  await fireEvent.press(screen.getByLabelText("着信識別"));
  await fireEvent.press(screen.getByLabelText(phone + " を再調査"));
  expect(mockRequest).not.toHaveBeenCalled();
  expect(alert.mock.calls[0][1]).toContain("Web検索");
  await act(async () => alert.mock.calls[0][2]![1].onPress!());
  expect(JSON.parse(mockRequest.mock.calls[0][3].body)).toMatchObject({ phone });
  expect(screen.getByText("田中さん")).toBeTruthy();
  expect(screen.getByText(/再調査の結果.*不明/)).toBeTruthy();
  expect(mockDirectory.setEntry).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText("着信に反映"));
  expect(mockDirectory.setEntry).toHaveBeenCalledWith(phone, "不明", "田中さん");
});
