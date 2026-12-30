import {
  applyPanelHydrationSnapshot,
  applyPanelHydrationStart,
  preserveTtsPlaybackMessageOnRestore,
  resolvePanelConversationAfterHydration,
  RUNTIME_CONVERSATION_FRESHNESS_GRACE_MS,
  shouldPreserveRuntimeConversationOnHydrate,
} from "./panelHydrationFreshness";
import type { PanelRuntimeSnapshot } from "../contexts/PanelRuntimeStoreContext";
import type { ConversationMessage } from "../types/appTypes";

const NOW_MS = 1_700_000_000_000;

function buildInput(overrides: Partial<Parameters<typeof shouldPreserveRuntimeConversationOnHydrate>[0]> = {}) {
  return {
    runtimeMessageCount: 3,
    runtimeUpdatedAtMs: NOW_MS,
    runtimeIsResponding: false,
    hasOwnedRequest: true,
    runtimeRequestStartedAtMs: 100,
    requestStartedAtMsAtHydrationStart: 100,
    requestCompletedAtMs: null,
    restoredHasRunningTurn: true,
    restoredUpdatedAtMs: null,
    restoredMessageCount: 3,
    nowMs: NOW_MS,
    ...overrides,
  };
}

function message(partial: Partial<ConversationMessage> & Pick<ConversationMessage, "id" | "role">): ConversationMessage {
  return { content: "", ...partial };
}

function panelSnapshot(panelId: string, sessionId: string, content: string): PanelRuntimeSnapshot {
  return {
    panelId,
    selectedSessionId: sessionId,
    selectedDirectoryPath: "/workspace",
    selectedDirectoryDisplayName: "workspace",
    selectedSessionTitle: "session",
    selectedSessionUpdatedAt: "",
    selectedSessionMarkerColor: "none",
    selectedThreadStatusType: "idle",
    modelRef: "",
    reasoningEffort: "",
    contextUsedPct: null,
    isResponding: false,
    inheritedConversationMessages: [],
    conversationMessages: [message({ id: `${panelId}-message`, role: "assistant", content })],
  };
}

function startHydration(
  entries: Parameters<typeof applyPanelHydrationStart>[0]["entries"],
  sessionId: string,
  emptySnapshot: PanelRuntimeSnapshot,
  runtimeConversationMessageCount = 0,
  backendId?: string,
) {
  return applyPanelHydrationStart({
    entries,
    panelId: "target",
    backendId,
    sessionId,
    emptySnapshot,
    directory: "/workspace",
    directoryDisplayName: "workspace",
    titleHint: "",
    updatedAtHint: "",
    modelRefHint: "",
    reasoningEffortHint: "",
    contextUsedPctHint: null,
    runtimeConversationMessageCount,
  });
}

