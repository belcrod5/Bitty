import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRunnerWebSocketManager, useRunnerWebSocketSnapshot } from "../../runnerWs/RunnerWebSocketContext";
import { useConversation } from "../contexts/ConversationContext";
import { runnerSessionKey } from "../utils/runnerClientState";

const ActiveSessionCountContext = createContext<number | null>(null);
export type PendingUserInput = "blocking" | "async" | "pending";
type PendingSessions = ReadonlyMap<string, PendingUserInput>;
export const PendingUserInputSessionsContext = createContext<PendingSessions | null>(null);

export function RegisteredDirectoryActiveSessionCountProvider({ children }: { children: ReactNode }) {
  const { registeredDirectories } = useConversation();
  const manager = useRunnerWebSocketManager();
  const { connected, generation, appState } = useRunnerWebSocketSnapshot();
  const directoryKey = useMemo(() => Array.from(new Set(
    registeredDirectories.map(({ path }) => path.trim()).filter(Boolean)
  )).sort().join("\u0000"), [registeredDirectories]);
  const [activity, setActivity] = useState<{ count: number; pending: PendingSessions | null } | null>(null);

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
        const pending = new Map<string, PendingUserInput>();
        if (Array.isArray(sessions)) {
          for (const ref of sessions) {
            if (typeof ref?.backendId !== "string" || typeof ref.nativeSessionId !== "string") continue;
            const key = runnerSessionKey(ref.backendId, ref.nativeSessionId);
            // Older Runners report an open question without telling us whether execution paused.
            pending.set(key, ref.blocking === true ? "blocking" : ref.blocking === false ? "async" : "pending");
          }
        }
        setActivity(typeof count === "number" && Number.isInteger(count) && count >= 0 ? { count, pending: pending.size ? pending : null } : null);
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
