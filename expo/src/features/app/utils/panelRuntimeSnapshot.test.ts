import type { PanelRuntimeSnapshot } from "../contexts/PanelRuntimeStoreContext";
import { buildPanelRuntimeSnapshot } from "./panelRuntimeSnapshot";

const base: PanelRuntimeSnapshot = {
  panelId: "panel-1",
  backendId: "codex",
  selectedSessionId: "session-1",
  sessionMaterialized: true,
  selectedDirectoryPath: "/workspace",
  selectedDirectoryDisplayName: "workspace",
  selectedSessionTitle: "title",
  selectedSessionUpdatedAt: "",
  selectedSessionMarkerColor: "none",
  selectedThreadStatusType: "idle",
  modelRef: "gpt-5",
  reasoningEffort: "high",
  contextUsedPct: null,
  isResponding: false,
  inheritedConversationMessages: [],
  conversationMessages: [{ id: "m1", role: "assistant", content: "hello", ttsWaveform: [1, 2] }],
};

it("keeps an explicitly unmaterialized local draft", () => {
  const snapshot = buildPanelRuntimeSnapshot({
    panelId: "panel-1",
    base,
    patch: {
      backendId: "claude",
      selectedSessionId: "local-draft",
      sessionMaterialized: false,
    },
    isCompactRunning: () => false,
  });

  expect(snapshot).toMatchObject({
    backendId: "claude",
    selectedSessionId: "local-draft",
    sessionMaterialized: false,
  });
});

it("keeps the panel backend when adopting a native session id without an explicit backend patch", () => {
  const snapshot = buildPanelRuntimeSnapshot({
    panelId: "panel-1",
    base: {
      ...base,
      backendId: "claude",
      selectedSessionId: "local-draft",
      sessionMaterialized: false,
      modelRef: "sonnet",
    },
    patch: {
      selectedSessionId: "0f0e0d0c-1b1a-4c4d-8e8f-000000000001",
      sessionMaterialized: true,
    },
    isCompactRunning: () => false,
  });

  expect(snapshot).toMatchObject({
    backendId: "claude",
    modelRef: "sonnet",
    selectedSessionId: "0f0e0d0c-1b1a-4c4d-8e8f-000000000001",
    sessionMaterialized: true,
  });
});

it("keeps a native session materialized when hydration fails", () => {
  const snapshot = buildPanelRuntimeSnapshot({
    panelId: "panel-1",
    base: { ...base, isHydrating: true },
    patch: { isHydrating: false, selectedThreadStatusType: "error" },
    isCompactRunning: () => false,
  });

  expect(snapshot).toMatchObject({
    selectedSessionId: "session-1",
    sessionMaterialized: true,
    isHydrating: false,
    selectedThreadStatusType: "error",
  });
});

it("builds an immutable panel snapshot while preserving optional scroll state", () => {
  const snapshot = buildPanelRuntimeSnapshot({
    panelId: "panel-1",
    base: { ...base, scrollOffsetY: 42, scrollNearBottom: false },
    patch: { contextUsedPct: 120 },
    isCompactRunning: () => false,
  });

  expect(snapshot.contextUsedPct).toBe(100);
  expect(snapshot.scrollOffsetY).toBe(42);
  expect(snapshot.scrollNearBottom).toBe(false);
  expect(snapshot.conversationMessages).not.toBe(base.conversationMessages);
  expect(snapshot.conversationMessages[0]?.ttsWaveform).not.toBe(base.conversationMessages[0]?.ttsWaveform);
});

it("keeps a shared parent row exactly once when projecting mixed runtime history", () => {
  const parent = { ...base.conversationMessages[0], id: "parent", inheritedFromParent: true };
  const child = { ...base.conversationMessages[0], id: "child" };
  const snapshot = buildPanelRuntimeSnapshot({
    panelId: "panel-1",
    base: { ...base, inheritedConversationMessages: [parent] },
    patch: { conversationMessages: [{ ...parent }, child] },
    isCompactRunning: () => false,
  });
  expect(snapshot.inheritedConversationMessages).toEqual([parent]);
  expect(snapshot.conversationMessages).toEqual([child]);
});

it("keeps runtime-only parent rows and children that reuse a parent's id", () => {
  const parent = { ...base.conversationMessages[0], inheritedFromParent: true };
  const runtimeParent = { ...parent, id: "other-parent" };
  const child = { ...base.conversationMessages[0], content: "child" };
  const snapshot = buildPanelRuntimeSnapshot({
    panelId: "panel-1",
    base: { ...base, inheritedConversationMessages: [parent] },
    patch: { conversationMessages: [runtimeParent, child] },
    isCompactRunning: () => false,
  });
  expect(snapshot.inheritedConversationMessages).toEqual([parent]);
  expect(snapshot.conversationMessages).toEqual([runtimeParent, child]);
});

it("projects shared runtime status independently from conversation message content", () => {
  const snapshot = buildPanelRuntimeSnapshot({
    panelId: "panel-1",
    base,
    patch: {
      isResponding: true,
      runtimeStatus: "tool_running",
      runtimeStatusDetail: "tool start: file_edit",
      runtimeActivityTrail: ["thinking", "writing"],
    },
    isCompactRunning: () => false,
  });

  expect(snapshot.runtimeStatus).toBe("tool_running");
  expect(snapshot.runtimeStatusDetail).toBe("tool start: file_edit");
  expect(snapshot.runtimeActivityTrail).toEqual(["thinking", "writing"]);
  expect(snapshot.runtimeActivityTrail).not.toBe(base.runtimeActivityTrail);
  expect(snapshot.conversationMessages).toHaveLength(1);
});

it("keeps unknown speed unset for history hydration and preserves explicit off", () => {
  const unknown = buildPanelRuntimeSnapshot({ panelId: "panel-1", base, isCompactRunning: () => false });
  expect(unknown.serviceTier).toBeUndefined();
  const fast = buildPanelRuntimeSnapshot({ panelId: "panel-1", base: unknown,
    patch: { serviceTier: "fast", settingsRevision: 2 }, isCompactRunning: () => false });
  const standard = buildPanelRuntimeSnapshot({ panelId: "panel-1", base: fast,
    patch: { serviceTier: "default" }, isCompactRunning: () => false });
  expect(fast.serviceTier).toBe("fast");
  expect(standard.serviceTier).toBe("default");
  expect(standard.settingsRevision).toBe(2);
});