describe("applyPanelHydrationStart", () => {
  it("requires a verified page before an unsuccessful restore can return to silent refresh", () => {
    const snapshot = { ...panelSnapshot("target", "shared", "live"), isHydrating: false, historyVerified: false };
    const retry = startHydration({ target: { snapshot } }, "shared", panelSnapshot("target", "", ""), 1);
    expect(retry.target.snapshot).toMatchObject({ isHydrating: true, historyVerified: false });
    const restored = applyPanelHydrationSnapshot({
      entries: retry, panelId: "target", sessionId: "shared", snapshot: panelSnapshot("target", "shared", "restored"),
      expectedRequestStartedAtMs: null, currentRequestStartedAtMs: null,
    });
    expect(restored.target.snapshot.historyVerified).not.toBe(false);
    expect(startHydration(restored, "shared", panelSnapshot("target", "", ""), 1).target.snapshot.isHydrating).toBe(false);
  });

  it("does not reuse a preview for the same session ID from a different backend", () => {
    const snapshot = { ...panelSnapshot("target", "shared", "live"), backendId: "codex", isHydrating: true };
    const historyPreview = { backendId: "codex", sessionId: "shared", scopeId: "runner",
      conversationMessages: [message({ id: "cached", role: "assistant" })], inheritedConversationMessages: [] };
    const entries = { target: { snapshot, historyPreview } };
    const empty = { ...panelSnapshot("target", "", ""), conversationMessages: [] };
    const retry = startHydration(entries, "shared", empty, 1, "codex");
    expect(retry.target.snapshot).toMatchObject({ isHydrating: true, conversationMessages: snapshot.conversationMessages });
    expect(retry.target).not.toHaveProperty("historyPreview");
    const changed = startHydration(entries, "shared", empty, 1, "claude");
    expect(changed.target.snapshot).toMatchObject({ backendId: "claude", isHydrating: true, conversationMessages: [] });
    expect(changed.target).not.toHaveProperty("historyPreview");
  });

  it("reads the latest panel state and keeps TTS progress through terminal reconciliation", () => {
    const staleSnapshot = panelSnapshot("target", "session-1", "done");
    const latestMessage = message({
      id: "playing-id",
      role: "assistant",
      content: "done",
      ttsWaveform: [0.2, 0.8],
    });
    const latestSnapshot = {
      ...staleSnapshot,
      selectedThreadStatusType: "active",
      isResponding: true,
      requestStartedAtMs: 100,
      conversationMessages: [latestMessage],
      ttsPlaybackMessageId: "playing-id",
    };
    const other = { sessionId: "session-2", snapshot: panelSnapshot("other", "session-2", "untouched") };
    const started = startHydration({
      target: { sessionId: "session-1", snapshot: latestSnapshot },
      other,
    }, "session-1", staleSnapshot);

    // 同一セッション+会話ありの再hydrateは background revalidate(isHydrating=false)。
    // スケルトンを出さず既存表示を保持したまま裏で取得する。
    expect(started.target.snapshot).toMatchObject({
      isHydrating: false,
      isResponding: true,
      requestStartedAtMs: 100,
      selectedThreadStatusType: "active",
      conversationMessages: [latestMessage],
      ttsPlaybackMessageId: "playing-id",
    });
    expect(started.other).toBe(other);

    const terminal = resolvePanelConversationAfterHydration({
      hasOwnedRequest: false,
      runtime: null,
      requestStartedAtMsAtHydrationStart: 100,
      restoredConversation: [message({ id: "playing-id", role: "assistant", content: "done" })],
      restoredHasRunningTurn: false,
      restoredThreadStatusType: "idle",
      restoredUpdatedAtMs: NOW_MS,
      restoredMessageCount: 1,
      panelConversation: started.target.snapshot.conversationMessages,
      ttsPlaybackMessageId: started.target.snapshot.ttsPlaybackMessageId || "",
      nowMs: NOW_MS,
    });
    expect(terminal.conversationMessages).toEqual([latestMessage]);
    expect(terminal.ttsPlaybackMessageId).toBe("playing-id");
  });

  it("starts empty for an explicit session switch and leaves other panels untouched", () => {
    const oldSnapshot = {
      ...panelSnapshot("target", "session-1", "old session"),
      ttsPlaybackMessageId: "old-message",
    };
    const emptySnapshot = {
      ...panelSnapshot("target", "", ""),
      selectedSessionId: "",
      sessionMaterialized: false,
      conversationMessages: [],
      ttsPlaybackMessageId: "",
    };
    const other = { sessionId: "session-3", snapshot: panelSnapshot("other", "session-3", "untouched") };
    const started = startHydration({
      target: { sessionId: "session-1", snapshot: oldSnapshot },
      other,
    }, "session-2", emptySnapshot);

    expect(started.target.snapshot).toMatchObject({
      selectedSessionId: "session-2",
      sessionMaterialized: true,
      selectedThreadStatusType: "loading",
      isHydrating: true,
      isResponding: false,
      conversationMessages: [],
      ttsPlaybackMessageId: "",
    });
    expect(started.other).toBe(other);
  });

  it("rehydrates the same session silently while a conversation is visible (no skeleton)", () => {
    const snapshot = panelSnapshot("target", "session-1", "visible message");
    const started = startHydration({
      target: { sessionId: "session-1", snapshot },
    }, "session-1", panelSnapshot("target", "", ""));

    // 同一セッションの再hydrate(resume-sync / FGフラップ / G2 / relay-loss / mini_board署名)は
    // isHydratingを立てず、既存の会話表示を保持したまま裏で取得する。
    expect(started.target.snapshot.isHydrating).toBe(false);
    expect(started.target.snapshot.conversationMessages).toEqual(snapshot.conversationMessages);
  });

  it("rehydrates silently when the panel snapshot is empty but the shared runtime store has messages", () => {
    const emptyConversationSnapshot = {
      ...panelSnapshot("target", "session-1", ""),
      conversationMessages: [],
    };
    const started = startHydration({
      target: { sessionId: "session-1", snapshot: emptyConversationSnapshot },
    }, "session-1", panelSnapshot("target", "", ""), 4);

    // パネル表示はruntime storeのprojectionを優先するため、runtime側に会話があれば
    // 表示中の会話がある=silent扱い。
    expect(started.target.snapshot.isHydrating).toBe(false);
  });

  it("keeps the skeleton for a same-session rehydrate when no conversation is visible anywhere", () => {
    const emptyConversationSnapshot = {
      ...panelSnapshot("target", "session-1", ""),
      conversationMessages: [],
    };
    const started = startHydration({
      target: { sessionId: "session-1", snapshot: emptyConversationSnapshot },
    }, "session-1", panelSnapshot("target", "", ""), 0);

    // 空会話+初回hydrate相当では従来どおりスケルトンを出す(「何も出ない」劣化の防止)。
    expect(started.target.snapshot.isHydrating).toBe(true);
  });
});

