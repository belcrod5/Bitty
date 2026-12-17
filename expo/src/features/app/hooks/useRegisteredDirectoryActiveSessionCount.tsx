import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRunnerWebSocketManager, useRunnerWebSocketSnapshot } from "../../runnerWs/RunnerWebSocketContext";
import { useConversation } from "../contexts/ConversationContext";
import { runnerSessionKey } from "../utils/runnerClientState";

const ActiveSessionCountContext = createContext<number | null>(null);
export const PendingUserInputSessionsContext = createContext<ReadonlySet<string> | null>(null);

export function RegisteredDirectoryActiveSessionCountProvider({ children }: { children: ReactNode }) {
  const { registeredDirectories } = useConversation();
  const manager = useRunnerWebSocketManager();
  const { connected, generation, appState } = useRunnerWebSocketSnapshot();
  const directoryKey = useMemo(() => Array.from(new Set(
    registeredDirectories.map(({ path }) => path.trim()).filter(Boolean)
  )).sort().join("\u0000"), [registeredDirectories]);
  const [activity, setActivity] = useState<{ count: number; pending: ReadonlySet<string> | null } | null>(null);

  useEffect(() => {
    if (!connected || appState !== "active") {
      setActivity(null);
      return;
    }
    let current = true;
    let inFlight = false;
    let refreshPending = false;
    const refresh = () => {
      if (inFlight) {
        refreshPending = true;
        return;
      }
      inFlight = true;
      void manager.request({
        channel: "agent",
        op: "sessions.active-count",
      }, { timeoutMs: 60_000 }).then((response) => {
        if (!current || refreshPending) return;
        const payload = response.op === "sessions.active-count.result"
          ? response.payload as { count?: unknown; pendingUserInputSessions?: unknown }
          : null;
        const count = payload?.count;
        const sessions = payload?.pendingUserInputSessions;
        const pending = Array.isArray(sessions) ? new Set(sessions
          .filter((ref) => typeof ref?.backendId === "string" && typeof ref.nativeSessionId === "string")
          .map((ref) => runnerSessionKey(ref.backendId, ref.nativeSessionId))) : null;
        setActivity(typeof count === "number" && Number.isInteger(count) && count >= 0 ? { count, pending } : null);
      }).catch(() => {
        if (current && !refreshPending) setActivity(null);
      }).finally(() => {
        inFlight = false;
        if (current && refreshPending) {
          refreshPending = false;
          refresh();
        }
      });
    };
    setActivity(null);
    refresh();
    const unsubscribeChanged = manager.subscribe({ channel: "control", op: "sessions_active_changed" }, refresh);
    return () => {
      current = false;
      unsubscribeChanged();
    };
  }, [appState, connected, directoryKey, generation, manager]);

  return <ActiveSessionCountContext.Provider value={activity?.count ?? null}>
    <PendingUserInputSessionsContext.Provider value={activity?.pending ?? null}>
      {children}
    </PendingUserInputSessionsContext.Provider>
  </ActiveSessionCountContext.Provider>;
}

export function useRegisteredDirectoryActiveSessionCount() {
  return useContext(ActiveSessionCountContext);
}
