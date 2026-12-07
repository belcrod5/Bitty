import { act, renderHook } from "@testing-library/react-native";
import { useState } from "react";
import { Alert, AppState, Platform } from "react-native";
import * as Clipboard from "../clipboard";
import { useAppSettingsPersistenceController } from "./useAppSettingsPersistenceController";
import { configureLocalRunnerTls } from "../utils/localRunnerTls";
import {
  mutatePersistedSettings,
  readPersistedSettings,
  readPersistedSettingsField,
} from "../utils/persistedSettingsFile";
import {
  loadSecureRunnerCredentials,
  saveSecureRunnerCredentials,
} from "../utils/secureRunnerCredentials";

jest.mock("../clipboard", () => ({
  getStringAsync: jest.fn(),
  setStringAsync: jest.fn(),
}));
jest.mock("../utils/localRunnerTls", () => ({ configureLocalRunnerTls: jest.fn() }));

jest.mock("../utils/persistedSettingsFile", () => ({
  ...jest.requireActual("../utils/persistedSettingsFile"),
  mutatePersistedSettings: jest.fn(),
  readPersistedSettings: jest.fn(),
  readPersistedSettingsField: jest.fn(),
}));

jest.mock("../utils/secureRunnerCredentials", () => ({
  ...jest.requireActual("../utils/secureRunnerCredentials"),
  loadSecureRunnerCredentials: jest.fn(),
  saveSecureRunnerCredentials: jest.fn(),
}));

const mockReadPersistedSettings = jest.mocked(readPersistedSettings);
const mockReadPersistedSettingsField = jest.mocked(readPersistedSettingsField);
const mockMutatePersistedSettings = jest.mocked(mutatePersistedSettings);
const mockLoadSecureRunnerCredentials = jest.mocked(loadSecureRunnerCredentials);
const mockSaveSecureRunnerCredentials = jest.mocked(saveSecureRunnerCredentials);
const mockGetStringAsync = jest.mocked(Clipboard.getStringAsync);
const mockSetStringAsync = jest.mocked(Clipboard.setStringAsync);
const setter = jest.fn();
let appStateChangeListener: ((state: string) => void) | undefined;

function createArgs() {
  return {
    modelOptions: [{ modelId: "default-model", backendId: "codex" }],
    defaultModelRef: "default-model",
    defaultReasoningEffort: "medium",
    defaultSelectedVoiceIds: { elevenlabs: "", google: "", aivisspeech: "" },
    runnerUrl: "http://default-runner",
    runnerToken: "",
    cloudflareAccessClientId: "",
    cloudflareAccessClientSecret: "",
    cloudflareRunnerUrl: "",
    localRunnerUrl: "",
    localRunnerCertificate: "",
    llmBackend: "codex",
    llmDirectory: "",
    registeredDirectories: [],
    sessionTitleOverridesById: {},
    sessionMarkerColorsById: {},
    expandedDirectoryIds: [],
    selectedLlmSessionId: "",
    selectedLlmSessionMaterialized: false,
    modelRef: "default-model",
    reasoningEffort: "medium",
    codexApprovalPolicy: "on-request",
    ttsProvider: "elevenlabs",
    ttsSpeed: 1,
    lightweightTtsOnCellular: false,
    selectedVoiceIdByProvider: { elevenlabs: "", google: "", aivisspeech: "" },
    autoBargeInEnabled: false,
    autoSpeakerPriorityEnabled: false,
    autoReplyAfterStt: false,
    autoSpeakAfterReply: false,
    faceIdRequiredForApproval: false,
    visualThemeId: "standard",
    setRunnerUrl: setter,
    setRunnerToken: setter,
    setCloudflareAccessClientId: setter,
    setCloudflareAccessClientSecret: setter,
    setCloudflareRunnerUrl: setter,
    setLocalRunnerUrl: setter,
    setLocalRunnerCertificate: setter,
    setLlmBackend: setter,
    setLlmDirectory: setter,
    setRegisteredDirectories: setter,
    setSessionTitleOverridesById: setter,
    setSessionMarkerColorsById: setter,
    setExpandedDirectoryIds: setter,
    setSelectedLlmSessionId: setter,
    setSelectedLlmSessionMaterialized: setter,
    selectedLlmSessionIdRef: { current: "" },
    llmConversationSessionIdRef: { current: "" },
    rememberKnownCodexThreadId: jest.fn(),
    setModelRef: setter,
    setReasoningEffort: setter,
    setCodexApprovalPolicy: setter,
    setSelectedVoiceIdByProvider: setter,
    setTtsProvider: setter,
    setLightweightTtsOnCellular: jest.fn(),
    setTtsSpeedWithSync: setter,
    setLlmToolLogCompact: setter,
    setAutoBargeInEnabled: setter,
    setAutoSpeakerPriorityEnabled: setter,
    setAutoReplyAfterStt: setter,
    setAutoSpeakAfterReply: setter,
    setFaceIdRequiredForApproval: setter,
    setVisualThemeId: setter,
    parseRegisteredDirectories: () => [],
    parseSessionTitleOverrides: () => ({}),
    parseSessionMarkerColors: () => ({}),
    parseExpandedDirectoryIds: () => [],
  } as unknown as Omit<
    Parameters<typeof useAppSettingsPersistenceController>[0],
    "settingsLoaded" | "setSettingsLoaded"
  >;
}

