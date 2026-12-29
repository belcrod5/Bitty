import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { RunnerWsMessage, RunnerWsMessageFilter } from "../../runnerWs/types";
import { parseOptionalSessionId } from "../utils/llmSession";
import {
  dismissReadDirectoryNotifications,
  dismissReadSessionNotifications,
  reconcileReadDirectoryNotifications,
  setUnreadBadgeCount,
} from "../utils/sessionReadNotifications";
import {
  notificationFailureReason,
  syncUnreadSessionCounts,
  type UnreadSessionCountSnapshot,
} from "../utils/sessionUnreadState";
import type { RunnerDirectoryReadResult } from "./useLlmSessionExplorer";

type MarkSessionRead = (params: {
  backendId: string;
  sessionId: string;
  directory: string;
  source?: "all";
  readTrigger?: "visible_completion";
  restoreRequestSeq: number;
}) => void;

type RunnerWsSnapshotSource = {
  getSnapshot: () => { connectionState: string };
  subscribeSnapshot: (handler: () => void) => () => void;
  subscribe?: (filter: RunnerWsMessageFilter, handler: (message: RunnerWsMessage) => void) => () => void;
};

export function useSessionNotificationLifecycleController({
  refreshStaleDirectorySessions,
  getPopupSessionTarget,
  getRunnerHttpAuth,
  normalizedLlmDirectoryForRequest,
  registeredDirectoryPaths,
  runnerWebSocketManager,
  playUiSfx,
}: {
  refreshStaleDirectorySessions: (counts: UnreadSessionCountSnapshot["directoryCounts"]) => void;
  playUiSfx: (key: "reply") => void;
  getPopupSessionTarget: () => {
    backendId: string;
    sessionId: string;
    directory: string;
    isHydrating: boolean;
    historyVerified?: boolean;
  };
  getRunnerHttpAuth: () => Promise<{ baseUrl: string; token: string }>;
  normalizedLlmDirectoryForRequest: () => string;
  registeredDirectoryPaths: string[];
  runnerWebSocketManager: RunnerWsSnapshotSource;
}) {
  const markSessionReadAsyncRef = useRef<MarkSessionRead | null>(null);
  const [directoryUnreadCountByPath, setDirectoryUnreadCountByPath] = useState<Record<string, number>>({});
  const applyUnreadCountSnapshot = useCallback((snapshot: UnreadSessionCountSnapshot) => {
    setDirectoryUnreadCountByPath(Object.fromEntries(
      snapshot.directoryCounts.map((item) => [item.directory, item.unreadCount])
    ));
    refreshStaleDirectorySessions(snapshot.directoryCounts);
  }, [refreshStaleDirectorySessions]);
  const syncUnreadState = useCallback(async () => {
    try {
      const { baseUrl, token } = await getRunnerHttpAuth();
      const snapshot = await syncUnreadSessionCounts({
        runnerUrl: baseUrl,
        runnerToken: token,
        directories: registeredDirectoryPaths,
      });
      if (snapshot) {
        applyUnreadCountSnapshot(snapshot);
        await setUnreadBadgeCount(snapshot.unreadCount);
        console.log("[push] unread snapshot applied", {
          unreadCount: snapshot.unreadCount,
          directoryCount: snapshot.directoryCounts.length,
        });
      }
      return snapshot;
    } catch (error) {
      console.warn("[push] unread snapshot sync failed", {
        failureCount: 1,
        reason: notificationFailureReason(error),
      });
      return null;
    }
  }, [applyUnreadCountSnapshot, getRunnerHttpAuth, registeredDirectoryPaths]);

  useEffect(() => {
    return runnerWebSocketManager.subscribe?.({ channel: "agent", op: "voice.unread.changed" }, () => {
      void syncUnreadState();
    });
  }, [runnerWebSocketManager, syncUnreadState]);

  useEffect(() => {
    const isConnected = () => runnerWebSocketManager.getSnapshot().connectionState === "ready";
    const syncIfConnected = () => {
      if (isConnected()) void syncUnreadState();
    };
    let connected = isConnected();
    if (connected) void syncUnreadState();
    const unsubscribeSnapshot = runnerWebSocketManager.subscribeSnapshot(() => {
      const nextConnected = isConnected();
      if (nextConnected && !connected) void syncUnreadState();
      connected = nextConnected;
    });
    const appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") syncIfConnected();
    });
    return () => {
      unsubscribeSnapshot();
      appStateSubscription.remove();
    };
  }, [runnerWebSocketManager, syncUnreadState]);

  const handleSessionReadStateCommitted = useCallback((result: {
    backendId: string;
    sessionId: string;
    directory: string;
    isRead: boolean;
  }) => {
    if (result.isRead) {
      void dismissReadSessionNotifications(result).then((dismissed) => {
        console.log("[push] session notifications dismissed", {
          sessionId: result.sessionId,
          directory: result.directory,
          matchedCount: Number(dismissed?.matchedCount || 0),
          dismissedCount: Number(dismissed?.dismissedCount || 0),
        });
      }).catch((error) => {
        console.warn("[push] delivered notification dismissal failed", {
          failureCount: 1,
          reason: notificationFailureReason(error),
        });
      });
    }
    void syncUnreadState();
  }, [syncUnreadState]);

  const handleDirectoryReadStateCommitted = useCallback(async (result: RunnerDirectoryReadResult) => {
    if (result.status === "full") {
      setDirectoryUnreadCountByPath((current) => ({ ...current, [result.directory]: 0 }));
    }
    const cleanup = (async () => {
      if (result.status === "full") {
        await dismissReadDirectoryNotifications(result.directory);
        return;
      }
      const { baseUrl, token } = await getRunnerHttpAuth();
      await reconcileReadDirectoryNotifications({
        runnerUrl: baseUrl,
        runnerToken: token,
        directory: result.directory,
      });
    })().catch((error) => {
      console.warn("[push] directory notification cleanup failed", {
        failureCount: 1,
        reason: notificationFailureReason(error),
      });
    });
    await Promise.all([cleanup, syncUnreadState()]);
  }, [getRunnerHttpAuth, syncUnreadState]);

  const handleForegroundSessionCompletion = useCallback(({
    backendId,
    sessionId,
    directory,
  }: {
    backendId: string;
    sessionId: string;
    directory?: string;
  }) => {
    if (AppState.currentState !== "active") return false;
    const directoryValue = String(directory || "").trim();
    const popupTarget = getPopupSessionTarget();
    const popupDirectory = String(popupTarget.directory || "").trim();
    const visible = (
      !popupTarget.isHydrating
      && popupTarget.historyVerified !== false
      && popupTarget.backendId === backendId
      && parseOptionalSessionId(popupTarget.sessionId) === sessionId
      && (!directoryValue || popupDirectory === directoryValue)
    );
    if (visible && markSessionReadAsyncRef.current) {
      markSessionReadAsyncRef.current({
        backendId,
        sessionId,
        // Older completion events did not include directory. The visible popup owns the read target;
        // the globally selected directory may point at another chat.
        directory: directoryValue || popupDirectory || normalizedLlmDirectoryForRequest(),
        source: "all",
        readTrigger: "visible_completion",
        restoreRequestSeq: Date.now(),
      });
      return true;
    }
    void syncUnreadState();
    return false;
  }, [
    getPopupSessionTarget,
    normalizedLlmDirectoryForRequest,
    syncUnreadState,
  ]);

  useEffect(() => runnerWebSocketManager.subscribe?.(
    { channel: "agent", op: "voice.turn.completed.notification" },
    () => {
      if (AppState.currentState === "active") playUiSfx("reply");
    }
  ), [playUiSfx, runnerWebSocketManager]);

  useEffect(() => runnerWebSocketManager.subscribe?.(
    { channel: "llm", op: "turn_completed_notification" },
    (message) => {
      if (AppState.currentState !== "active") return;
      const payload = message.payload && typeof message.payload === "object"
        ? message.payload as Record<string, unknown> : {};
      const sessionId = parseOptionalSessionId(message.sessionId || message.threadId || payload.sessionId || payload.threadId);
      if (!sessionId) return;
      // This live broadcast is deduplicated by the Runner. Request/relay completion
      // callbacks also reconcile reads, but replayed relay events must never play sound.
      playUiSfx("reply");
      handleForegroundSessionCompletion({
        backendId: String(payload.backendId || "codex").trim() || "codex",
        sessionId,
        directory: String(payload.directory || "").trim(),
      });
    }
  ), [handleForegroundSessionCompletion, playUiSfx, runnerWebSocketManager]);

  return {
    applyUnreadCountSnapshot,
    unreadCount: Object.values(directoryUnreadCountByPath).reduce((sum, count) => sum + count, 0),
    directoryUnreadCountByPath,
    handleForegroundSessionCompletion,
    handleDirectoryReadStateCommitted,
    handleSessionReadStateCommitted,
    markSessionReadAsyncRef,
  };
}
