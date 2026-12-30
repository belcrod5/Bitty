import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Alert, Keyboard, SafeAreaView, StyleSheet, View } from "react-native";
import { useRunnerWebSocketManager, useRunnerWebSocketSnapshot } from "./RunnerWebSocketContext";
import { useVisualTheme } from "../app/theme/VisualThemeContext";
import { AppModal } from "../app/components/AppModal";

export function RunnerConnectionRecovery({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const { connectionState, appState, restartFailure } = useRunnerWebSocketSnapshot();
  const manager = useRunnerWebSocketManager();
  const shown = useRef("");
  useEffect(() => {
    if (!enabled || appState !== "active" || connectionState !== "ready" || !restartFailure) return;
    const { id, at, stage } = restartFailure;
    if (shown.current === id) return;
    shown.current = id;
    const reason = {
      prepare: "再起動の準備に失敗しました。",
      handoff: "再起動処理を開始できませんでした。",
      codex: "Codex の起動を確認できませんでした。",
      runner: "Bitty Runner の起動を確認できませんでした。",
    }[stage];
    Alert.alert("サーバーの再起動に失敗しました", new Date(at).toLocaleString() + "\n" + reason, [{
      text: "確認",
      onPress: () => {
        try { manager.send({ channel: "control", op: "restart_failure_ack", payload: { id } }); }
        catch { shown.current = ""; }
      },
    }]);
  }, [enabled, appState, connectionState, restartFailure, manager]);

  const unavailable = enabled && appState === "active" && connectionState !== "ready" && connectionState !== "background";
  const [showRecovery, setShowRecovery] = useState(false);
  useEffect(() => {
    setShowRecovery(false);
    if (!unavailable) return;
    const timer = setTimeout(() => { Keyboard.dismiss(); setShowRecovery(true); }, 10_000);
    return () => clearTimeout(timer);
  }, [unavailable]);
  if (!unavailable || !showRecovery) return null;
  return <AppModal visible>
    <View style={styles.recovery} accessibilityViewIsModal>{children}</View>
  </AppModal>;
}

export const RunnerActivityContext = createContext<string | null>(null);

export function RunnerActivityProvider({ enabled, connectionInterrupted, syncingHistory, children }: {
  enabled: boolean;
  connectionInterrupted: boolean;
  syncingHistory: boolean;
  children: ReactNode;
}) {
  const { connectionState } = useRunnerWebSocketSnapshot();
  const connecting = connectionState === "connecting" || connectionState === "handshaking" || connectionState === "reconnecting";
  const label = !enabled ? null
    : connectionInterrupted || connecting ? "Runner に接続中"
    : syncingHistory ? "チャット履歴を同期中" : null;
  return <RunnerActivityContext.Provider value={label}>{children}</RunnerActivityContext.Provider>;
}

export function RunnerConnectionIndicator() {
  const label = useContext(RunnerActivityContext);
  const { theme } = useVisualTheme();
  if (!label) return null;

  return (
    <SafeAreaView pointerEvents="none" style={styles.overlay} testID="runner-connection-indicator">
      <View style={styles.corner}>
        <ActivityIndicator
          size="small"
          color={theme.colors.iconSecondary}
          style={styles.spinner}
          accessibilityLabel={label}
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  recovery: { flex: 1 },
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 20_000, elevation: 20_000 },
  corner: { marginTop: 4, marginLeft: 4, width: 12, height: 12 },
  spinner: { width: 12, height: 12, transform: [{ scale: 0.6 }] },
});