async function renderPersistenceController(
  overrides: Partial<ReturnType<typeof createArgs>> = {}
) {
  const args = { ...createArgs(), ...overrides };
  const hook = await renderHook(() => {
    const [settingsLoaded, setSettingsLoaded] = useState(false);
    return useAppSettingsPersistenceController({
      ...args,
      settingsLoaded,
      setSettingsLoaded,
    });
  });
  await act(async () => {});
  await act(async () => {
    jest.advanceTimersByTime(250);
  });
  return hook;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.mocked(configureLocalRunnerTls).mockResolvedValue(false);
  appStateChangeListener = undefined;
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(AppState, "addEventListener").mockImplementation(((_event, listener) => {
    appStateChangeListener = listener as (state: string) => void;
    return { remove: jest.fn() };
  }) as typeof AppState.addEventListener);
  mockReadPersistedSettings.mockResolvedValue({});
  mockReadPersistedSettingsField.mockResolvedValue(undefined);
  mockLoadSecureRunnerCredentials.mockResolvedValue({
    runnerToken: "saved-token",
    cloudflareAccessClientId: "",
    cloudflareAccessClientSecret: "",
  });
  mockMutatePersistedSettings.mockResolvedValue();
  mockSaveSecureRunnerCredentials.mockResolvedValue();
  mockGetStringAsync.mockResolvedValue("");
  mockSetStringAsync.mockResolvedValue(true);
});

test("bootstrap with saved local HTTPS waits for native CA installation before loading settings", async () => {
  const local = "https://mac.local:8789";
  mockReadPersistedSettings.mockResolvedValue({ runnerUrl: local, localRunnerUrl: local,
    localRunnerCertificate: "paired-ca", cloudflareRunnerUrl: "https://runner.example.com" });
  let finish!: (ready: boolean) => void;
  jest.mocked(configureLocalRunnerTls).mockImplementation(() => new Promise<boolean>((resolve) => { finish = resolve; }));
  const setRunnerUrl = jest.fn();
  const args = { ...createArgs(), setRunnerUrl };
  const hook = await renderHook(() => {
    const [settingsLoaded, setSettingsLoaded] = useState(false);
    useAppSettingsPersistenceController({ ...args, settingsLoaded, setSettingsLoaded });
    return settingsLoaded;
  });
  await act(async () => {});
  expect(configureLocalRunnerTls).toHaveBeenCalledWith(local, "paired-ca");
  expect(hook.result.current).toBe(false);
  expect(setRunnerUrl).not.toHaveBeenCalled();
  await act(async () => { finish(true); });
  expect(hook.result.current).toBe(true);
  expect(setRunnerUrl).toHaveBeenCalledWith(local);
});

