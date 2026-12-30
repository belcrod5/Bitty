import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import {
  takePendingPushSessionTarget,
  subscribePendingPushSessionTarget,
} from "../utils/pushApprovalNotifications";
import type { PendingPushSessionNavigationControllerArgs } from "./usePendingPushSessionNavigationController.contract";

export function usePendingPushSessionNavigationController({
  settingsLoaded,
  normalizedLlmDirectoryForRequest,
  closeDrawer,
  openSessionHistoryPopup,
}: PendingPushSessionNavigationControllerArgs) {
  const navigatePendingRef = useRef<() => void>(() => {});

  navigatePendingRef.current = () => {
    if (!settingsLoaded || AppState.currentState !== "active") return;
    // 履歴の再取得は表示中のパネルが担当する。復帰時に古い通知で開き直さない。
    const target = takePendingPushSessionTarget();
    if (!target) return;
    closeDrawer();
    void openSessionHistoryPopup({
      ...(target.backendId ? { backendId: target.backendId } : {}),
      sessionId: target.sessionId,
      source: "notification",
      directory: target.directory || normalizedLlmDirectoryForRequest(),
      origin: "drawer",
    }).catch(() => {
      // A navigation failure must not replay this tap over a later selection.
    });
  };

  useEffect(() => {
    navigatePendingRef.current();
  }, [settingsLoaded]);

  useEffect(() => subscribePendingPushSessionTarget(() => {
    navigatePendingRef.current();
  }), []);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") navigatePendingRef.current();
    });
    return () => subscription.remove();
  }, []);
}
