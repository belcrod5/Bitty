import { useEffect, useRef, useSyncExternalStore, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";
import type {
  ConversationMessage,
  SelectSpecificLlmSessionOptions,
} from "../types/appTypes";

type UseSessionStartupRecoveryControllerArgs = {
  settingsLoaded: boolean;
  runnerWebSocketManager: RunnerWebSocketManager;
  conversationMessagesRef: MutableRefObject<ConversationMessage[]>;
  codexWsUrl: string;
  normalizedLlmDirectoryForRequest: () => string;
  parseOptionalSessionId: (raw: unknown) => string;
  selectedLlmSessionId: string;
  getLlmConversationSessionId: () => string;
  selectSpecificLlmSession: (
    nextSessionIdRaw: unknown,
    opts?: SelectSpecificLlmSessionOptions
  ) => Promise<boolean>;
  fetchLatestSessionForDirectory: (
    directoryRaw?: unknown
  ) => Promise<{ sessionId: string; backendId: string } | null>;
  setLlmSessionRestoreError: Dispatch<SetStateAction<string>>;
};

// 起動時のセッション復元のみを担う。フォアグラウンド復帰・WS再接続時の再同期は
// useReadyDrivenResumeSyncController(ready遷移駆動の一元再同期)が担う。
export function useSessionStartupRecoveryController({
  settingsLoaded,
  runnerWebSocketManager,
  conversationMessagesRef,
  codexWsUrl,
  normalizedLlmDirectoryForRequest,
  parseOptionalSessionId,
  selectedLlmSessionId,
  getLlmConversationSessionId,
  selectSpecificLlmSession,
  fetchLatestSessionForDirectory,
  setLlmSessionRestoreError,
}: UseSessionStartupRecoveryControllerArgs) {
  // The session restore data rides the runner WebSocket (thread/read) and the
  // authenticated runner HTTP endpoints, so it shares the WS bootstrap barrier:
  // it runs once the connection is ready and re-runs on each later ready
  // transition until one restore pass succeeds (no polling, no free retries).
  const getReadyGeneration = () => {
    const { connectionState, generation } = runnerWebSocketManager.getSnapshot();
    return connectionState === "ready" ? generation : null;
  };
  const generation = useSyncExternalStore(runnerWebSocketManager.subscribeSnapshot, getReadyGeneration, getReadyGeneration);
  const startupRestoreGenerationRef = useRef<number | "existing" | null>(null);
  const startupSessionRestoreInFlightRef = useRef(false);
  useEffect(() => {
    if (!settingsLoaded) return;
    if (startupRestoreGenerationRef.current !== null || startupSessionRestoreInFlightRef.current) return;
    if (conversationMessagesRef.current.length > 0) {
      startupRestoreGenerationRef.current = "existing";
      return;
    }
    if (!codexWsUrl.trim()) return;
    if (generation === null) return;
    startupSessionRestoreInFlightRef.current = true;
    const directory = normalizedLlmDirectoryForRequest();
    const preferredSessionId = parseOptionalSessionId(selectedLlmSessionId || getLlmConversationSessionId());
    void (async () => {
      let restored = false;
      if (preferredSessionId) {
        restored = await selectSpecificLlmSession(preferredSessionId, {
          source: "all",
          directory,
        });
      }
      if (!restored) {
        // all-backends一覧の最新セッションはCodexとは限らない。identityの
        // backendIdを明示しないと非Codexセッションの復元が失敗し続ける。
        const latest = await fetchLatestSessionForDirectory(directory);
        if (latest && latest.sessionId !== preferredSessionId) {
          restored = await selectSpecificLlmSession(latest.sessionId, {
            backendId: latest.backendId,
            source: "all",
            directory,
          });
        }
      }
      // A false restore is not proof the session is gone: selectSpecificLlmSession
      // resolves false for deduped concurrent restores, lost latest-request races,
      // and runner errors alike. Keep the selected session so the next ready
      // transition retries it; if it truly no longer exists, the latest-session
      // fallback above replaces the selection once it succeeds.
      if (restored) {
        startupRestoreGenerationRef.current = generation;
      }
    })().catch((err) => {
      setLlmSessionRestoreError(err instanceof Error ? err.message : String(err));
    }).finally(() => {
      startupSessionRestoreInFlightRef.current = false;
    });
  }, [
    codexWsUrl,
    generation,
    conversationMessagesRef,
    fetchLatestSessionForDirectory,
    getLlmConversationSessionId,
    normalizedLlmDirectoryForRequest,
    parseOptionalSessionId,
    selectSpecificLlmSession,
    selectedLlmSessionId,
    setLlmSessionRestoreError,
    settingsLoaded,
  ]);
  return startupRestoreGenerationRef;
}