test("legacy saved HTTP LAN never reappears while bootstrap trust fails", async () => {
  mockReadPersistedSettings.mockResolvedValue({ runnerUrl: "http://192.168.1.5:8788",
    localRunnerUrl: "http://192.168.1.5:8788", cloudflareRunnerUrl: "https://runner.example.com" });
  jest.mocked(configureLocalRunnerTls).mockRejectedValue(new Error("unsupported trust"));
  const setRunnerUrl = jest.fn();
  const setLocalRunnerUrl = jest.fn();
  await renderPersistenceController({ setRunnerUrl, setLocalRunnerUrl });
  expect(setRunnerUrl).toHaveBeenCalledWith("https://runner.example.com");
  expect(setRunnerUrl).not.toHaveBeenCalledWith("http://192.168.1.5:8788");
  expect(setLocalRunnerUrl).toHaveBeenCalledWith("");
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test("legacy unbound credentials require pairing again instead of automatic migration", async () => {
  // 250ms autosaveの認証情報保存(移行を兼ねていた)は削除済み。移行しないと
  // 初回autosaveがJSONから認証キーを落とした時点でtokenが失われる。
  mockReadPersistedSettings.mockResolvedValue({
    runnerToken: "legacy-json-token",
    cloudflareAccessClientId: "legacy-id",
  });
  mockLoadSecureRunnerCredentials.mockResolvedValue({
    runnerToken: "",
    cloudflareAccessClientId: "",
    cloudflareAccessClientSecret: "",
  });
  await renderPersistenceController();

  expect(mockSaveSecureRunnerCredentials).not.toHaveBeenCalled();
});

test("legacy settings-JSON credentials never overwrite existing secure store values", async () => {
  mockReadPersistedSettings.mockResolvedValue({
    runnerToken: "legacy-json-token",
  });
  mockLoadSecureRunnerCredentials.mockResolvedValue({
    runnerToken: "stored-token",
    cloudflareAccessClientId: "",
    cloudflareAccessClientSecret: "",
  });
  await renderPersistenceController();

  expect(mockSaveSecureRunnerCredentials).not.toHaveBeenCalled();
});

test("no migration runs when the secure store could not be read", async () => {
  // 既存値の有無を判定できないまま書くと、読めなかっただけの正しい値を
  // 旧JSONの値で潰しかねない。
  mockReadPersistedSettings.mockResolvedValue({
    runnerToken: "legacy-json-token",
  });
  mockLoadSecureRunnerCredentials.mockRejectedValue(new Error("keychain locked"));
  await renderPersistenceController();

  expect(mockSaveSecureRunnerCredentials).not.toHaveBeenCalled();
});

test("a non-URL runnerUrl in persisted settings is dropped so the default heals it", async () => {
  // 実例: 旧UIでRunner URL欄へtokenが貼られたままJSONに残ると、runnerUrlは
  // 現UIに編集欄がなく経路選択(両URL設定時のみ動作)でも直らないため、
  // 読み込み時に捨てて既定値へ戻すしかない。
  mockReadPersistedSettings.mockResolvedValue({
    runnerUrl: "Ex2S13FWLtoken-shaped-not-a-url",
    localRunnerUrl: "http://127.0.0.1:8788",
  });
  const setRunnerUrl = jest.fn();
  const setLocalRunnerUrl = jest.fn();
  await renderPersistenceController({ setRunnerUrl, setLocalRunnerUrl });

  expect(setRunnerUrl).toHaveBeenCalledWith("");
  expect(setLocalRunnerUrl).toHaveBeenCalledWith("");
});

test("a valid persisted runnerUrl is still applied", async () => {
  mockReadPersistedSettings.mockResolvedValue({
    runnerUrl: "https://runner.example.com",
  });
  const setRunnerUrl = jest.fn();
  await renderPersistenceController({ setRunnerUrl });

  expect(setRunnerUrl).toHaveBeenCalledWith("https://runner.example.com");
});

test("loads a supported visual theme and falls back for an unknown id", async () => {
  const setVisualThemeId = jest.fn();
  mockReadPersistedSettings.mockResolvedValue({ visualThemeId: "cyberpunk" });
  await renderPersistenceController({ setVisualThemeId });
  expect(setVisualThemeId).toHaveBeenLastCalledWith("cyberpunk");

  setVisualThemeId.mockClear();
  mockReadPersistedSettings.mockResolvedValue({ visualThemeId: "highLegibility" });
  await renderPersistenceController({ setVisualThemeId });
  expect(setVisualThemeId).toHaveBeenLastCalledWith("standard");
});

test("does not overwrite settings after their initial read fails", async () => {
  mockReadPersistedSettings.mockRejectedValue(new Error("settings read failed"));

  await renderPersistenceController();

  expect(mockMutatePersistedSettings).not.toHaveBeenCalled();
  expect(mockSaveSecureRunnerCredentials).not.toHaveBeenCalled();
  expect(console.warn).toHaveBeenCalledWith(
    "[settings] failed to read persisted settings",
    expect.any(Error)
  );
});

test("autosave preserves externally owned fields instead of rebuilding them", async () => {
  await renderPersistenceController();

  expect(mockMutatePersistedSettings).toHaveBeenCalled();
  expect(mockSaveSecureRunnerCredentials).not.toHaveBeenCalled();
  const mutate = mockMutatePersistedSettings.mock.calls[0][0];
  const next = mutate({
    skiaBoardCardTextScale: 1.1,
    textFileColorScheme: "light",
    skiaBoardState: { cards: [{ sessionId: "session-1", col: 0, row: 0 }] },
    runnerUrl: "stale-url",
  });

  // 所有者(Skiaボード等)が直接書いたフィールドは保持し、それ以外はReact stateから再構築。
  expect(next.skiaBoardCardTextScale).toBe(1.1);
  expect(next.textFileColorScheme).toBe("light");
  // PRESERVED対象から外れた旧ボード保存(skiaBoardState)は自動保存で消える。
  expect(next).not.toHaveProperty("skiaBoardState");
  expect(next.runnerUrl).toBe("http://default-runner");
});

test("persists and exports the selected visual theme", async () => {
  const hook = await renderPersistenceController({ visualThemeId: "cyberpunk" });
  const mutate = mockMutatePersistedSettings.mock.calls[0][0];
  expect(mutate({}).visualThemeId).toBe("cyberpunk");

  await act(async () => {
    await hook.result.current.exportSettingsJson();
  });
  const exported = JSON.parse(mockSetStringAsync.mock.calls[0][0]);
  expect(exported.appDefaultSettings.visualThemeId).toBe("cyberpunk");
});

test("imports the selected visual theme", async () => {
  mockGetStringAsync.mockResolvedValue(JSON.stringify({
    appDefaultSettings: { visualThemeId: "cyberpunk" },
  }));
  const setVisualThemeId = jest.fn();
  const hook = await renderPersistenceController({ setVisualThemeId });
  setVisualThemeId.mockClear();

  await act(async () => {
    await hook.result.current.importSettingsJson();
  });
  const confirmation = jest.mocked(Alert.alert).mock.calls.find(([title]) => title === "設定をインポート");
  const importButton = (confirmation?.[2] as Array<{ text?: string; onPress?: () => void | Promise<void> }> | undefined)
    ?.find(({ text }) => text === "インポート");
  await act(async () => {
    await importButton?.onPress?.();
  });

  expect(setVisualThemeId).toHaveBeenCalledWith("cyberpunk");
});

test("keeps the selected theme when importing an older backup without a theme", async () => {
  mockGetStringAsync.mockResolvedValue(JSON.stringify({
    appDefaultSettings: { runnerUrl: "https://migrated.example.com" },
  }));
  const setVisualThemeId = jest.fn();
  const hook = await renderPersistenceController({
    visualThemeId: "cyberpunk",
    setVisualThemeId,
  });
  setVisualThemeId.mockClear();

  await act(async () => {
    await hook.result.current.importSettingsJson();
  });
  const confirmation = jest.mocked(Alert.alert).mock.calls.find(([title]) => title === "設定をインポート");
  const importButton = (confirmation?.[2] as Array<{ text?: string; onPress?: () => void | Promise<void> }> | undefined)
    ?.find(({ text }) => text === "インポート");
  await act(async () => {
    await importButton?.onPress?.();
  });

  expect(setVisualThemeId).not.toHaveBeenCalled();
});

test("clipboard export excludes authentication credentials and approval rules", async () => {
  const hook = await renderPersistenceController();

  await act(async () => {
    await hook.result.current.exportSettingsJson();
  });

  const exported = JSON.parse(mockSetStringAsync.mock.calls[0][0]);
  expect(exported.appDefaultSettings.runnerUrl).toBe("http://default-runner");
  expect(exported.appDefaultSettings).not.toHaveProperty("runnerToken");
  expect(exported.appDefaultSettings).not.toHaveProperty("cloudflareAccessClientId");
  expect(exported.appDefaultSettings).not.toHaveProperty("cloudflareAccessClientSecret");
  expect(exported.appDefaultSettings).not.toHaveProperty("toolAutoApprovalRules");
  expect(Alert.alert).toHaveBeenCalledWith("書き出し完了", "設定をクリップボードへコピーしました。");
});

test("clipboard export does not include the skia board state", async () => {
  const hook = await renderPersistenceController();

  await act(async () => {
    await hook.result.current.exportSettingsJson();
  });

  const exported = JSON.parse(mockSetStringAsync.mock.calls[0][0]);
  expect(exported.appDefaultSettings).not.toHaveProperty("skiaBoardState");
});

test("device settings export excludes Runner-owned session and directory metadata", async () => {
  const hook = await renderPersistenceController();
  await act(async () => { await hook.result.current.exportSettingsJson(); });
  const exported = JSON.parse(mockSetStringAsync.mock.calls[0][0]).appDefaultSettings;
  for (const field of ["registeredDirectories", "sessionTitleOverridesById", "sessionMarkerColorsById", "composerMessageHistory", "composerDrafts"]) {
    expect(exported).not.toHaveProperty(field);
  }
});

test("clipboard import ignores the skia board state in old backups", async () => {
  // 旧形式のバックアップにボード配置が入っていても取り込まない(正本はランナー)。
  mockGetStringAsync.mockResolvedValue(JSON.stringify({
    appDefaultSettings: {
      runnerUrl: "https://migrated.example.com",
      skiaBoardState: {
        cards: [{ sessionId: "session-1", col: 0, row: 1 }],
      },
    },
  }));
  const hook = await renderPersistenceController();

  await act(async () => {
    await hook.result.current.importSettingsJson();
  });
  const confirmation = jest.mocked(Alert.alert).mock.calls.find(([title]) => title === "設定をインポート");
  const importButton = (confirmation?.[2] as Array<{ text?: string; onPress?: () => void | Promise<void> }> | undefined)
    ?.find(({ text }) => text === "インポート");

  mockMutatePersistedSettings.mockClear();
  await act(async () => {
    importButton?.onPress?.();
  });

  for (const [mutate] of mockMutatePersistedSettings.mock.calls) {
    expect(mutate({})).not.toHaveProperty("skiaBoardState");
  }
  expect(jest.mocked(Alert.alert).mock.calls.some(([title]) => title === "インポート完了")).toBe(true);
});

test("import confirmation identifies settings that must be reconfigured", async () => {
  mockGetStringAsync.mockResolvedValue(JSON.stringify({
    appDefaultSettings: { runnerUrl: "https://migrated.example.com" },
  }));
  const hook = await renderPersistenceController();

  await act(async () => {
    await hook.result.current.importSettingsJson();
  });

  expect(Alert.alert).toHaveBeenCalledWith(
    "設定をインポート",
    expect.stringMatching(/認証トークン.*Cloudflare認証情報.*保存済み承認ルール.*移行先で再設定/),
    expect.any(Array)
  );
});

test("clipboard import is persisted before it is applied", async () => {
  mockGetStringAsync.mockResolvedValue(JSON.stringify({
    appDefaultSettings: { runnerUrl: "https://migrated.example.com" },
  }));
  let finishSave = () => {};
  const setRunnerUrl = jest.fn();
  const hook = await renderPersistenceController({ setRunnerUrl });
  mockMutatePersistedSettings.mockImplementationOnce(() => new Promise<void>((resolve) => {
    finishSave = resolve;
  }));

  await act(async () => {
    await hook.result.current.importSettingsJson();
  });
  const confirmation = jest.mocked(Alert.alert).mock.calls.find(([title]) => title === "設定をインポート");
  const importButton = (confirmation?.[2] as Array<{ text?: string; onPress?: () => void | Promise<void> }> | undefined)
    ?.find(({ text }) => text === "インポート");

  let importPromise: void | Promise<void>;
  await act(async () => {
    importPromise = importButton?.onPress?.();
    await Promise.resolve();
  });
  expect(setRunnerUrl).not.toHaveBeenCalledWith("https://migrated.example.com");

  finishSave();
  await act(async () => {
    await importPromise;
  });
  expect(setRunnerUrl).toHaveBeenCalledWith("https://migrated.example.com");
  expect(Alert.alert).toHaveBeenCalledWith("インポート完了", expect.any(String));
});

test("clipboard import leaves current state unchanged when persistence fails", async () => {
  mockGetStringAsync.mockResolvedValue(JSON.stringify({
    appDefaultSettings: { runnerUrl: "https://migrated.example.com" },
  }));
  const setRunnerUrl = jest.fn();
  const hook = await renderPersistenceController({ setRunnerUrl });
  mockMutatePersistedSettings.mockRejectedValueOnce(new Error("settings write failed"));

  await act(async () => {
    await hook.result.current.importSettingsJson();
  });
  const confirmation = jest.mocked(Alert.alert).mock.calls.find(([title]) => title === "設定をインポート");
  const importButton = (confirmation?.[2] as Array<{ text?: string; onPress?: () => void | Promise<void> }> | undefined)
    ?.find(({ text }) => text === "インポート");

  await act(async () => {
    await importButton?.onPress?.();
  });

  expect(setRunnerUrl).not.toHaveBeenCalledWith("https://migrated.example.com");
  expect(Alert.alert).toHaveBeenCalledWith("インポート失敗", "settings write failed");
});

test("clipboard import never restores credentials from an old settings payload", async () => {
  mockLoadSecureRunnerCredentials.mockResolvedValue({
    runnerToken: "",
    cloudflareAccessClientId: "",
    cloudflareAccessClientSecret: "",
  });
  mockGetStringAsync.mockResolvedValue(JSON.stringify({
    appDefaultSettings: {
      runnerUrl: "https://migrated.example.com",
      runnerToken: "legacy-runner-secret",
      cloudflareAccessClientId: "legacy-cloudflare-id",
      cloudflareAccessClientSecret: "legacy-cloudflare-secret",
      toolAutoApprovalRules: { "session:command": true },
      toolAutoApprovalMap: { "session:other-command": true },
    },
  }));
  const setRunnerToken = jest.fn();
  const setCloudflareAccessClientId = jest.fn();
  const setCloudflareAccessClientSecret = jest.fn();
  const hook = await renderPersistenceController({
    setRunnerToken,
    setCloudflareAccessClientId,
    setCloudflareAccessClientSecret,
  } as Parameters<typeof renderPersistenceController>[0]);

  await act(async () => {
    await hook.result.current.importSettingsJson();
  });
  const confirmation = jest.mocked(Alert.alert).mock.calls.find(([title]) => title === "設定をインポート");
  const importButton = (confirmation?.[2] as Array<{ text?: string; onPress?: () => void | Promise<void> }> | undefined)
    ?.find(({ text }) => text === "インポート");

  setRunnerToken.mockClear();
  setCloudflareAccessClientId.mockClear();
  setCloudflareAccessClientSecret.mockClear();
  await act(async () => {
    importButton?.onPress?.();
  });

  expect(setRunnerToken).toHaveBeenCalledWith("");
  expect(setCloudflareAccessClientId).toHaveBeenCalledWith("");
  expect(setCloudflareAccessClientSecret).toHaveBeenCalledWith("");
});

test("keeps a persisted unsent local session as an unlocked draft", async () => {
  mockReadPersistedSettings.mockResolvedValue({
    selectedLlmSessionId: "local-session",
    selectedLlmSessionMaterialized: false,
  });
  const setSelectedLlmSessionMaterialized = jest.fn();
  const rememberKnownCodexThreadId = jest.fn();

  await renderPersistenceController({
    setSelectedLlmSessionMaterialized,
    rememberKnownCodexThreadId,
  } as Parameters<typeof renderPersistenceController>[0]);

  expect(setSelectedLlmSessionMaterialized).toHaveBeenCalledWith(false);
  expect(rememberKnownCodexThreadId).not.toHaveBeenCalled();
});

test("treats a legacy persisted session id as a materialized Codex session", async () => {
  mockReadPersistedSettings.mockResolvedValue({ selectedLlmSessionId: "legacy-session" });
  const setSelectedLlmSessionMaterialized = jest.fn();
  const rememberKnownCodexThreadId = jest.fn();

  await renderPersistenceController({
    setSelectedLlmSessionMaterialized,
    rememberKnownCodexThreadId,
  } as Parameters<typeof renderPersistenceController>[0]);

  expect(setSelectedLlmSessionMaterialized).toHaveBeenCalledWith(true);
  expect(rememberKnownCodexThreadId).toHaveBeenCalledWith("legacy-session");
});

test("preserves a persisted backend and model before its catalog is available", async () => {
  mockReadPersistedSettings.mockResolvedValue({
    llmBackend: "claude",
    modelRef: "sonnet",
  });
  const setLlmBackend = jest.fn();
  const setModelRef = jest.fn();

  await renderPersistenceController({
    modelOptions: [{ modelId: "default-model", backendId: "codex" }],
    setLlmBackend,
    setModelRef,
  } as Parameters<typeof renderPersistenceController>[0]);

  expect(setLlmBackend).toHaveBeenCalledWith("claude");
  expect(setModelRef).toHaveBeenCalledWith("sonnet");
});

test("local startup ignores legacy settings credentials and applies only scoped SecureStore values", async () => {
  mockReadPersistedSettings.mockResolvedValue({
    runnerToken: "legacy-runner-token",
    cloudflareAccessClientId: "legacy-cloudflare-id",
    cloudflareAccessClientSecret: "legacy-cloudflare-secret",
  });
  mockLoadSecureRunnerCredentials.mockResolvedValue({
    runnerToken: "secure-runner-token",
    cloudflareAccessClientId: "secure-cloudflare-id",
    cloudflareAccessClientSecret: "secure-cloudflare-secret",
  });
  const setRunnerToken = jest.fn();
  const setCloudflareAccessClientId = jest.fn();
  const setCloudflareAccessClientSecret = jest.fn();

  await renderPersistenceController({
    setRunnerToken,
    setCloudflareAccessClientId,
    setCloudflareAccessClientSecret,
  } as Parameters<typeof renderPersistenceController>[0]);

  expect(setRunnerToken.mock.calls.some(([value]) => value === "legacy-runner-token")).toBe(false);
  expect(setCloudflareAccessClientId.mock.calls.some(([value]) => value === "legacy-cloudflare-id")).toBe(false);
  expect(setCloudflareAccessClientSecret.mock.calls.some(([value]) => value === "legacy-cloudflare-secret")).toBe(false);

  const secureRunnerUpdate = setRunnerToken.mock.calls[0][0];
  const secureCloudflareIdUpdate = setCloudflareAccessClientId.mock.calls[0][0];
  const secureCloudflareSecretUpdate = setCloudflareAccessClientSecret.mock.calls[0][0];
  expect(secureRunnerUpdate("legacy-runner-token")).toBe("secure-runner-token");
  expect(secureCloudflareIdUpdate("legacy-cloudflare-id")).toBe("secure-cloudflare-id");
  expect(secureCloudflareSecretUpdate("legacy-cloudflare-secret")).toBe("secure-cloudflare-secret");
});

test("does not delete credentials after their initial read fails", async () => {
  mockLoadSecureRunnerCredentials.mockRejectedValue(new Error("secure store read failed"));

  await renderPersistenceController();

  expect(mockMutatePersistedSettings).toHaveBeenCalled();
  expect(mockSaveSecureRunnerCredentials).not.toHaveBeenCalled();
  expect(console.warn).toHaveBeenCalledWith(
    "[settings] failed to read secure credentials",
    expect.any(Error)
  );
});

test("retries a failed credentials read when the app becomes active without auto-saving", async () => {
  mockLoadSecureRunnerCredentials.mockRejectedValueOnce(new Error("secure store read failed"));

  await renderPersistenceController();
  expect(mockSaveSecureRunnerCredentials).not.toHaveBeenCalled();

  await act(async () => {
    appStateChangeListener?.("active");
  });

  expect(mockLoadSecureRunnerCredentials).toHaveBeenCalledTimes(2);
  expect(mockSaveSecureRunnerCredentials).not.toHaveBeenCalled();
});

test("keeps retry reads from clobbering a credential the user re-entered", async () => {
  mockLoadSecureRunnerCredentials.mockRejectedValueOnce(new Error("secure store read failed"));
  const setRunnerToken = jest.fn();

  await renderPersistenceController({ setRunnerToken } as Parameters<typeof renderPersistenceController>[0]);
  await act(async () => {
    appStateChangeListener?.("active");
  });

  // Recovery applies stored values through functional updates that keep an existing
  // non-empty value, so a token typed during the degraded session survives.
  const runnerTokenUpdates = setRunnerToken.mock.calls
    .map(([update]) => update)
    .filter((update) => typeof update === "function");
  expect(runnerTokenUpdates.length).toBeGreaterThan(0);
  for (const update of runnerTokenUpdates) {
    expect(update("user-typed-token")).toBe("user-typed-token");
    expect(update("")).toBe("saved-token");
  }
});

test.each([true, false, undefined, "true"])("restores mobile audio preference %s with a safe default", async (saved) => {
  mockReadPersistedSettings.mockResolvedValue({ lightweightTtsOnCellular: saved });
  const args = createArgs();
  await renderPersistenceController(args);
  expect(args.setLightweightTtsOnCellular).toHaveBeenCalledWith(saved === true);
});

test("persists and exports the mobile audio preference through the existing settings document", async () => {
  const args = { ...createArgs(), lightweightTtsOnCellular: true };
  const hook = await renderPersistenceController(args);
  const mutate = mockMutatePersistedSettings.mock.calls[0][0];
  expect(mutate({}).lightweightTtsOnCellular).toBe(true);
  await act(async () => { await hook.result.current.exportSettingsJson(); });
  expect(JSON.parse(mockSetStringAsync.mock.calls[0][0]).appDefaultSettings.lightweightTtsOnCellular).toBe(true);
});


test("imports the mobile audio preference", async () => {
  mockGetStringAsync.mockResolvedValue(JSON.stringify({ appDefaultSettings: { lightweightTtsOnCellular: true } }));
  const setLightweightTtsOnCellular = jest.fn();
  const hook = await renderPersistenceController({ setLightweightTtsOnCellular });
  setLightweightTtsOnCellular.mockClear();
  await act(async () => { await hook.result.current.importSettingsJson(); });
  const confirmation = jest.mocked(Alert.alert).mock.calls.find(([title]) => title === "設定をインポート");
  const importButton = (confirmation?.[2] as Array<{ text?: string; onPress?: () => void | Promise<void> }> | undefined)
    ?.find(({ text }) => text === "インポート");
  await act(async () => { await importButton?.onPress?.(); });
  expect(setLightweightTtsOnCellular).toHaveBeenCalledWith(true);
});


test("macOS hydrates a saved loopback local URL without TLS or Cloudflare", async () => {
  jest.replaceProperty(Platform, "OS", "macos");
  mockReadPersistedSettings.mockResolvedValue({ runnerUrl: "http://127.0.0.1:8790",
    localRunnerUrl: "http://127.0.0.1:8788", cloudflareRunnerUrl: "" });
  jest.mocked(configureLocalRunnerTls).mockResolvedValue(false);
  const setRunnerUrl = jest.fn();
  const setLocalRunnerUrl = jest.fn();
  await renderPersistenceController({ setRunnerUrl, setLocalRunnerUrl });
  expect(setLocalRunnerUrl).toHaveBeenCalledWith("http://127.0.0.1:8788");
  expect(setRunnerUrl).toHaveBeenCalledWith("http://127.0.0.1:8788");
});

test("does not publish scoped credentials when the settings snapshot cannot be read", async () => {
  mockReadPersistedSettings.mockRejectedValue(new Error("settings unavailable"));
  mockLoadSecureRunnerCredentials.mockResolvedValue({
    runnerToken: "bitty_session_v1." + "a".repeat(43),
    cloudflareAccessClientId: "old-id", cloudflareAccessClientSecret: "old-secret",
  });
  const setRunnerToken = jest.fn();
  const setCloudflareAccessClientId = jest.fn();
  const setCloudflareAccessClientSecret = jest.fn();
  await renderPersistenceController({ setRunnerToken, setCloudflareAccessClientId, setCloudflareAccessClientSecret });
  expect(mockLoadSecureRunnerCredentials).toHaveBeenCalledWith(null);
  expect(setRunnerToken).not.toHaveBeenCalled();
  expect(setCloudflareAccessClientId).not.toHaveBeenCalled();
  expect(setCloudflareAccessClientSecret).not.toHaveBeenCalled();
});
