import type { SessionMessagesCacheController } from "../hooks/useSessionMessagesCacheController";
import { createContext, useContext, type ReactNode } from "react";

export type PanelRuntimeControllerContextValue = {
  sessionPreviews?: SessionMessagesCacheController["sessionPreviews"];
  clearPanelSnapshot: (panelId: string) => void;
  copyPanelSnapshot: (sourcePanelId: string, targetPanelId: string) => void;
  setPanelAutoSpeechOpen: (panelId: string, open: boolean) => void;
  updatePanelSettings: (
    panelId: string,
    settings: { backendId?: string; modelRef?: string; reasoningEffort?: string; serviceTier?: string }
  ) => void;
  startNewPanelSession: (params: {
    panelId: string;
    directory: string;
  }) => string;
  hydratePanelFromSessionHistory: (params: {
    panelId: string;
    backendId?: string;
    sessionId: string;
    directory: string;
    source?: "acp" | "cli" | "all" | "appserver" | "vscode" | "exec" | "subagent" | "notification" | "unknown";
    directoryDisplayName?: string;
    diagnosticCycleId?: string;
    title?: string;
    previewOnly?: boolean;
    updatedAt?: string;
    modelRef?: string;
    reasoningEffort?: string;
    contextUsedPct?: number | null;
  }) => Promise<"applied" | "superseded" | "failed">;
};

const PanelRuntimeControllerContext = createContext<PanelRuntimeControllerContextValue | null>(null);

type PanelRuntimeControllerProviderProps = {
  value: PanelRuntimeControllerContextValue;
  children: ReactNode;
};

export function PanelRuntimeControllerProvider({
  value,
  children,
}: PanelRuntimeControllerProviderProps) {
  return (
    <PanelRuntimeControllerContext.Provider value={value}>
      {children}
    </PanelRuntimeControllerContext.Provider>
  );
}

export function usePanelRuntimeController() {
  const context = useContext(PanelRuntimeControllerContext);
  if (!context) {
    throw new Error("usePanelRuntimeController must be used within PanelRuntimeControllerProvider");
  }
  return context;
}
