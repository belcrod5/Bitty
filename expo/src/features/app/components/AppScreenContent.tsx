import type { ComponentProps } from "react";
import { SafeAreaView, View } from "react-native";
import { AlarmScreen } from "../../alarms/AlarmScreen";
import { CloudflareTunnelMonitorScreen } from "../screens/CloudflareTunnelMonitorScreen";
import { ComputerScreen } from "../screens/ComputerScreen";
import { SettingsScreen } from "../screens/SettingsScreen";
import { SkiaMiniBoardScreen } from "../screens/SkiaMiniBoardScreen";
import type { VoiceConversationPlayback } from "../screens/VoiceConversationScreen";
import type { AppScreen } from "../types/appTypes";

type AppScreenContentProps = {
  activeScreen: AppScreen;
  boardPopupRef?: ComponentProps<typeof SkiaMiniBoardScreen>["ref"];
  onStartNewSessionInDirectory:
    ComponentProps<typeof SkiaMiniBoardScreen>["onStartNewSessionInDirectory"];
  openSessionHistoryPopup: ComponentProps<typeof SkiaMiniBoardScreen>["openSessionHistoryPopup"];
  voicePlayback: VoiceConversationPlayback;
  pendingVoiceOrchestratorId?: string;
  onVoiceNavigationHandled?: (id: string) => void;
};

export function AppScreenContent({
  activeScreen,
  boardPopupRef,
  onStartNewSessionInDirectory,
  openSessionHistoryPopup,
  voicePlayback,
  pendingVoiceOrchestratorId,
  onVoiceNavigationHandled,
}: AppScreenContentProps) {
  const ScreenContainer = activeScreen === "skia_board" ? View : SafeAreaView;
  return (
    <ScreenContainer style={{ flex: 1 }}>
      {activeScreen === "settings" ? (
        <SettingsScreen />
      ) : activeScreen === "alarms" ? (
        <AlarmScreen />
      ) : activeScreen === "computer" ? (
        <ComputerScreen />
      ) : activeScreen === "cloudflare_tunnel_monitor" ? (
        <CloudflareTunnelMonitorScreen />
      ) : activeScreen === "skia_board" ? (
        <SkiaMiniBoardScreen
          ref={boardPopupRef}
          onStartNewSessionInDirectory={onStartNewSessionInDirectory}
          openSessionHistoryPopup={openSessionHistoryPopup}
          voicePlayback={voicePlayback}
          pendingVoiceOrchestratorId={pendingVoiceOrchestratorId}
          onVoiceNavigationHandled={onVoiceNavigationHandled}
        />
      ) : null}
    </ScreenContainer>
  );
}