describe("shouldPreserveRuntimeConversationOnHydrate", () => {
  it("returns false when runtime has no messages, regardless of other conditions", () => {
    const result = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      runtimeMessageCount: 0,
      runtimeIsResponding: true,
      requestCompletedAtMs: NOW_MS,
      restoredUpdatedAtMs: 0,
      restoredMessageCount: 0,
    }));
    expect(result).toBe(false);
  });

  it("returns true when a live turn is responding, even if other conditions are unfavorable", () => {
    const result = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      runtimeIsResponding: true,
      requestCompletedAtMs: null,
      runtimeUpdatedAtMs: 0,
      restoredUpdatedAtMs: NOW_MS + 1_000_000,
      restoredMessageCount: 999,
    }));
    expect(result).toBe(true);
  });

  it("uses a terminal server snapshot instead of stale responding runtime", () => {
    const result = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      restoredHasRunningTurn: false,
      runtimeIsResponding: true,
      requestCompletedAtMs: NOW_MS,
      runtimeUpdatedAtMs: NOW_MS + 1_000,
    }));
    expect(result).toBe(false);
  });

  it("keeps a just-sent request over a terminal snapshot until turn/start can reach the server", () => {
    const justSent = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      restoredHasRunningTurn: false,
      runtimeIsResponding: true,
      runtimeRequestStartedAtMs: NOW_MS - 1_000,
      requestStartedAtMsAtHydrationStart: NOW_MS - 1_000,
    }));
    expect(justSent).toBe(true);

    const staleSend = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      restoredHasRunningTurn: false,
      runtimeIsResponding: true,
      runtimeRequestStartedAtMs: NOW_MS - RUNTIME_CONVERSATION_FRESHNESS_GRACE_MS - 1,
      requestStartedAtMsAtHydrationStart: NOW_MS - RUNTIME_CONVERSATION_FRESHNESS_GRACE_MS - 1,
    }));
    expect(staleSend).toBe(false);
  });

  it("does not let completion grace override a terminal server snapshot", () => {
    const result = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      restoredHasRunningTurn: false,
      requestCompletedAtMs: NOW_MS,
    }));
    expect(result).toBe(false);
  });

  it("preserves a different request that started while terminal history was loading", () => {
    const result = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      restoredHasRunningTurn: false,
      runtimeRequestStartedAtMs: 200,
      requestStartedAtMsAtHydrationStart: 100,
    }));
    expect(result).toBe(true);
  });

  it("returns true when the request completed exactly at the grace boundary", () => {
    const result = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      requestCompletedAtMs: NOW_MS - RUNTIME_CONVERSATION_FRESHNESS_GRACE_MS,
    }));
    expect(result).toBe(true);
  });

  it("falls through to the next check when the completion grace has just elapsed", () => {
    const result = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      requestCompletedAtMs: NOW_MS - RUNTIME_CONVERSATION_FRESHNESS_GRACE_MS - 1,
      restoredUpdatedAtMs: NOW_MS + 1,
      runtimeUpdatedAtMs: NOW_MS,
    }));
    expect(result).toBe(false);
  });

  it("prefers runtime when its updatedAtMs is greater than or equal to restored (timestamp comparison)", () => {
    const greater = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      runtimeUpdatedAtMs: NOW_MS,
      restoredUpdatedAtMs: NOW_MS - 1,
    }));
    expect(greater).toBe(true);

    const equal = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      runtimeUpdatedAtMs: NOW_MS,
      restoredUpdatedAtMs: NOW_MS,
    }));
    expect(equal).toBe(true);
  });

  it("returns false when restored updatedAtMs is newer than runtime", () => {
    const result = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      runtimeUpdatedAtMs: NOW_MS - 1,
      restoredUpdatedAtMs: NOW_MS,
    }));
    expect(result).toBe(false);
  });

  it("falls back to message count comparison when both timestamps are missing", () => {
    const preserved = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      restoredUpdatedAtMs: null,
      runtimeMessageCount: 5,
      restoredMessageCount: 5,
    }));
    expect(preserved).toBe(true);

    const replaced = shouldPreserveRuntimeConversationOnHydrate(buildInput({
      restoredUpdatedAtMs: null,
      runtimeMessageCount: 2,
      restoredMessageCount: 5,
    }));
    expect(replaced).toBe(false);
  });
});

