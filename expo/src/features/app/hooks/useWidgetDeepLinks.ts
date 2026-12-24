import { useEffect } from "react";
import { Linking, Platform } from "react-native";
import { endNetworkUsageIdleObservation } from "../../ws/networkUsageMetrics";
import type { AppScreen } from "../types/appTypes";
import { setPendingVoiceOrchestratorId } from "../utils/pendingVoiceNavigation";
import { parseVoiceDeepLink } from "../utils/sessionDeepLink";

export function useWidgetDeepLinks({ closeDrawer, requestPopupClose, setActiveScreen }: {
  closeDrawer: () => void;
  requestPopupClose: () => void;
  setActiveScreen: (screen: AppScreen) => void;
}) {
  useEffect(() => {
    const open = (url: string | null) => {
      if (Platform.OS === "ios" && url === "bitty://settings/alarms") {
        endNetworkUsageIdleObservation("external_action");
        closeDrawer();
        requestPopupClose();
        setActiveScreen("alarms");
        return;
      }
      const id = parseVoiceDeepLink(url);
      if (id) {
        endNetworkUsageIdleObservation("external_action");
        setPendingVoiceOrchestratorId(id);
      }
    };
    let acceptInitial = true;
    void Linking.getInitialURL().then(url => { if (acceptInitial) open(url); });
    const subscription = Linking.addEventListener("url", ({ url }) => {
      acceptInitial = false;
      open(url);
    });
    return () => { acceptInitial = false; subscription.remove(); };
  }, [closeDrawer, requestPopupClose, setActiveScreen]);
}
