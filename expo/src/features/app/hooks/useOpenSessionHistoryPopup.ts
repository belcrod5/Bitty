import { useCallback, useRef, type Dispatch, type SetStateAction } from "react";
import type { PopupChatSourceRect, SessionPopupOrigin } from "../components/popupChatTypes";
import type { PanelRuntimeSnapshot } from "../contexts/PanelRuntimeStoreContext";
import type { SessionHistoryContext } from "../utils/sessionHistoryContext";
import { parseOptionalSessionId, type LlmSessionSource } from "../utils/llmSession";
import { parseLlmDirectory } from "../utils/settingsParsers";

export type OpenSessionHistoryPopupParams = {
  backendId?: string;
  signal?: AbortSignal;
  sessionId: string;
  source: LlmSessionSource;
  directory?: string;
  sourceRect?: PopupChatSourceRect;
  origin?: SessionPopupOrigin;
};

export function useOpenSessionHistoryPopup(options: {
  panelId: string;
  visibleSnapshot?: Pick<PanelRuntimeSnapshot, "backendId" | "selectedSessionId" | "isHydrating" | "historyVerified"> | null;
  resolveContext: (sessionId: string, backendId?: string) => SessionHistoryContext | null;
  hydrate: (params: {
    panelId: string;
    signal?: AbortSignal;
    backendId: string;
    sessionId: string;
    directory: string;
    source: LlmSessionSource;
    directoryDisplayName?: string;
    diagnosticCycleId: string;
    title?: string;
    updatedAt?: string;
    modelRef?: string;
    reasoningEffort?: string;
    contextUsedPct?: number | null;
  }) => Promise<"applied" | "failed" | "superseded">;
  markRead: (sessionId: string, source: LlmSessionSource, directory: string, backendId: string) => void;
  presentPanel: (panelId: string) => void;
  requestClose: (options?: { clearHighlight?: boolean }) => void;
  setCycleId: Dispatch<SetStateAction<string>>;
  setSourceRect: Dispatch<SetStateAction<PopupChatSourceRect | null>>;
  setOrigin: Dispatch<SetStateAction<SessionPopupOrigin>>;
  setHighlight: (sessionId: string) => void;
  showToast: (role: "assistant", message: string) => void;
  log: (event: string, payload: Record<string, unknown>, options: { throttleMs: number }) => void;
}) {
  const {
    panelId,
    resolveContext,
    hydrate,
    markRead,
    presentPanel,
    requestClose,
    setCycleId,
    setSourceRect,
    setOrigin,
    setHighlight,
    showToast,
    log,
  } = options;
  const visible = useRef(options.visibleSnapshot);
  visible.current = options.visibleSnapshot;
  return useCallback(async (params: OpenSessionHistoryPopupParams) => {
    if (params.signal?.aborted) return false;
    const sessionId = parseOptionalSessionId(params.sessionId);
    if (!sessionId) {
      showToast("assistant", "セッションIDが不明なため開けませんでした。");
      return false;
    }
    const context = resolveContext(sessionId, params.backendId);
    const backendId = String(params.backendId || context?.backendId || "codex").trim() || "codex";
    const directoryRaw = String(params.directory || "").trim();
    const directory = context?.directory || (directoryRaw ? parseLlmDirectory(directoryRaw) : "");
    if (!directory) {
      showToast("assistant", "セッションのディレクトリが不明なため開けませんでした。");
      log("drawer_session_popup_open_skipped_missing_directory", {
        sessionId,
        source: params.source,
      }, { throttleMs: 0 });
      return false;
    }
    const cycleId = `drawer-session-popup-${Date.now().toString(36)}`;
    const current = visible.current;
    const alreadyVisible = current?.backendId === backendId && current.selectedSessionId === sessionId;
    const refreshing = alreadyVisible && !current.isHydrating && current.historyVerified !== false;
    const closeOnFailure = !refreshing && params.source !== "notification";
    // 先に届いたタップで表示中なら、ボードからキュー済みの後続タップは無視する。
    // 同じチャットへの新しい通知やリンクは表示を保ったまま内容を更新する。
    if (alreadyVisible && params.origin === "skia_board") return false;
    if (!alreadyVisible) {
      visible.current = { backendId, selectedSessionId: sessionId, isHydrating: true };
      setSourceRect(params.sourceRect || null);
      setCycleId(cycleId);
      setOrigin(params.origin || "drawer");
      presentPanel(panelId);
      setHighlight(sessionId);
    }
    try {
      const result = await hydrate({
        panelId,
        signal: params.signal,
        backendId,
        sessionId,
        directory,
        source: params.source,
        directoryDisplayName: context?.directoryDisplayName,
        diagnosticCycleId: cycleId,
        title: context?.sessionTitle,
        updatedAt: context?.updatedAt,
        modelRef: context?.modelRef,
        reasoningEffort: context?.reasoningEffort,
        contextUsedPct: context?.contextUsedPct,
      });
      if (params.signal?.aborted || result === "superseded") return false;
      if (result === "failed") {
        showToast("assistant", "セッションをポップアップに読み込めませんでした。");
        if (closeOnFailure) requestClose({ clearHighlight: true });
        return false;
      }
      markRead(sessionId, params.source, directory, backendId);
      return true;
    } catch (error) {
      showToast("assistant", `セッション読込に失敗しました: ${error instanceof Error ? error.message : String(error)}`);
      if (closeOnFailure) requestClose({ clearHighlight: true });
      return false;
    }
  }, [
    hydrate,
    log,
    markRead,
    panelId,
    presentPanel,
    requestClose,
    resolveContext,
    setCycleId,
    setHighlight,
    setOrigin,
    setSourceRect,
    showToast,
  ]);
}