describe("resolvePanelConversationAfterHydration", () => {
  it.each([false, true])("reconciles recent relay runtime with immediate idle history unless a client request is owned (%s)", (hasOwnedRequest) => {
    const result = resolvePanelConversationAfterHydration({
      hasOwnedRequest,
      runtime: {
        conversationMessages: [message({ id: "relay", role: "assistant", content: "partial" })],
        updatedAtMs: NOW_MS,
        isResponding: true,
        requestStartedAtMs: NOW_MS - 1_000,
        requestCompletedAtMs: null,
        selectedThreadStatusType: "active",
      },
      requestStartedAtMsAtHydrationStart: NOW_MS - 1_000,
      restoredConversation: [message({ id: "done", role: "assistant", content: "completed" })],
      restoredHasRunningTurn: false,
      restoredThreadStatusType: "idle",
      restoredUpdatedAtMs: NOW_MS,
      restoredMessageCount: 1,
      panelConversation: [],
      ttsPlaybackMessageId: "",
      nowMs: NOW_MS,
    });
    expect(result.isResponding).toBe(hasOwnedRequest);
    expect(result.preserveRuntimeConversation).toBe(hasOwnedRequest);
  });

  it("keeps live runtime while the server still reports a running turn", () => {
    const runtimeMessage = message({ id: "runtime", role: "assistant", content: "streaming" });
    const result = resolvePanelConversationAfterHydration({
      hasOwnedRequest: false,
      runtime: {
        conversationMessages: [runtimeMessage],
        updatedAtMs: NOW_MS,
        isResponding: true,
        requestStartedAtMs: 100,
        requestCompletedAtMs: null,
        selectedThreadStatusType: "active",
      },
      requestStartedAtMsAtHydrationStart: 100,
      restoredConversation: [message({ id: "restored", role: "assistant", content: "older" })],
      restoredHasRunningTurn: true,
      restoredThreadStatusType: "active",
      restoredUpdatedAtMs: NOW_MS - 1,
      restoredMessageCount: 1,
      panelConversation: [runtimeMessage],
      ttsPlaybackMessageId: "runtime",
      nowMs: NOW_MS,
    });

    expect(result).toMatchObject({
      conversationMessages: [runtimeMessage],
      isResponding: true,
      selectedThreadStatusType: "active",
      ttsPlaybackMessageId: "runtime",
      preserveRuntimeConversation: true,
    });
  });

  it("restores local compact progress before the queued message on panel reopen", () => {
    const compact = [
      message({ id: "compact", role: "user", content: "/compact" }),
      message({ id: "running", role: "assistant", llmStatusDetail: "slash command running: /compact" }),
    ];
    const next = message({ id: "restored", role: "user", content: "continue" });
    const result = resolvePanelConversationAfterHydration({
      hasOwnedRequest: false,
      runtime: {
        conversationMessages: [...compact, { ...next, id: "queued" }],
        updatedAtMs: NOW_MS, isResponding: false, requestStartedAtMs: 100,
        requestCompletedAtMs: NOW_MS, selectedThreadStatusType: "idle",
      },
      requestStartedAtMsAtHydrationStart: 100,
      restoredConversation: [next],
      restoredHasRunningTurn: false,
      restoredThreadStatusType: "idle",
      restoredUpdatedAtMs: NOW_MS,
      restoredMessageCount: 1,
      panelConversation: [],
      ttsPlaybackMessageId: "",
      nowMs: NOW_MS,
    });
    expect(result.conversationMessages).toEqual([...compact, next]);
  });

  it("uses running server history when no live runtime exists", () => {
    const restoredMessage = message({ id: "restored", role: "assistant", content: "working" });
    const result = resolvePanelConversationAfterHydration({
      hasOwnedRequest: false,
      runtime: null,
      requestStartedAtMsAtHydrationStart: null,
      restoredConversation: [restoredMessage],
      restoredHasRunningTurn: true,
      restoredThreadStatusType: "active",
      restoredUpdatedAtMs: NOW_MS,
      restoredMessageCount: 1,
      panelConversation: [],
      ttsPlaybackMessageId: "",
      nowMs: NOW_MS,
    });

    expect(result).toMatchObject({
      conversationMessages: [restoredMessage],
      isResponding: true,
      selectedThreadStatusType: "active",
      preserveRuntimeConversation: false,
    });
  });

  it("keeps waveform and playback target for shared item ids even when content was normalized differently", () => {
    const liveContent = "line one\n\ndone";
    const restoredContent = "line one  \n\n\n\n{youtube:dQw4w9WgXcQ}\n\ndone\n";
    const result = resolvePanelConversationAfterHydration({
      hasOwnedRequest: false,
      runtime: null,
      requestStartedAtMsAtHydrationStart: 100,
      restoredConversation: [
        message({ id: "codex-item-thread-1-item-1", role: "user", content: "hello" }),
        message({ id: "codex-item-thread-1-item-2", role: "assistant", content: restoredContent }),
      ],
      panelConversation: [
        message({ id: "codex-item-thread-1-item-1", role: "user", content: "hello" }),
        message({ id: "codex-item-thread-1-item-2", role: "assistant", content: liveContent, ttsWaveform: [0.1, 0.2] }),
      ],
      restoredHasRunningTurn: false,
      restoredThreadStatusType: "idle",
      restoredUpdatedAtMs: NOW_MS,
      restoredMessageCount: 2,
      ttsPlaybackMessageId: "codex-item-thread-1-item-2",
      nowMs: NOW_MS,
    });

    expect(result.conversationMessages).toEqual([
      message({ id: "codex-item-thread-1-item-1", role: "user", content: "hello" }),
      message({ id: "codex-item-thread-1-item-2", role: "assistant", content: restoredContent, ttsWaveform: [0.1, 0.2] }),
    ]);
    expect(result.ttsPlaybackMessageId).toBe("codex-item-thread-1-item-2");
  });

  it("keeps the playback target while the server still reports a running turn", () => {
    const result = resolvePanelConversationAfterHydration({
      hasOwnedRequest: false,
      runtime: null,
      requestStartedAtMsAtHydrationStart: 100,
      restoredConversation: [
        message({ id: "codex-item-thread-1-item-2", role: "assistant", content: "spoken reply" }),
        message({ id: "codex-item-thread-1-item-3", role: "user", content: "next question" }),
      ],
      panelConversation: [
        message({ id: "codex-item-thread-1-item-2", role: "assistant", content: "spoken reply", ttsWaveform: [0.5] }),
      ],
      restoredHasRunningTurn: true,
      restoredThreadStatusType: "active",
      restoredUpdatedAtMs: NOW_MS,
      restoredMessageCount: 2,
      ttsPlaybackMessageId: "codex-item-thread-1-item-2",
      nowMs: NOW_MS,
    });

    expect(result.isResponding).toBe(true);
    expect(result.ttsPlaybackMessageId).toBe("codex-item-thread-1-item-2");
    expect(result.conversationMessages[0].ttsWaveform).toEqual([0.5]);
  });

  it("drops local placeholders and playback targets that no longer exist in server history", () => {
    const result = resolvePanelConversationAfterHydration({
      hasOwnedRequest: false,
      runtime: null,
      requestStartedAtMsAtHydrationStart: 100,
      restoredConversation: [
        message({ id: "codex-item-thread-1-item-1", role: "assistant", content: "kept" }),
      ],
      panelConversation: [
        message({ id: "codex-item-thread-1-item-1", role: "assistant", content: "kept" }),
        message({ id: "placeholder", role: "assistant", content: "" }),
      ],
      restoredHasRunningTurn: false,
      restoredThreadStatusType: "idle",
      restoredUpdatedAtMs: NOW_MS,
      restoredMessageCount: 1,
      ttsPlaybackMessageId: "placeholder",
      nowMs: NOW_MS,
    });

    expect(result.conversationMessages.map((item) => item.id)).toEqual(["codex-item-thread-1-item-1"]);
    expect(result.ttsPlaybackMessageId).toBe("");
  });

  it("adopts the server command result for a force-settled command row with the same id", () => {
    const result = resolvePanelConversationAfterHydration({
      hasOwnedRequest: false,
      runtime: null,
      requestStartedAtMsAtHydrationStart: 100,
      restoredConversation: [
        message({
          id: "codex-item-thread-1-item-4",
          role: "assistant",
          commandExecution: { command: "npm test", status: "completed", exitCode: 0 },
        }),
      ],
      panelConversation: [
        message({
          id: "codex-item-thread-1-item-4",
          role: "assistant",
          commandExecution: { command: "npm test", status: "completed", exitCode: null },
        }),
      ],
      restoredHasRunningTurn: false,
      restoredThreadStatusType: "idle",
      restoredUpdatedAtMs: NOW_MS,
      restoredMessageCount: 1,
      ttsPlaybackMessageId: "",
      nowMs: NOW_MS,
    });

    expect(result.conversationMessages).toEqual([
      message({
        id: "codex-item-thread-1-item-4",
        role: "assistant",
        commandExecution: { command: "npm test", status: "completed", exitCode: 0 },
      }),
    ]);
  });
});

describe("preserveTtsPlaybackMessageOnRestore", () => {
  // 実機タイムライン再現 (20260717_113349_357.jsonl):
  // ライブ会話(msg_…ID)でTTS合成開始 → ハイドレート対象パネルはクリア済み →
  // 別パネルのhydrationが共有storeを復元ID(item-N)で置換 → drawerパネルの
  // TTSターゲットIDのメッセージが置換後も存在し続けること。
  const liveTargetId = "codex-item-thread-1-msg_0483acd5b8108d520069519eb01ff08191";
  const liveContent = "最初の段落\n\n最後の返答です";
  const restoredContent = "最初の段落  \n\n\n\n{youtube:dQw4w9WgXcQ}\n最後の返答です\n";
  const liveStoreConversation = [
    message({ id: "codex-item-thread-1-msg_user", role: "user", content: "質問" }),
    message({ id: liveTargetId, role: "assistant", content: liveContent, ttsWaveform: [0.3, 0.7] }),
  ];
  const restoredConversation = [
    message({ id: "codex-item-thread-1-item-13", role: "user", content: "質問" }),
    message({ id: "codex-item-thread-1-item-14", role: "assistant", content: restoredContent }),
  ];

  function hydrateClearedPanelWithStore(params: {
    storeConversation: ConversationMessage[];
    ttsPlaybackMessageId: string;
  }) {
    // AppRoot.hydratePanelFromSessionHistory と同じ順序:
    // preserve → reconcile(クリア済みパネルの空snapshot) → storeへ書き込む会話を返す。
    const preserved = preserveTtsPlaybackMessageOnRestore({
      restoredConversation,
      currentConversation: params.storeConversation,
      ttsPlaybackMessageId: params.ttsPlaybackMessageId,
    });
    return resolvePanelConversationAfterHydration({
      hasOwnedRequest: false,
      runtime: {
        conversationMessages: params.storeConversation,
        updatedAtMs: NOW_MS - 5_000,
        isResponding: false,
        requestStartedAtMs: 100,
        requestCompletedAtMs: NOW_MS - 1_300,
        selectedThreadStatusType: "idle",
      },
      requestStartedAtMsAtHydrationStart: 100,
      restoredConversation: preserved,
      restoredHasRunningTurn: false,
      restoredThreadStatusType: "idle",
      restoredUpdatedAtMs: NOW_MS,
      restoredMessageCount: restoredConversation.length,
      panelConversation: [],
      ttsPlaybackMessageId: "",
      nowMs: NOW_MS,
    });
  }

  it("keeps the playing message id alive in the shared store across another panel's hydration", () => {
    const firstHydration = hydrateClearedPanelWithStore({
      storeConversation: liveStoreConversation,
      ttsPlaybackMessageId: liveTargetId,
    });
    expect(firstHydration.preserveRuntimeConversation).toBe(false);
    // drawerパネル相当の表示投影: storeへ書き込まれる会話にTTSターゲットIDが依然存在する。
    const playingMessage = firstHydration.conversationMessages.find((item) => item.id === liveTargetId);
    expect(playingMessage).toEqual(
      message({ id: liveTargetId, role: "assistant", content: restoredContent, ttsWaveform: [0.3, 0.7] })
    );

    // TTS再生が続く限り、次回以降のハイドレーションでも同様に維持される。
    const secondHydration = hydrateClearedPanelWithStore({
      storeConversation: firstHydration.conversationMessages,
      ttsPlaybackMessageId: liveTargetId,
    });
    expect(secondHydration.conversationMessages.some((item) => item.id === liveTargetId)).toBe(true);

    // TTS終了後(再生中IDが空)の次のハイドレーションで復元IDへ自然に収束する。
    const afterPlayback = hydrateClearedPanelWithStore({
      storeConversation: secondHydration.conversationMessages,
      ttsPlaybackMessageId: "",
    });
    expect(afterPlayback.conversationMessages.map((item) => item.id)).toEqual([
      "codex-item-thread-1-item-13",
      "codex-item-thread-1-item-14",
    ]);
  });

  it("prefers the last matching assistant when contents repeat", () => {
    const preserved = preserveTtsPlaybackMessageOnRestore({
      restoredConversation: [
        message({ id: "codex-item-thread-1-item-1", role: "assistant", content: "same" }),
        message({ id: "codex-item-thread-1-item-2", role: "assistant", content: "same" }),
      ],
      currentConversation: [
        message({ id: "codex-item-thread-1-msg_a", role: "assistant", content: "same" }),
      ],
      ttsPlaybackMessageId: "codex-item-thread-1-msg_a",
    });
    expect(preserved.map((item) => item.id)).toEqual([
      "codex-item-thread-1-item-1",
      "codex-item-thread-1-msg_a",
    ]);
  });

  it("does nothing without an active playback id or a matching restored message", () => {
    const inactive = preserveTtsPlaybackMessageOnRestore({
      restoredConversation,
      currentConversation: liveStoreConversation,
      ttsPlaybackMessageId: "",
    });
    expect(inactive).toBe(restoredConversation);

    const noMatch = preserveTtsPlaybackMessageOnRestore({
      restoredConversation,
      currentConversation: [
        message({ id: liveTargetId, role: "assistant", content: "全く違う本文" }),
      ],
      ttsPlaybackMessageId: liveTargetId,
    });
    expect(noMatch).toBe(restoredConversation);
  });
});

describe("applyPanelHydrationSnapshot", () => {
  const target = { sessionId: "session-1", snapshot: panelSnapshot("target", "session-1", "old") };
  const other = { sessionId: "session-2", snapshot: panelSnapshot("other", "session-2", "untouched") };
  const restored = panelSnapshot("target", "session-1", "restored");

  it("updates only the requested panel when panel, session, and request generation still match", () => {
    const result = applyPanelHydrationSnapshot({
      entries: { target, other },
      panelId: "target",
      sessionId: "session-1",
      snapshot: restored,
      expectedRequestStartedAtMs: null,
      currentRequestStartedAtMs: null,
    });

    expect(result.target.snapshot).toEqual(restored);
    expect(result.other).toBe(other);
  });

  it("keeps every panel unchanged after the target panel switches sessions", () => {
    const switchedSnapshot = {
      ...panelSnapshot("target", "session-3", "new session"),
      ttsPlaybackMessageId: "new-session-message",
    };
    const switched = { sessionId: "session-3", snapshot: switchedSnapshot };
    const entries = { target: switched, other };
    const result = applyPanelHydrationSnapshot({
      entries,
      panelId: "target",
      sessionId: "session-1",
      snapshot: restored,
      expectedRequestStartedAtMs: null,
      currentRequestStartedAtMs: null,
    });

    expect(result).toBe(entries);
    expect(result.target.snapshot).toBe(switchedSnapshot);
    expect(result.target.snapshot.ttsPlaybackMessageId).toBe("new-session-message");
    expect(result.other).toBe(other);
  });

});

describe("hydrating panel settings", () => {
  test.each([
    [undefined, undefined, undefined, "fast", "fast"],
    [1, 1, "default", "fast", "fast"],
    [1, 1, "fast", "default", "default"],
    [1, 2, "fast", "default", "fast"],
    [1, 3, "default", "fast", "default"],
  ])("revision %s→%s, local %s, restored %s resolves to %s", (initialRevision, currentRevision, currentTier, restoredTier, expectedTier) => {
    const current = { ...panelSnapshot("target", "session", "old"),
      serviceTier: currentTier, settingsRevision: currentRevision, modelRef: "local-model", reasoningEffort: "high" };
    const result = applyPanelHydrationSnapshot({
      entries: { target: { sessionId: "session", snapshot: current } }, panelId: "target", sessionId: "session",
      snapshot: { ...panelSnapshot("target", "session", "restored"), serviceTier: restoredTier,
        modelRef: "restored-model", reasoningEffort: "medium" },
      expectedRequestStartedAtMs: null, currentRequestStartedAtMs: null, expectedSettingsRevision: initialRevision,
    });
    expect(result.target.snapshot).toMatchObject({
      serviceTier: expectedTier, settingsRevision: currentRevision,
      modelRef: initialRevision === currentRevision ? "restored-model" : "local-model",
      reasoningEffort: initialRevision === currentRevision ? "medium" : "high",
    });
    expect(result.target.snapshot.conversationMessages[0].content).toBe("restored");
  });
});
